import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile, chmod, readdir } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { setTimeout } from "node:timers/promises";
import {
  type PluginManifest,
  type PluginNativeResult,
  type PluginNativeStatus,
  type PluginRuntimeInstall,
  type PluginRuntimePin,
  runtimePinFor,
} from "../../src/shared/plugins.ts";
import { validateManifest } from "../../src/substrate/plugins/manifest.ts";
import { PluginNativeServices } from "../../src/substrate/plugins/native.ts";
import { bubblewrapArgs, gpuDevices } from "../../src/substrate/plugins/linux-native.ts";

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const hasBubblewrap = (() => {
  if (process.platform !== "linux") return false;
  try {
    execFileSync("bwrap", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

/** A runtime that reports a stable-diffusion.cpp-style build number and copies a model file into its output. */
const TOOL = `#!/bin/sh
if [ "$1" = "--version" ]; then echo "stable-diffusion.cpp version master-995-fd21ecf"; exit 0; fi
if [ "$1" = "wait" ]; then /bin/sleep 30; exit 0; fi
/bin/cat "$1" > "$2"
echo "a mesh the plugin never declared" > "$2.ply"
echo "a temporary file" > "$TMPDIR/pass.bin"
`;
const WEIGHTS = Buffer.from("pretend these are four gigabytes of weights");

/** A plugin whose runtime is a pinned archive plus one model file, and a job that reads that file. */
function manifest(pin: Partial<PluginRuntimePin> = {}): PluginManifest {
  return {
    apiVersion: 3,
    id: "local-files",
    version: "1.0.0",
    name: "Local files",
    publisher: "Test",
    description: "A runtime with model weights beside its archive",
    backend: "backend.mjs",
    capabilities: ["native-runtime"],
    tools: [],
    skills: [],
    panels: [],
    settings: [],
    actions: [
      { name: "install", label: "Install", confirmation: "Download the engine and its model" },
      { name: "remove", label: "Remove", confirmation: "Remove the engine and its model" },
      { name: "remove-unasked", label: "Remove without asking" },
    ],
    nativeRuntimes: [
      {
        id: "engine",
        label: "Engine",
        candidates: ["storage:none/engine"],
        version: { args: ["--version"], pattern: "version master-(\\d+)-", minimum: "990.0.0" },
        install: {
          action: "install",
          url: "https://example.invalid/engine.tar.gz",
          sha256: "0".repeat(64),
          bytes: 1,
          unpackedBytes: 1,
          format: "tar.gz",
          entry: "bin",
          executable: "bin/engine",
          notices: ["bin/LICENSE"],
          files: [
            {
              name: "models/weights.gguf",
              url: "https://example.invalid/w.gguf",
              sha256: sha256(WEIGHTS),
              bytes: WEIGHTS.length,
            },
          ],
          platform: "linux-x64",
          ...pin,
        },
      },
    ],
    nativeJobs: [
      {
        id: "copy",
        runtime: "engine",
        args: [
          { source: "runtime", name: "models/weights.gguf" },
          { source: "output", name: "copy.bin" },
        ],
        inputs: [],
        values: {},
        outputs: ["copy.bin"],
        timeoutMs: 10_000,
        maxOutputBytes: 1000,
        maxAssetBytes: 4096,
      },
      {
        id: "wait",
        runtime: "engine",
        args: ["wait", { source: "output", name: "done.txt" }],
        inputs: [],
        values: {},
        outputs: ["done.txt"],
        timeoutMs: 3_600_000,
        maxOutputBytes: 1000,
        maxAssetBytes: 4096,
      },
    ],
  };
}

describe("A pinned runtime's files and computers in its manifest", () => {
  it("accepts a Linux pin with model files, and a job that reads one of its runtime's files", () => {
    const runtime = validateManifest(manifest()).nativeRuntimes?.[0];
    assert.ok(runtime);
    assert.equal(runtimePinFor(runtime, "linux-x64")?.files?.[0]?.name, "models/weights.gguf");
    assert.equal(runtimePinFor(runtime, "darwin-arm64"), undefined);
  });

  const file = { name: "m.gguf", url: "https://example.invalid/m", sha256: "a".repeat(64), bytes: 1 };
  const REFUSED: Array<[string, Partial<PluginRuntimePin>]> = [
    ["a plain http file", { files: [{ ...file, url: "http://example.invalid/m" }] }],
    ["a file without a digest", { files: [{ ...file, sha256: "abc" }] }],
    ["a file outside the runtime", { files: [{ ...file, name: "../m.gguf" }] }],
    ["a file with a Windows separator", { files: [{ ...file, name: "models\\..\\..\\m.gguf" }] }],
    ["two files with one name", { files: [file, file] }],
    ["an empty list of files", { files: [] }],
    ["a file larger than 64 GiB", { files: [{ ...file, bytes: 65 * 1024 ** 3 }] }],
  ];
  for (const [label, pin] of REFUSED)
    it(`refuses ${label}`, () => {
      assert.throws(() => validateManifest(manifest(pin)), /files need|path/i);
    });

  it("refuses a job argument that leaves its runtime's folder", () => {
    const m = manifest();
    m.nativeJobs![0]!.args[0] = { source: "runtime", name: "../../secret" };
    assert.throws(() => validateManifest(m), /path/i);
    m.nativeJobs![0]!.args[0] = { source: "runtime", name: "models\\..\\x" };
    assert.throws(() => validateManifest(m), /binding/i);
  });

  it("lets a long job run up to an hour, and no longer", () => {
    const m = manifest();
    m.nativeJobs![0]!.timeoutMs = 3_600_000;
    assert.equal(validateManifest(m).nativeJobs?.[0]?.timeoutMs, 3_600_000);
    m.nativeJobs![0]!.timeoutMs = 3_600_001;
    assert.throws(() => validateManifest(m), /3600000/);
  });
});

describe("Installing a runtime with its model files", () => {
  let server: Server;
  let base = "";
  let archive: Buffer;
  const requests: string[] = [];
  let scratch = "";

  before(async () => {
    scratch = await mkdtemp(path.join(os.tmpdir(), "runtime-files-src-"));
    const bin = path.join(scratch, "bin");
    await mkdir(bin);
    await writeFile(path.join(bin, "engine"), TOOL);
    await chmod(path.join(bin, "engine"), 0o755);
    await writeFile(path.join(bin, "LICENSE"), "MIT");
    execFileSync("/usr/bin/tar", ["-czf", path.join(scratch, "engine.tar.gz"), "-C", scratch, "bin"]);
    archive = await readFile(path.join(scratch, "engine.tar.gz"));
    server = createServer((request, response) => {
      requests.push(request.url ?? "");
      const body = request.url === "/engine.tar.gz" ? archive : request.url === "/w.gguf" ? WEIGHTS : null;
      if (!body) response.writeHead(404).end();
      else response.writeHead(200, { "content-length": body.length }).end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  });
  after(async () => {
    server.close();
    await rm(scratch, { recursive: true, force: true });
  });

  /** A service on a Linux computer, the plugin's storage and a call as the person's install action. */
  async function setup() {
    const root = await mkdtemp(path.join(os.tmpdir(), "runtime-files-"));
    const storage = path.join(root, "storage");
    const game = path.join(root, "game");
    await mkdir(game, { recursive: true });
    const m = manifest({
      url: `${base}/engine.tar.gz`,
      sha256: sha256(archive),
      bytes: archive.length,
      files: [{ name: "models/weights.gguf", url: `${base}/w.gguf`, sha256: sha256(WEIGHTS), bytes: WEIGHTS.length }],
    });
    const events: PluginRuntimeInstall[] = [];
    const hardware = async () => ({ ramGb: 32, appleSilicon: false, gpus: [{ name: "RTX 4070", memoryGb: 12 }] });
    const native = new PluginNativeServices(root, [], { platform: "linux-x64", hardware });
    const call = (method: string, args: Record<string, unknown>, source = "action", name = "install") =>
      native.call(
        m,
        root,
        storage,
        method,
        args,
        { project: "game", directory: game },
        { method: source, name, signal: new AbortController().signal },
        (event) => events.push(event as PluginRuntimeInstall),
      );
    /** A detached job's state, polled until it no longer runs (it clears its own folders as it ends). */
    const ended = async (id: string) => {
      const read = async () => (await call("native.result", { id }, "tool", "status")) as PluginNativeResult;
      for (let i = 0; i < 50 && (await read()).state === "running"; i++) await setTimeout(100);
      return (await read()).state;
    };
    return { root, storage, call, ended, events, close: () => rm(root, { recursive: true, force: true }) };
  }

  it("places the model in the runtime's folder, counts it in the progress, and keeps one copy on disk", {
    skip: process.platform === "win32" && "a shell-script runtime",
  }, async () => {
    const f = await setup();
    try {
      requests.length = 0;
      const before = (await f.call("runtime.detect", { runtime: "engine" })) as PluginNativeStatus;
      assert.equal(before.download?.bytes, archive.length + WEIGHTS.length, "the offer's size counts the model too");
      const status = (await f.call("runtime.install", { runtime: "engine" })) as { state: string; version?: string };
      assert.equal(status.state, "ready");
      assert.equal(status.version, "995", "a build number reads as a version");
      const model = path.join(f.storage, "runtimes", "engine", "models", "weights.gguf");
      assert.deepEqual(await readFile(model), WEIGHTS);
      const total = archive.length + WEIGHTS.length;
      assert.ok(
        f.events.every((e) => e.total === total),
        "progress counts the archive and its files together",
      );
      assert.equal(f.events.at(-1)?.phase, "ready");
      const left = await readdir(path.join(f.storage, "runtime-downloads"));
      assert.ok(!left.some((name) => name.endsWith("weights.gguf")), `no second copy of the model: ${left}`);
      assert.deepEqual(requests, ["/engine.tar.gz", "/w.gguf"]);

      requests.length = 0;
      await rm(path.join(f.storage, "runtime-downloads"), { recursive: true });
      assert.equal(((await f.call("runtime.install", { runtime: "engine" })) as { state: string }).state, "ready");
      assert.deepEqual(requests, ["/engine.tar.gz"], "an update keeps the model it already has");
      assert.deepEqual(await readFile(model), WEIGHTS);
      assert.equal((await stat(model)).size, WEIGHTS.length);
    } finally {
      await f.close();
    }
  });

  it("runs a job with its runtime's model file, confined in bubblewrap on Linux", {
    skip: !hasBubblewrap && "jobs on Linux run in bubblewrap",
  }, async () => {
    const f = await setup();
    try {
      await assert.rejects(
        f.call("native.run", { job: "copy", inputs: {}, values: {} }, "tool", "copy"),
        /not installed/,
        "no runtime yet",
      );
      await f.call("runtime.install", { runtime: "engine" });
      const result = (await f.call(
        "native.run",
        { job: "copy", inputs: {}, values: {} },
        "tool",
        "copy",
      )) as PluginNativeResult;
      assert.equal(result.state, "completed", result.stderr || result.reason);
      assert.deepEqual(await readFile(path.join(result.output, "copy.bin")), WEIGHTS);
      assert.deepEqual(
        (await readdir(path.dirname(result.output))).sort(),
        ["delivery", "job.json"],
        "the job's scratch, staged inputs and undeclared outputs are gone once its files are delivered",
      );
    } finally {
      await f.close();
    }
  });

  it("removes Genex's own copy, its model included, only on the person's confirmed Remove", {
    skip: process.platform === "win32" && "a shell-script runtime",
  }, async () => {
    const f = await setup();
    try {
      await f.call("runtime.install", { runtime: "engine" });
      const folder = path.join(f.storage, "runtimes", "engine");
      await assert.rejects(f.call("runtime.remove", { runtime: "engine" }, "tool", "remove"), /setup action/);
      await assert.rejects(f.call("runtime.remove", { runtime: "engine" }, "action", "remove-unasked"), /setup action/);
      assert.equal((await stat(path.join(folder, "models", "weights.gguf"))).size, WEIGHTS.length, "still there");
      const status = (await f.call("runtime.remove", { runtime: "engine" }, "action", "remove")) as { state: string };
      assert.equal(status.state, "missing");
      await assert.rejects(stat(folder), { code: "ENOENT" });
      assert.equal(await f.call("runtime.installation", { runtime: "engine" }), null, "no install record is left");
    } finally {
      await f.close();
    }
  });

  it("refuses to remove a runtime while a job of it runs", {
    skip: !hasBubblewrap && "jobs on Linux run in bubblewrap",
  }, async () => {
    const f = await setup();
    try {
      await f.call("runtime.install", { runtime: "engine" });
      const job = (await f.call(
        "native.run",
        { job: "wait", inputs: {}, values: {}, detach: true },
        "tool",
        "model",
      )) as PluginNativeResult;
      await assert.rejects(f.call("runtime.remove", { runtime: "engine" }, "action", "remove"), /still making/);
      await f.call("native.cancel", { id: job.id }, "tool", "stop");
      assert.equal(await f.ended(job.id), "cancelled");
    } finally {
      await f.close();
    }
  });

  it("answers a detached job at once, outlives the call's own stop, and ends on native.cancel", {
    skip: !hasBubblewrap && "jobs on Linux run in bubblewrap",
  }, async () => {
    const f = await setup();
    try {
      await f.call("runtime.install", { runtime: "engine" });
      const started = Date.now();
      const job = (await f.call(
        "native.run",
        { job: "wait", inputs: {}, values: {}, detach: true },
        "tool",
        "model",
      )) as PluginNativeResult;
      assert.equal(job.state, "running");
      assert.ok(Date.now() - started < 10_000, "answered before the 30 s job ended");
      const read = async () => (await f.call("native.result", { id: job.id }, "tool", "status")) as PluginNativeResult;
      assert.equal((await read()).state, "running");
      assert.equal(
        await f.call("native.cancel", { id: "not-a-job" }, "tool", "stop").catch(() => "refused"),
        "refused",
      );
      assert.equal(await f.call("native.cancel", { id: job.id }, "tool", "stop"), true);
      assert.equal(await f.ended(job.id), "cancelled");
      assert.equal(await f.call("native.cancel", { id: job.id }, "tool", "stop"), false, "no longer runs");
    } finally {
      await f.close();
    }
  });
});

describe("A detached native job and this computer's hardware", () => {
  it("answers this computer's platform, memory and graphics cards", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "hardware-"));
    try {
      let reads = 0;
      const hardware = async () => {
        reads++;
        return { ramGb: 32, appleSilicon: false, gpus: [{ name: "RTX 4070", memoryGb: 12 }] };
      };
      const native = new PluginNativeServices(root, [], { platform: "linux-x64", hardware });
      const ask = () =>
        native.call(
          manifest(),
          root,
          path.join(root, "s"),
          "native.hardware",
          {},
          { project: "g", directory: root },
          {
            method: "tool",
            name: "status",
            signal: new AbortController().signal,
          },
          () => {},
        );
      const expected = {
        platform: "linux-x64",
        ramGb: 32,
        appleSilicon: false,
        gpus: [{ name: "RTX 4070", memoryGb: 12 }],
      };
      assert.deepEqual(await ask(), expected);
      assert.deepEqual(await ask(), expected);
      assert.equal(reads, 1, "read once");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("A native job's bubblewrap on Linux", () => {
  const job = {
    binary: "/data/runtimes/engine/bin/engine",
    args: ["--prompt", "a chest"],
    cwd: "/data/jobs/1/inputs",
    scratch: "/data/jobs/1/scratch",
    reads: ["/data/runtimes/engine/bin", "/data/jobs/1/inputs"],
    writes: ["/data/jobs/1/output"],
  };
  const pairs = (args: string[], flag: string) =>
    args.flatMap((arg, i) => (arg === flag ? [`${args[i + 1]} -> ${args[i + 2]}`] : []));

  it("mounts no home folder, binds reads read-only and only outputs and scratch writable, with no network", () => {
    const args = bubblewrapArgs(job);
    assert.ok(args.includes("--unshare-all"), "no network");
    assert.ok(!args.some((arg) => arg === os.homedir() || arg === "/home" || arg === "/"), "no home, no root bind");
    assert.deepEqual(pairs(args, "--bind"), [
      "/data/jobs/1/output -> /data/jobs/1/output",
      "/data/jobs/1/scratch -> /data/jobs/1/scratch",
    ]);
    for (const read of job.reads) assert.ok(pairs(args, "--ro-bind-try").includes(`${read} -> ${read}`));
    assert.deepEqual(args.slice(-4), ["--", job.binary, "--prompt", "a chest"]);
  });

  it("hands the graphics devices only to a GPU job", () => {
    const devices = ["/dev/dri", "/dev/nvidia0", "/dev/nvidiactl"];
    assert.deepEqual(pairs(bubblewrapArgs(job, devices), "--dev-bind-try"), []);
    assert.deepEqual(
      pairs(bubblewrapArgs({ ...job, gpu: true }, devices), "--dev-bind-try"),
      devices.map((d) => `${d} -> ${d}`),
    );
  });

  it("finds DRM, NVIDIA and AMD compute devices, and nothing else", async () => {
    const dev = await mkdtemp(path.join(os.tmpdir(), "dev-"));
    try {
      for (const name of ["dri", "nvidia0", "nvidiactl", "nvidia-uvm", "kfd", "sda", "tty0", "null"])
        await writeFile(path.join(dev, name), "");
      assert.deepEqual(
        gpuDevices(dev).sort(),
        ["dri", "kfd", "nvidia-uvm", "nvidia0", "nvidiactl"].map((n) => path.posix.join(dev, n)).sort(),
      );
      assert.deepEqual(gpuDevices(path.join(dev, "missing")), []);
    } finally {
      await rm(dev, { recursive: true, force: true });
    }
  });
});
