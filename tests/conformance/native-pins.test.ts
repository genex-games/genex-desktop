import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";
import { readFile, rm, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  type PluginManifest,
  type PluginNativeRuntime,
  type PluginRuntimePin,
  installsRuntime,
  runtimePinFor,
} from "../../src/shared/plugins.ts";
import { validateManifest } from "../../src/substrate/plugins/manifest.ts";
import { PluginNativeServices } from "../../src/substrate/plugins/native.ts";

const PIN: PluginRuntimePin = {
  action: "install",
  url: "https://example.invalid/runtime.zip",
  sha256: "0".repeat(64),
  bytes: 1,
  unpackedBytes: Number.MAX_SAFE_INTEGER,
  format: "zip",
  entry: "tool",
  executable: "tool/tool.exe",
  notices: ["LICENSE"],
};

/** A plugin with one runtime, a confirmed install action and a string setting naming a program. */
function manifest(runtime: Partial<PluginNativeRuntime> = {}): PluginManifest {
  return {
    apiVersion: 3,
    id: "native-example",
    version: "1.0.0",
    name: "Native example",
    publisher: "Test",
    description: "A runtime pinned per computer",
    backend: "backend.mjs",
    capabilities: ["native-runtime", "settings"],
    tools: [],
    skills: [],
    panels: [],
    settings: [
      { key: "program", label: "Program", type: "string", default: "" },
      { key: "fast", label: "Fast", type: "boolean", default: false },
    ],
    actions: [{ name: "install", label: "Install", confirmation: "Download the pinned runtime" }],
    nativeRuntimes: [
      {
        id: "tool",
        label: "Tool",
        candidates: ["setting:program"],
        version: { args: ["--version"], pattern: "(\\d+\\.\\d+\\.\\d+)", minimum: "1.0.0" },
        ...runtime,
      },
    ],
    nativeJobs: [],
  };
}

describe("A native runtime's candidates in its manifest", () => {
  const ACCEPTED = [
    "/Applications/Tool.app/Contents/MacOS/Tool",
    "programfiles:Tool Foundation/Tool */tool.exe",
    "programfilesx86:Steam/steamapps/common/Tool/tool.exe",
    "localappdata:Programs/Tool/tool.exe",
    "opens:.tool/tool.exe",
    "package:ToolFoundation.Tool/Tool/tool.exe",
    "setting:program",
  ];
  for (const candidate of ACCEPTED)
    it(`accepts ${candidate}`, () => {
      assert.deepEqual(validateManifest(manifest({ candidates: [candidate] })).nativeRuntimes?.[0]?.candidates, [
        candidate,
      ]);
    });

  const REFUSED: Array<[string, RegExp]> = [
    ["programfiles:../Windows/System32/cmd.exe", /path/i],
    ["programfiles:C:/Windows/cmd.exe", /path/i],
    ["programfiles:..\\Windows\\System32\\cmd.exe", /Runtime candidates must use/],
    ["home:x\\..\\..\\Windows/cmd.exe", /Runtime candidates must use/],
    ["localappdata:Tool/../../x.exe", /path/i],
    ["opens:blend/tool.exe", /Runtime candidates must use/],
    ["opens:.blend", /Runtime candidates must use/],
    ["opens:.blend/../../x.exe", /path/i],
    ["package:../x/tool.exe", /Runtime candidates must use/],
    ["package:Tool", /Runtime candidates must use/],
    ["programfiles:A */B */tool.exe", /one \* pattern/],
    ["programfiles:A ** B/tool.exe", /one \* pattern/],
    ["setting:fast", /string setting/],
    ["setting:missing", /string setting/],
    ["setting:../program", /Runtime candidates must use/],
    ["registry:HKLM/Software/Tool", /Runtime candidates must use/],
  ];
  for (const [candidate, error] of REFUSED)
    it(`refuses ${candidate}`, () => {
      assert.throws(() => validateManifest(manifest({ candidates: [candidate] })), error);
    });
});

describe("A native runtime's pinned downloads", () => {
  it("pins one download per computer; a pin with no platform is Apple Silicon's", () => {
    const mac = { ...PIN, format: "dmg" as const };
    const x64 = { ...PIN, platform: "win32-x64" as const };
    const arm = { ...PIN, platform: "win32-arm64" as const };
    const runtime = validateManifest(manifest({ install: mac, installs: [x64, arm] })).nativeRuntimes?.[0];
    assert.ok(runtime);
    assert.equal(runtimePinFor(runtime, "darwin-arm64"), runtime.install);
    assert.equal(runtimePinFor(runtime, "win32-x64")?.platform, "win32-x64");
    assert.equal(runtimePinFor(runtime, "win32-arm64")?.platform, "win32-arm64");
    assert.equal(runtimePinFor(runtime, "darwin-x64"), undefined, "an Intel Mac has none");
    assert.equal(runtimePinFor(runtime, "linux-x64"), undefined);
  });

  it("knows the action that downloads a runtime, whether it pins one download or one per computer", () => {
    // Such an action gets the install's long deadline, not a plain action's three minutes.
    const linux = { ...PIN, action: "download", platform: "linux-x64" as const };
    assert.equal(installsRuntime(manifest({ installs: [linux] }), "download"), true);
    assert.equal(installsRuntime(manifest({ install: PIN }), "install"), true);
    assert.equal(installsRuntime(manifest({ installs: [linux] }), "install"), false);
    assert.equal(installsRuntime(manifest(), "install"), false);
  });

  const REFUSED: Array<[string, Partial<PluginNativeRuntime>, RegExp]> = [
    [
      "two pins for one computer",
      {
        installs: [
          { ...PIN, platform: "win32-x64" },
          { ...PIN, platform: "win32-x64" },
        ],
      },
      /platform of its own/,
    ],
    [
      "a platform-less pin beside an Apple Silicon one",
      { install: PIN, installs: [{ ...PIN, platform: "darwin-arm64" }] },
      /platform of its own/,
    ],
    ["a computer Genex doesn't know", { installs: [{ ...PIN, platform: "linux-arm64" as never }] }, /Invalid pinned/],
    [
      "an archive Genex doesn't unpack",
      { installs: [{ ...PIN, format: "7z" as never, platform: "win32-x64" }] },
      /Invalid pinned/,
    ],
    [
      "a plain http download",
      { installs: [{ ...PIN, url: "http://example.invalid/t.zip", platform: "win32-x64" }] },
      /Invalid pinned/,
    ],
    ["more than four pins", { installs: Array.from({ length: 5 }, () => ({ ...PIN })) }, /Invalid pinned/],
    ["installs that aren't a list", { installs: PIN as never }, /Invalid pinned/],
    [
      "an executable outside the archive",
      { installs: [{ ...PIN, executable: "../tool.exe", platform: "win32-x64" }] },
      /path/i,
    ],
    [
      "an executable a Windows path leads out of the archive",
      { installs: [{ ...PIN, executable: "tool\\..\\..\\x.exe", platform: "win32-x64" }] },
      /Invalid pinned/,
    ],
  ];
  for (const [label, runtime, error] of REFUSED)
    it(`refuses ${label}`, () => {
      assert.throws(() => validateManifest(manifest(runtime)), error);
    });

  it("Local Blender pins Blender for Apple Silicon and for Windows x64 and arm64", async () => {
    const blender = validateManifest(
      JSON.parse(await readFile(new URL("../../src/plugins/blender/plugin.json", import.meta.url), "utf8")),
    ).nativeRuntimes?.[0];
    assert.ok(blender);
    for (const platform of ["darwin-arm64", "win32-x64", "win32-arm64"])
      assert.ok(runtimePinFor(blender, platform), platform);
    assert.match(runtimePinFor(blender, "win32-x64")?.executable ?? "", /windows-x64\/blender\.exe$/);
  });
});

describe("Installing a native runtime on this computer", () => {
  async function service(platform: string, pin: Partial<typeof PIN> = {}) {
    const root = await mkdtemp(path.join(os.tmpdir(), "native-pins-"));
    const m = manifest({ installs: [{ ...PIN, ...pin, platform: "win32-x64" }] });
    m.tools.push({
      name: "install",
      description: "Download the runtime",
      parameters: { type: "object", properties: {} },
      confirmation: "Download the runtime",
    });
    const native = new PluginNativeServices(root, [], { platform, settings: async () => ({}) });
    const binding = { project: "game", directory: root };
    const call = (method: string, source = "tool", extra: Record<string, unknown> = {}, signal?: AbortSignal) =>
      native.call(
        m,
        root,
        root,
        method,
        { runtime: "tool", ...extra },
        binding,
        {
          method: source,
          name: "install",
          signal: signal ?? new AbortController().signal,
        },
        () => {},
      );
    return { root, call, close: () => rm(root, { recursive: true, force: true }) };
  }

  it("answers the download pinned for this computer, and none where none is pinned", async () => {
    const pc = await service("win32-x64");
    const mac = await service("darwin-arm64");
    try {
      const here = (await pc.call("runtime.detect")) as { download?: unknown; state: string };
      assert.equal(here.state, "missing");
      assert.deepEqual(here.download, { action: "install", url: PIN.url, bytes: PIN.bytes });
      const there = (await mac.call("runtime.detect")) as { download?: unknown };
      assert.equal(there.download, undefined);
    } finally {
      await pc.close();
      await mac.close();
    }
  });

  it("refuses to install on a computer with no pinned download, before any download starts", async () => {
    const mac = await service("darwin-arm64");
    try {
      await assert.rejects(mac.call("runtime.install"), /no download of Tool for this computer/);
      assert.equal(await mac.call("runtime.installation"), null, "nothing was started");
    } finally {
      await mac.close();
    }
  });

  it("starts the download pinned for this computer once the person confirmed it", async () => {
    const pc = await service("win32-x64");
    try {
      assert.deepEqual(await pc.call("runtime.install"), { started: true });
      // The person's own action joins it; the pin is larger than any disk, so both end at the space check.
      await assert.rejects(pc.call("runtime.install", "action"));
      const job = (await pc.call("runtime.installation")) as { active: boolean; phase: string };
      assert.equal(job.active, false);
      assert.equal(job.phase, "failed");
    } finally {
      await pc.close();
    }
  });

  it("lets the person's action detach from a download it starts, so its own deadline never cuts it short", async () => {
    // A small pin from a host that refuses at once: the download ends failed, never cancelled.
    const unreachable = { url: "https://127.0.0.1:9/tool.zip", bytes: 1024, unpackedBytes: 1024 };
    const pc = await service("win32-x64", unreachable);
    try {
      const deadline = new AbortController();
      deadline.abort();
      assert.deepEqual(await pc.call("runtime.install", "action", { detach: true }, deadline.signal), {
        started: true,
      });
      const ended = await waitForEnd(pc.call);
      assert.equal(ended.phase, "failed", "the action's spent deadline did not cancel it");
    } finally {
      await pc.close();
    }
  });

  it("answers a detached download only once its install record says it started, so the next read shows it", async () => {
    // The card reads the record as the action answers and follows a download only once it says so.
    const unreachable = { url: "https://127.0.0.1:9/tool.zip", bytes: 1024, unpackedBytes: 1024 };
    const pc = await service("win32-x64", unreachable);
    try {
      const stopped = { runtime: "tool", phase: "cancelled", completed: 512, total: 1024, active: false };
      const before = { ...stopped, updatedAt: "2026-01-01T00:00:00.000Z" };
      await writeFile(path.join(pc.root, "runtime-install-tool.json"), JSON.stringify(before));
      assert.deepEqual(await pc.call("runtime.install", "action", { detach: true }), { started: true });
      const job = (await pc.call("runtime.installation")) as { updatedAt: string };
      assert.notEqual(job.updatedAt, before.updatedAt, "the record is this download's, not the stopped one's");
      await waitForEnd(pc.call);
    } finally {
      await pc.close();
    }
  });

  it("still ties a download to the action that waits on it, when the action doesn't detach", async () => {
    const unreachable = { url: "https://127.0.0.1:9/tool.zip", bytes: 1024, unpackedBytes: 1024 };
    const pc = await service("win32-x64", unreachable);
    try {
      const deadline = new AbortController();
      deadline.abort();
      await assert.rejects(pc.call("runtime.install", "action", {}, deadline.signal));
      assert.equal((await waitForEnd(pc.call)).phase, "cancelled");
    } finally {
      await pc.close();
    }
  });
});

/** The install record once its download has ended. */
async function waitForEnd(call: (method: string) => Promise<unknown>) {
  for (let tries = 0; tries < 200; tries++) {
    const job = (await call("runtime.installation")) as { active: boolean; phase: string } | null;
    if (job && !job.active) return job;
    await setTimeout(25);
  }
  throw new Error("the download never ended");
}
