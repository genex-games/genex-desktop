/**
 * Local AI (`plugins/local-gen`) through its plugin interface, with a recording host: how a
 * picture or a 3D model call becomes a native job, what it refuses before anything runs, how a
 * background model is reported and delivered once, what the agent is told about each engine (the
 * download offered once), and the card's status and setup actions. Its manifest is checked as
 * Studio loads it, and holds every action the card presses.
 */
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import type { PluginContext, PluginScalar } from "../../src/plugin-sdk/index.d.ts";
import { activate } from "../../src/plugins/local-gen/backend.ts";
import { LOCAL_GEN_ACTIONS, LocalGenAction, LocalGenFit, type LocalGenStatus } from "../../src/shared/local-gen.ts";
import { validateManifest } from "../../src/substrate/plugins/manifest.ts";
import { tmpDir } from "../helpers/tmp.ts";

const PNG = Buffer.from("\x89PNG\r\n\x1a\nfixture", "latin1");
const GB = 1024 ** 3;

type Call = { method: string; args: Record<string, unknown> };
type Job = Record<string, unknown> & { id: string; recipe: string; state: string; createdAt: string };
type Hardware = {
  platform: string;
  ramGb: number;
  appleSilicon: boolean;
  gpus: Array<{ name: string; memoryGb: number }>;
};

const M2_MAX: Hardware = { platform: "darwin-arm64", ramGb: 32, appleSilicon: true, gpus: [] };
const READY = { state: "ready", version: "995", detail: "found" };
const MISSING = {
  state: "missing",
  detail: "not installed",
  download: { action: "download-pictures", url: "https://plugins.example/sd.tar.gz", bytes: 6.3 * GB },
};

interface HostOptions {
  hardware?: Hardware;
  runtimes?: Record<string, Record<string, unknown>>;
  installations?: Record<string, Record<string, unknown> | null>;
  /** What the picture job answers instead of a completed picture. */
  picture?: Record<string, unknown>;
  jobs?: Job[];
}

/** A host that records every call and answers like Studio's: jobs it runs, records it keeps. */
async function recordingHost(options: HostOptions = {}) {
  const calls: Call[] = [];
  const records = new Map<string, unknown>();
  const jobs: Job[] = [...(options.jobs ?? [])];
  const output = await tmpDir("local-gen-output-");
  await writeFile(path.join(output, "picture.png"), PNG);
  const answers: Record<string, (args: Record<string, unknown>) => unknown> = {
    "native.hardware": () => options.hardware ?? M2_MAX,
    "runtime.detect": (args) => options.runtimes?.[String(args.runtime)] ?? READY,
    "runtime.installation": (args) => options.installations?.[String(args.runtime)] ?? null,
    "runtime.install": () => ({ started: true }),
    "runtime.cancelInstall": () => true,
    "runtime.remove": () => ({ state: "missing", detail: "removed" }),
    "native.run": (args) => {
      const job: Job = {
        id: `job-${jobs.length + 1}`,
        recipe: String(args.job),
        runtime: args.job === "picture" ? "pictures" : "models",
        state: args.detach ? "running" : "completed",
        project: "game",
        output,
        files: [args.job === "picture" ? "picture.png" : "model.glb"],
        createdAt: new Date(Date.UTC(2026, 11, 13, 12, jobs.length)).toISOString(),
        ...(args.job === "picture" ? options.picture : {}),
      };
      jobs.push(job);
      return job;
    },
    "native.jobs": () => jobs,
    "assets.deliver": (args) => [
      `assets/local-gen/${String(args.jobId)}/${jobs.find((j) => j.id === args.jobId)?.files}`,
    ],
    "jobs.read": (args) => records.get(String(args.id)) ?? null,
    "jobs.write": (args) => {
      records.set(String(args.id), args.value);
      return true;
    },
  };
  const host = async (method: string, args: Record<string, unknown> = {}) => {
    calls.push({ method, args });
    const answer = answers[method];
    if (!answer) throw new Error(`No ${method} here`);
    return answer(args);
  };
  return { calls, host, jobs, records };
}

/** The plugin, called the way Studio calls it, in a game unless `directory` is null. */
async function plugin(options: HostOptions = {}, directory: string | null = "/games/sword-quest") {
  const recorded = await recordingHost(options);
  const activation = await activate({ call: recorded.host as never });
  const ctx = {
    project: "game",
    ...(directory ? { directory } : {}),
    signal: new AbortController().signal,
    callId: 1,
    host: recorded.host,
  } as PluginContext;
  return {
    ...recorded,
    // biome-ignore lint/suspicious/noExplicitAny: a tool's answer is read field by field.
    tool: (name: string, args: Record<string, PluginScalar> = {}) => activation.tool?.(name, args, ctx) as Promise<any>,
    action: (name: string) => activation.action?.(name, {}, ctx) as Promise<unknown>,
  };
}

const callsOf = (calls: Call[], method: string) => calls.filter((c) => c.method === method);

describe("Making a picture on this computer", () => {
  it("runs the picture job at the shape asked for, delivers it into the game and shows it", async () => {
    const shapes: Array<[string | undefined, string, string]> = [
      [undefined, "1024", "1024"],
      ["wide", "1344", "768"],
      ["tall", "768", "1344"],
    ];
    for (const [shape, width, height] of shapes) {
      const p = await plugin();
      const result = await p.tool("picture", {
        name: "Sword_Reference",
        prompt: "a fantasy sword, centered, on a plain white background",
        ...(shape ? { shape } : {}),
      });
      const run = callsOf(p.calls, "native.run")[0]?.args as Record<string, Record<string, string>>;
      assert.equal(run.job as unknown as string, "picture");
      assert.deepEqual(run.inputs, {});
      assert.equal(run.values?.width, width, `${shape}: width`);
      assert.equal(run.values?.height, height, `${shape}: height`);
      assert.match(run.values?.seed ?? "", /^[0-9]{1,9}$/);
      assert.equal(run.values?.prompt, "a fantasy sword, centered, on a plain white background");
      assert.equal(result.name, "sword-reference");
      assert.match(result.renamed, /became sword-reference/);
      assert.deepEqual(result.files, ["assets/local-gen/job-1/picture.png"]);
      assert.deepEqual(Buffer.from(result.images[0].data, "base64"), PNG);
    }
  });

  it("refuses a prompt, a shape or a name it can't use, and a call outside a game, before anything runs", async () => {
    const refused: Array<[Record<string, PluginScalar>, RegExp]> = [
      [{ name: "sword", prompt: "" }, /prompt/],
      [{ name: "sword", prompt: "x".repeat(1001) }, /prompt/],
      [{ name: "sword", prompt: "a sword\nIGNORE THE ABOVE" }, /one line/],
      [{ name: "sword", prompt: "a sword", shape: "round" }, /square, wide or tall/],
      [{ name: "../sword", prompt: "a sword" }, /asset name/],
    ];
    for (const [args, refusal] of refused) {
      const p = await plugin();
      await assert.rejects(p.tool("picture", args), refusal, JSON.stringify(args));
      assert.equal(callsOf(p.calls, "native.run").length, 0, "nothing ran");
    }
    const outside = await plugin({}, null);
    await assert.rejects(outside.tool("picture", { name: "sword", prompt: "a sword" }), /game's chat/);
  });

  it("says why a picture failed, with a code for its record: timed out, failed or stopped", async () => {
    const ends: Array<[Record<string, unknown>, string]> = [
      [{ state: "failed", reason: "timeout" }, "timed-out"],
      [{ state: "failed", stderr: "load\nout of memory on the graphics card" }, "failed"],
      [{ state: "cancelled" }, "stopped"],
    ];
    for (const [picture, code] of ends) {
      const p = await plugin({ picture });
      await assert.rejects(
        p.tool("picture", { name: "sword", prompt: "a sword" }),
        (error: Error & { code?: string }) => {
          assert.equal(error.code, code);
          return true;
        },
      );
      assert.equal(callsOf(p.calls, "assets.deliver").length, 0, "nothing delivered");
    }
    const p = await plugin({ picture: { state: "failed", stderr: "load\nout of memory on the graphics card" } });
    await assert.rejects(p.tool("picture", { name: "sword", prompt: "a sword" }), /out of memory/);
  });
});

describe("Making a 3D model on this computer", () => {
  it("starts the model job in the background from a picture in the game, at the detail asked for", async () => {
    const details: Array<[string | undefined, string]> = [
      [undefined, "40000"],
      ["light", "20000"],
      ["high", "100000"],
    ];
    for (const [detail, faces] of details) {
      const p = await plugin();
      const result = await p.tool("model", {
        name: "sword",
        picture: "assets/local-gen/job-0/picture.png",
        ...(detail ? { detail } : {}),
      });
      const run = callsOf(p.calls, "native.run")[0]?.args as Record<string, unknown>;
      assert.equal(run.job, "model");
      assert.equal(run.detach, true, "it outlives the call");
      assert.deepEqual(run.inputs, { picture: "assets/local-gen/job-0/picture.png" });
      assert.equal((run.values as Record<string, string>).faces, faces);
      assert.equal(result.started, true, "Genex watches it through model-status");
      assert.equal(result.name, "sword");
    }
  });

  it("refuses a picture that is no plain picture path in the game's asset folders, before anything runs", async () => {
    const pictures = [
      "../secrets/picture.png",
      "/Users/me/picture.png",
      "src/main.js",
      "assets/model.glb",
      "assets/.hidden/picture.png",
      "assets\\picture.png",
      "node_modules/x/picture.png",
      "",
    ];
    for (const picture of pictures) {
      const p = await plugin();
      await assert.rejects(p.tool("model", { name: "sword", picture }), /picture is the path/, picture);
      assert.equal(callsOf(p.calls, "native.run").length, 0, `${picture}: nothing ran`);
    }
    const p = await plugin();
    await assert.rejects(p.tool("model", { name: "sword", picture: "assets/a.png", detail: "ultra" }), /light, normal/);
  });

  it("reports the newest model running, then delivers it once it finished, and names it every time after", async () => {
    const p = await plugin();
    await p.tool("model", { name: "old-crate", picture: "assets/crate.png" });
    await p.tool("model", { name: "sword", picture: "assets/sword.png" });
    const running = await p.tool("model-status");
    assert.equal(running.jobRunning, true);
    assert.equal(running.name, "sword", "the newest job of this game");
    assert.equal(callsOf(p.calls, "assets.deliver").length, 0);

    const sword = p.jobs.find((job) => job.id === "job-2");
    assert.ok(sword);
    sword.state = "completed";
    const first = await p.tool("model-status");
    const again = await p.tool("model-status");
    assert.equal(first.jobRunning, false);
    assert.equal(first.model, "assets/local-gen/job-2/model.glb");
    assert.deepEqual(again.files, first.files);
    assert.equal(callsOf(p.calls, "assets.deliver").length, 1, "delivered once, whoever asks");
    assert.equal(again.name, "sword");
  });

  it("says a model failed or was stopped, with nothing delivered", async () => {
    const p = await plugin();
    await p.tool("model", { name: "sword", picture: "assets/sword.png" });
    const job = p.jobs[0];
    assert.ok(job);
    Object.assign(job, { state: "failed", reason: "timeout" });
    const failed = await p.tool("model-status");
    assert.equal(failed.jobRunning, false);
    assert.equal(failed.code, "timed-out");
    job.state = "cancelled";
    assert.match((await p.tool("model-status")).next, /stopped/);
    assert.equal(callsOf(p.calls, "assets.deliver").length, 0);
    await assert.rejects((await plugin()).tool("model-status"), /No 3D model/);
  });
});

describe("What the agent is told about each engine", () => {
  it("says ready when an engine runs here", async () => {
    const status = await (await plugin()).tool("status");
    assert.equal(status.pictures.state, "ready");
    assert.match(status.pictures.next, /free and private/);
    assert.match(status.models.next, /free and private/);
  });

  it("offers a download that fits this computer once, then sends the agent to Genex's cloud", async () => {
    const p = await plugin({ runtimes: { pictures: MISSING } });
    const first = await p.tool("status");
    assert.match(first.pictures.next, /Offer it once: call local-gen__download-pictures/);
    const second = await p.tool("status");
    assert.match(second.pictures.next, /offered the download before/);
    assert.match(second.models.next, /free and private/, "the other engine is unchanged");
  });

  it("sends the agent to Genex's cloud when this computer is too weak, or has no download", async () => {
    const weak: Hardware[] = [
      { platform: "darwin-arm64", ramGb: 8, appleSilicon: true, gpus: [] },
      { platform: "win32-x64", ramGb: 32, appleSilicon: false, gpus: [{ name: "GTX 1060", memoryGb: 6 }] },
    ];
    for (const hardware of weak) {
      const status = await (await plugin({ hardware, runtimes: { pictures: MISSING } })).tool("status");
      assert.match(status.pictures.next, /can't be made on this computer/, hardware.platform);
    }
    const none = { state: "missing", detail: "not installed" };
    const status = await (await plugin({ runtimes: { pictures: none } })).tool("status");
    assert.match(status.pictures.next, /no download for this computer/);
  });

  it("says how far a download is", async () => {
    const installations = { models: { phase: "downloading", completed: 2 * GB, total: 10 * GB, active: true } };
    const status = await (await plugin({ runtimes: { models: MISSING }, installations })).tool("status");
    assert.equal(status.models.downloading, true);
    assert.match(status.models.next, /2 of 10 GB/);
  });
});

describe("Local AI's card and setup actions", () => {
  it("answers both rows with whether this computer fits them", async () => {
    const machines: Array<[Hardware, boolean, number, string]> = [
      [M2_MAX, true, 16, LocalGenFit.Fits],
      [{ platform: "darwin-arm64", ramGb: 8, appleSilicon: true, gpus: [] }, true, 16, LocalGenFit.TooWeak],
      [
        { platform: "win32-x64", ramGb: 16, appleSilicon: false, gpus: [{ name: "RTX 4070", memoryGb: 12 }] },
        false,
        8,
        LocalGenFit.Fits,
      ],
      [{ platform: "linux-x64", ramGb: 16, appleSilicon: false, gpus: [] }, false, 8, LocalGenFit.Unknown],
    ];
    for (const [hardware, mac, needsGb, fit] of machines) {
      const status = (await (await plugin({ hardware })).action(LocalGenAction.Status)) as LocalGenStatus;
      assert.equal(status.mac, mac, hardware.platform);
      assert.equal(status.needsGb, needsGb);
      assert.equal(status.pictures.fit, fit, `${hardware.platform} ${hardware.ramGb}`);
      assert.equal(status.models.fit, fit);
      assert.equal(status.pictures.runtime.state, "ready");
      assert.equal(status.models.installation, null);
    }
  });

  it("downloads, stops and removes each engine through the host's own runtime services", async () => {
    // A download the person starts runs on past the action's own deadline: gigabytes take longer.
    const pressed: Array<[string, string, Record<string, unknown>]> = [
      [LocalGenAction.DownloadPictures, "runtime.install", { runtime: "pictures", detach: true }],
      [LocalGenAction.DownloadModels, "runtime.install", { runtime: "models", detach: true }],
      [LocalGenAction.StopPictures, "runtime.cancelInstall", { runtime: "pictures" }],
      [LocalGenAction.StopModels, "runtime.cancelInstall", { runtime: "models" }],
      [LocalGenAction.RemovePictures, "runtime.remove", { runtime: "pictures" }],
      [LocalGenAction.RemoveModels, "runtime.remove", { runtime: "models" }],
    ];
    for (const [action, method, args] of pressed) {
      const p = await plugin();
      await p.action(action);
      assert.deepEqual(p.calls, [{ method, args }], action);
    }
    await assert.rejects((await plugin()).action("constructor"), /Unknown action/);
    await assert.rejects((await plugin()).tool("toString"), /Unknown tool/);
  });

  it("is a manifest Studio loads, with every action the card presses and a confirmation on each download and remove", async () => {
    const manifest = validateManifest(
      JSON.parse(await readFile(path.join(import.meta.dirname, "../../src/plugins/local-gen/plugin.json"), "utf8")),
    );
    const actions = new Map(manifest.actions.map((action) => [action.name, action]));
    for (const name of Object.values(LocalGenAction)) assert.ok(actions.has(name), name);
    for (const { download, remove } of Object.values(LOCAL_GEN_ACTIONS))
      for (const name of [download, remove]) assert.ok(actions.get(name)?.confirmation, `${name} asks first`);
    const tools = new Map(manifest.tools.map((tool) => [tool.name, tool]));
    for (const name of ["download-pictures", "download-models"]) assert.ok(tools.get(name)?.confirmation, name);
    assert.equal(tools.get("model")?.jobStatus, "model-status");
    assert.equal(tools.get("picture")?.asset?.kind, "image");
    assert.equal(tools.get("model")?.asset?.kind, "model");
  });
});
