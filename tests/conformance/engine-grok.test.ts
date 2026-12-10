/**
 * Grok Build: a delegated harness the studio runs inside its own sandbox.
 *
 * Every stream was recorded from the real Grok Build CLI (`fixtures/transcripts/grok-*`), so the
 * translation, the command line, the environment, the sandbox and every ending are exercised without
 * an account or the network. `grok-live-*` are turns on a real Grok account (X Premium+), in Genex's
 * sandbox, scrubbed of the Mac's folders and the person's name; `grok-outdated-cli-*` is xAI refusing
 * CLI 1.0.3 on that account; the signed-out probe and run are the CLI on its own. `grok-standin-*`
 * had the CLI talk to a scripted stand-in for xAI's API, for answers a healthy account does not give
 * on demand (401, 404, 429, a call headless mode refused): their words are the stand-in's, the events
 * around them the CLI's.
 */
import assert from "node:assert/strict";
import { constants, existsSync } from "node:fs";
import { access, mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  grokEnv,
  grokTurnArgv,
  parseGrokProbe,
  renewGrokSignIn,
  sessionSignIn,
  signInRenewal,
  type GrokProbe,
} from "../../src/substrate/engines/grok-cli.ts";
import { grokStderrStatus, grokStream, parseGrokLine } from "../../src/substrate/engines/grok-events.ts";
import {
  GrokEngine,
  grokEvents,
  grokOutside,
  type GrokExec,
  type GrokInvocation,
} from "../../src/substrate/engines/grok.ts";
import { EngineError, type DelegateEvent } from "../../src/substrate/engines/types.ts";
import { GENEX_MARK } from "../../src/substrate/engines/genex-mark-prompts.ts";
import { MessageFrom } from "../../src/shared/engine-requests.ts";
import { ProcessSandbox } from "../../src/substrate/spawn.ts";
import { stopOutlived } from "../helpers/session-tree.ts";
import { tmpDir } from "../helpers/tmp.ts";

/** POSIX only: Windows ends a session's tree with taskkill, by its parent ids. */
const POSIX_ONLY = process.platform === "win32" ? "taskkill already ends the tree on Windows" : false;

const FIXTURES = path.join(import.meta.dirname, "..", "fixtures", "transcripts");
/** A picture's bytes as a PNG begins: enough for the studio to call it one. */
const PNG_DATA = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(8),
]).toString("base64");
const fixture = (name: string) => readFile(path.join(FIXTURES, name), "utf8");
const events = async (name: string) =>
  (await fixture(name))
    .split("\n")
    .map(parseGrokLine)
    .filter((event): event is Record<string, unknown> => event !== null);

/** A recorded stream through one translator, everything it said gathered. */
async function translate(name: string) {
  const stream = grokStream();
  const said = [...(await events(name)).map((event) => stream.translate(event)), stream.flush()];
  const mirrored = said.flatMap((part) => part.events);
  return {
    said,
    rows: mirrored.filter((event) => event.type === "assistant" || event.type === "user" || event.type === "result"),
    deltas: mirrored.filter((event) => event.type === "text_delta"),
    sessionId: said.findLast((part) => part.sessionId)?.sessionId,
    failure: said.findLast((part) => part.failure)?.failure,
  };
}

const parts = (row: { payload: unknown }) => (row.payload as { parts: Array<Record<string, unknown>> }).parts;

describe("Grok Build's stream", () => {
  it("mirrors a build as the chat's rows: thoughts, replies, each tool call with its result, the summary", async () => {
    const { rows, sessionId } = await translate("grok-live-build-1.0.70.jsonl");
    const shapes = rows.flatMap((row) => parts(row).map((part) => `${row.type}:${String(part.type)}`));
    assert.deepEqual(shapes, [
      "assistant:thinking",
      "assistant:text",
      "assistant:tool_use",
      "user:tool_result",
      "assistant:tool_use",
      "user:tool_result",
      "assistant:thinking",
      "assistant:text",
      "assistant:tool_use",
      "assistant:tool_use",
      "user:tool_result",
      "user:tool_result",
      "assistant:text",
    ]);
    const used = rows.flatMap(parts).filter((part) => part.type === "tool_use");
    assert.deepEqual(
      used.map((part) => part.name),
      ["LS", "Read", "Write", "mcp__studio__checkpoint"],
      "Grok's own tools read as the Claude Code tools they are, the studio bridge as the studio's tool",
    );
    const results = new Map(
      rows
        .flatMap(parts)
        .filter((part) => part.type === "tool_result")
        .map((part) => [part.tool_use_id, String(part.content)]),
    );
    const [list, read, write, checkpoint] = used.map((part) => results.get(part.id) ?? "");
    assert.match(list ?? "", /index\.html/, "a listing's words are in its raw output, not its content");
    assert.match(read ?? "", /<!doctype html>/);
    assert.match(write ?? "", /Wrote file successfully/, "an edit's words are in its raw output, not its diff");
    assert.match(checkpoint ?? "", /Shown to the user/);
    const texts = rows.flatMap(parts).filter((part) => part.type === "text");
    assert.equal(texts.at(-1)?.text, "I replaced the empty `index.html` with a dark page that centers a red square.");
    assert.equal(sessionId, "01a1735b-2754-7a82-92a8-305b7dae91b1");
  });

  it("streams each reply's words as they arrive, one stream per reply, each the reply's own row", async () => {
    const { deltas, rows } = await translate("grok-live-build-1.0.70.jsonl");
    const streams = new Map<string, string>();
    for (const event of deltas) {
      const { streamId, delta } = event.payload as { streamId: string; delta: string };
      streams.set(streamId, (streams.get(streamId) ?? "") + delta);
    }
    const texts = rows
      .flatMap(parts)
      .filter((part) => part.type === "text")
      .map((part) => part.text);
    assert.equal(streams.size, 3);
    assert.deepEqual([...streams.values()], texts);
  });

  it("counts the turn's tokens and price as the CLI's own total, uncached input apart from cache reads", async () => {
    const { said } = await translate("grok-live-build-1.0.70.jsonl");
    const ended = said.findLast((part) => part.totals);
    assert.deepEqual(ended?.totals, {
      input_tokens: 13_782,
      output_tokens: 911,
      cache_read_tokens: 44_928,
      cache_write_tokens: 0,
      reasoning_tokens: 477,
      cost_usd: 0.01886796,
    });
    assert.equal(ended?.turns, 4, "the model rounds the CLI counted");
    const responses = said.filter((part) => part.usage);
    assert.equal(responses.length, 4, "one reading per model response, for a run cut short");
    assert.deepEqual(
      responses.map((part) => part.promptTokens),
      [14_219, 14_525, 14_650, 15_316],
      "each response's whole prompt, cached or not: the context it filled",
    );
  });

  it("mirrors a read-only session that looked with its shell and read the file, and answered", async () => {
    const { rows } = await translate("grok-live-readonly-1.0.70.jsonl");
    const used = rows.flatMap(parts).filter((part) => part.type === "tool_use");
    assert.deepEqual(
      used.map((part) => part.name),
      ["Bash", "Read"],
      "approved inside a sandbox that writes only its folder",
    );
    const failed = rows.flatMap(parts).filter((part) => part.type === "tool_result" && part.is_error);
    assert.deepEqual(failed, []);
    assert.equal(rows.flatMap(parts).at(-1)?.text, "The square is blue.");
  });

  it("reads a refused or failed call as an error result, so the chat shows it failed", async () => {
    const { rows } = await translate("grok-standin-refused-command-1.0.70.jsonl");
    const result = rows.flatMap(parts).find((part) => part.type === "tool_result");
    assert.equal(result?.is_error, true);
    assert.match(String(result?.content), /cancelled/);
  });

  it("says a failure with the status xAI answered, from the error's own fields", async () => {
    assert.deepEqual((await translate("grok-standin-auth-failed-1.0.70.jsonl")).failure?.status, 401);
    assert.deepEqual((await translate("grok-standin-model-refused-1.0.70.jsonl")).failure?.status, 404);
    assert.deepEqual((await translate("grok-outdated-cli-1.0.3.jsonl")).failure?.status, 426);
    const signedOut = (await translate("grok-not-signed-in-1.0.70.jsonl")).failure;
    assert.equal(signedOut?.status, null, "no status: the engine asks the CLI whether it is signed in");
    assert.match(String(signedOut?.message), /grok login/);
    const limited = await translate("grok-standin-rate-limit-1.0.70.jsonl");
    assert.equal(limited.failure?.status, null, "Grok's own error names no status after its retries");
    assert.equal(
      grokStderrStatus(await fixture("grok-standin-rate-limit-1.0.70.stderr")),
      429,
      "its error log does, as a field",
    );
    assert.equal(
      grokStderrStatus("ERROR something status=oops\nWARN status=500 other"),
      null,
      "only an error line counts",
    );
    assert.equal(grokStderrStatus(""), null);
    assert.equal(
      grokStderrStatus(await fixture("grok-outdated-cli-1.0.3.stderr")),
      426,
      "a real log, coloured whatever NO_COLOR says, still names its status",
    );
  });

  it("reports a compaction and the session it kept", async () => {
    const { said, sessionId } = await translate("grok-live-compact-1.0.70.jsonl");
    assert.ok(said.some((part) => part.compacted));
    assert.equal(sessionId, "01a1735b-2754-7a82-92a8-305b7dae91b1");
  });

  it("reads a studio bridge command as the studio tool it calls", () => {
    const stream = grokStream();
    const out = stream.translate({
      type: "tool_call",
      toolCallId: "call_9",
      toolName: "run_terminal_command",
      status: "pending",
      rawInput: { command: "node .studio/bridge/tool.mjs capture --json '{}'", description: "Look at the game" },
    });
    assert.equal(parts(out.events[0] as { payload: unknown })[0]?.name, "mcp__studio__capture");
  });

  it("ignores lines it does not know and lines that are not events", () => {
    assert.equal(parseGrokLine("warning: grok-4.7 has no effort levels"), null);
    assert.equal(parseGrokLine("[1,2]"), null);
    assert.deepEqual(grokStream().translate({ type: "available_commands", tools: [] }).events, []);
    assert.deepEqual(grokStream().translate({ type: "something_new" }).events, []);
  });
});

const probed = async (name: string): Promise<GrokProbe> => parseGrokProbe((await fixture(name)).split("\n"));
const SIGNED_IN = "grok-live-probe-signed-in-1.0.70.jsonl";
const ready = async () => ({
  ready: true,
  path: "/Users/me/.grok/bin/grok",
  version: "grok 1.0.70 (f50904eaee6c)",
  detail: "ok",
});

async function* replay(list: Array<Record<string, unknown>>): AsyncGenerator<Record<string, unknown>> {
  for (const event of list) yield event;
}

/** An engine whose sessions replay `stream`, recording each invocation and the prompt it was handed. */
async function engineWith(
  stream: (invocation: GrokInvocation) => AsyncIterable<Record<string, unknown>>,
  options: {
    probe?: string;
    home?: string;
    platform?: NodeJS.Platform;
    renewSignIn?: (renewal: { scope: string; leadSeconds: number }) => Promise<void>;
    clock?: () => number;
    toolPath?: () => Promise<string>;
  } = {},
) {
  const root = await tmpDir("grok-engine-");
  const seen: GrokInvocation[] = [];
  const prompts: unknown[] = [];
  const beside: Array<Record<string, Buffer>> = [];
  const execFn: GrokExec = async function* (invocation) {
    seen.push(invocation);
    const file = invocation.argv[invocation.argv.indexOf("--prompt-file") + 1];
    if (invocation.argv.includes("--prompt-file") && file) {
      prompts.push(JSON.parse(await readFile(file, "utf8")));
      beside.push(await filesBeside(file));
    }
    yield* stream(invocation);
  };
  const engine = new GrokEngine({
    scratchRoot: path.join(root, "scratch"),
    protectedPaths: [path.join(root, "secrets"), path.join(root, "engine-homes")],
    home: options.home ?? path.join(root, "home", ".grok"),
    execFn,
    resolveCli: ready,
    probe: () => probed(options.probe ?? SIGNED_IN),
    ...(options.platform ? { platform: options.platform } : {}),
    ...(options.renewSignIn ? { renewSignIn: options.renewSignIn } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.toolPath ? { toolPath: options.toolPath } : {}),
  });
  return { engine, seen, prompts, beside, root };
}

/** The files beside a turn's prompt file while the turn runs: its pictures, by path. */
async function filesBeside(promptFile: string): Promise<Record<string, Buffer>> {
  const folder = path.dirname(promptFile);
  const names = (await readdir(folder)).filter((name) => name !== path.basename(promptFile));
  return Object.fromEntries(
    await Promise.all(names.map(async (name) => [path.join(folder, name), await readFile(path.join(folder, name))])),
  );
}

/** A turn's prompt words, and that its file holds nothing else: Grok drops a picture block. */
function promptWords(prompt: unknown): string {
  const blocks = prompt as Array<{ type: string; text: string }>;
  assert.equal(blocks.length, 1, "the words alone: Grok Build reads no picture from its prompt file");
  assert.equal(blocks[0]?.type, "text");
  return blocks[0]?.text ?? "";
}

/** The pictures a turn had: each a file beside its prompt, named in the words for Grok's read_file. */
function assertPicturesNamed(words: string, files: Record<string, Buffer> | undefined): void {
  const pictures = Object.entries(files ?? {});
  assert.equal(pictures.length, 1, "a picture whose bytes are no picture stays out");
  const [file, bytes] = pictures[0] ?? ["", Buffer.alloc(0)];
  assert.match(file, /\.png$/, "the bytes name its type");
  assert.deepEqual(bytes, Buffer.from(PNG_DATA, "base64"));
  assert.ok(words.includes(file), "the words name the picture's file");
  assert.match(words, /read_file/, "for Grok's own read_file, which shows a picture as one");
}

async function game(): Promise<string> {
  const dir = await tmpDir("grok-game-");
  await writeFile(path.join(dir, "main.js"), "export const x = 1;\n");
  return dir;
}

const flag = (argv: readonly string[] | undefined, name: string) => {
  const at = argv?.indexOf(name) ?? -1;
  return at < 0 ? undefined : argv?.[at + 1];
};

describe("Grok Build's sign-in and models", () => {
  it("reads whose sign-in Grok runs on and the models it offers, from the CLI's own typed answers", async () => {
    const signedOut = await probed("grok-probe-signed-out-1.0.70.jsonl");
    assert.deepEqual(signedOut.account, { method: null, email: null, blocked: null });
    const [latest, older] = signedOut.models;
    assert.deepEqual(
      { id: latest?.id, label: latest?.label, context: latest?.contextWindow, default: latest?.providerDefault },
      { id: "grok-4.6", label: "Grok 4.6", context: 500_000, default: true },
    );
    assert.deepEqual(latest?.efforts, ["low", "medium", "high", "xhigh"], "least to most, as the composer lists them");
    assert.equal(latest?.defaultEffort, "high");
    assert.equal(older?.providerDefault, undefined);
    assert.equal(latest?.supportsVision, true, "Grok takes pictures in a prompt");
    assert.equal((await probed("grok-standin-probe-api-key-1.0.70.jsonl")).account.method, "xai.api_key");
    const signedIn = await probed(SIGNED_IN);
    assert.equal(signedIn.account.method, "cached_token", "the person's own `grok login`");
    assert.deepEqual(
      signedIn.models.map((model) => [model.id, model.label, model.contextWindow, model.providerDefault === true]),
      [
        ["grok-4.7", "Grok 4.7", 256_000, true],
        ["grok-4.7-build-fast", "Grok 4.7 Fast", 256_000, false],
        ["grok-4.6", "Grok 4.6", 256_000, false],
        ["grok-4.5", "Grok 4.5", 500_000, false],
      ],
      "a signed-in account's models, as xAI listed them for it",
    );
    assert.throws(() => parseGrokProbe(["not json", "{}"]), /could not be read/);
  });

  it("says what to do at each step: install, fix the install, sign in, or go", async () => {
    const at = (resolveCli: () => Promise<{ ready: boolean; path?: string; detail: string }>, probe = SIGNED_IN) =>
      new GrokEngine({ resolveCli, probe: () => probed(probe) }).status();
    const missing = await at(async () => ({ ready: false, detail: "missing" }));
    assert.equal(missing.code, "not_installed");
    assert.match(missing.remedy ?? "", /Install Grok Build/);
    const broken = await at(async () => ({
      ready: false,
      path: "/x/grok",
      detail: "Required CLI options are unavailable",
    }));
    assert.deepEqual([broken.code, broken.detail], ["error", "Required CLI options are unavailable"]);
    const signedOut = await at(ready, "grok-probe-signed-out-1.0.70.jsonl");
    assert.equal(signedOut.code, "needs_login");
    assert.match(signedOut.remedy ?? "", /Sign in to Grok/);
    const go = await at(ready);
    assert.deepEqual([go.code, go.detail], ["ready", "Grok Build 1.0.70, 4 models"]);
    const silent = await new GrokEngine({
      resolveCli: ready,
      probe: async () => {
        throw new Error("grok agent did not answer");
      },
    }).status();
    assert.equal(silent.code, "error", "a CLI that does not answer is never called signed out");
  });

  it("is the CLI's own sign-in once it says one, and no one's before", async () => {
    const { engine } = await engineWith(() => replay([]));
    assert.equal((await engine.account()).source, "system");
    assert.equal((await engine.account()).cli.version, "1.0.70", "the number Settings shows beside the name");
    const signedOut = await engineWith(() => replay([]), { probe: "grok-probe-signed-out-1.0.70.jsonl" });
    assert.equal((await signedOut.engine.account()).source, "none");
  });
});

describe("Grok Build sessions", () => {
  it("a prompt Genex wrote reads under the non-user mark; the person's words go in as written", async () => {
    const { engine, prompts } = await engineWith(async function* () {
      yield* await events("grok-live-build-1.0.70.jsonl");
    });
    const cwd = await game();
    await engine.delegate({ cwd, prompt: "The build landed. Make the cover.", from: MessageFrom.Genex });
    await engine.delegate({ cwd, prompt: "stop building", from: MessageFrom.Person });
    const genex = promptWords(prompts[0]);
    assert.ok(genex.startsWith(`${GENEX_MARK}\nThe build landed. Make the cover.`), genex);
    assert.match(promptWords(prompts[1]), /^stop building/);
  });

  it("builds from a prompt file, approving calls only inside the studio's sandbox, and mirrors every event", async () => {
    const { engine, seen, prompts } = await engineWith(async function* () {
      yield* await events("grok-live-build-1.0.70.jsonl");
    });
    const cwd = await game();
    const mirrored: DelegateEvent[] = [];
    const result = await engine.delegate({
      cwd,
      prompt: "Make a red square",
      onEvent: (event) => mirrored.push(event),
    });
    assert.equal(result.ok, true);
    assert.equal(result.summary, "I replaced the empty `index.html` with a dark page that centers a red square.");
    assert.equal(result.sessionId, "01a1735b-2754-7a82-92a8-305b7dae91b1");
    assert.equal(result.billing, "subscription", "the person's own Grok sign-in is their plan, not a bill");
    assert.deepEqual(
      { input: result.usage.input_tokens, cached: result.usage.cache_read_tokens, output: result.usage.output_tokens },
      { input: 13_782, cached: 44_928, output: 911 },
    );
    assert.equal(result.contextTokens, 15_316, "the last response's whole prompt");
    const [invocation] = seen;
    const argv = invocation?.argv ?? [];
    assert.equal(flag(argv, "--output-format"), "streaming-json");
    assert.equal(flag(argv, "--cwd"), invocation?.cwd);
    assert.equal(flag(argv, "--sandbox"), "off", "the studio's sandbox holds it, never a second one inside");
    assert.ok(argv.includes("--always-approve"), "nobody is there to approve a build's calls");
    assert.ok(argv.includes("--no-wait-for-background"), "nothing it starts outlives the turn");
    assert.match(flag(argv, "--disallowed-tools") ?? "", /ask_user_question/);
    assert.match(
      flag(argv, "--disallowed-tools") ?? "",
      /update_goal/,
      "no studio turn sets Grok's own goal, so marking it done only fails",
    );
    assert.equal(flag(argv, "--model"), undefined, "with no pick, Grok's own default runs");
    assert.deepEqual(prompts[0], [{ type: "text", text: (prompts[0] as Array<{ text: string }>)[0]?.text }]);
    assert.match((prompts[0] as Array<{ text: string }>)[0]?.text ?? "", /^Make a red square/);
    assert.equal(invocation?.cwd, await realpath(cwd), "a build runs in its workspace");
    assert.deepEqual(invocation?.domains, [
      "api.x.ai",
      "cli-chat-proxy.grok.com",
      "auth.x.ai",
      "accounts.x.ai",
      "grok.com",
    ]);
    const rows = mirrored.filter((event) => event.type === "assistant" || event.type === "user");
    assert.equal(rows.length, 13);
    assert.ok(
      mirrored.some((event) => event.type === "context"),
      "how full the context is, after each response",
    );
  });

  it("runs on the person's own Grok home, never an xAI key, and loads none of their other tools' servers or hooks", async () => {
    const home = path.join(os.tmpdir(), "grok-home-example", ".grok");
    const env = grokEnv(home);
    assert.equal(env.GROK_HOME, home, "named outright: on Windows the sandbox's own user runs it");
    assert.equal(env.XAI_API_KEY, undefined);
    for (const name of [
      "GROK_CLAUDE_MCPS_ENABLED",
      "GROK_CLAUDE_HOOKS_ENABLED",
      "GROK_CURSOR_MCPS_ENABLED",
      "GROK_MEMORY",
    ])
      assert.equal(env[name], "0", name);
    assert.equal(env.GROK_DISABLE_AUTOUPDATER, "1");
    assert.equal(env.RUST_LOG, "error", "its error log names a failed call's status");
    const { engine, seen } = await engineWith(() => replay([]), { home });
    const cwd = await game();
    // Linux denies only settings that are there: a deny on a missing path leaves a stand-in file.
    await mkdir(path.join(cwd, ".grok"));
    await engine.delegate({ cwd, prompt: "x" });
    const sandbox = seen[0]?.sandbox;
    assert.deepEqual(sandbox?.ownHome, [home], "its own home: the sign-in it reads and the sessions it keeps");
    assert.ok(
      sandbox?.denyWrite?.some((dir) => dir.endsWith(`${path.sep}.grok`)),
      "a game's own Grok settings stay as they are",
    );
  });

  it("on Windows reads a copy of Grok's sign-in in the run's own folder, without its refresh tokens, gone after (#531)", async () => {
    // Grok gives `auth.json` to the Windows user who signed in alone, on every read and write; a
    // session runs as the sandbox's own user, which could not open it.
    const home = path.join(await tmpDir("grok-sign-in-"), ".grok");
    await mkdir(home, { recursive: true });
    const signIn = JSON.stringify({
      "grok.com": { key: "access-1", auth_mode: "oidc", user_id: "u1", refresh_token: "refresh-1", expires_at: "x" },
      "api.x.ai": { key: "access-2", auth_mode: "external", user_id: "u1" },
    });
    await writeFile(path.join(home, "auth.json"), signIn);
    const copies: Array<{ copy: string | undefined; text: string; prompt: string | undefined }> = [];
    const stream = async function* (invocation: GrokInvocation) {
      const copy = invocation.env.GROK_AUTH_PATH;
      copies.push({
        copy,
        text: copy ? await readFile(copy, "utf8") : "",
        prompt: flag(invocation.argv, "--prompt-file"),
      });
      yield* replay([]);
    };
    const { engine } = await engineWith(stream, { home, platform: "win32" });
    await engine.delegate({ cwd: await game(), prompt: "x" });
    await engine.delegate({ cwd: await game(), prompt: "", compact: true, resume: "s" });
    assert.equal(copies.length, 2, "a turn and a compaction");
    for (const { copy, text } of copies) {
      assert.ok(copy, "the session is pointed at the copy");
      assert.deepEqual(JSON.parse(text), {
        "grok.com": { key: "access-1", auth_mode: "oidc", user_id: "u1", expires_at: "x" },
        "api.x.ai": { key: "access-2", auth_mode: "external", user_id: "u1" },
      });
      assert.equal(existsSync(copy), false, "the copy goes with the run");
    }
    assert.equal(path.dirname(copies[0]?.copy ?? ""), path.dirname(copies[0]?.prompt ?? "-"), "beside its prompt");
    assert.equal(await readFile(path.join(home, "auth.json"), "utf8"), signIn, "the person's own sign-in as it was");

    const mac = await engineWith(stream, { home, platform: "darwin" });
    await mac.engine.delegate({ cwd: await game(), prompt: "x" });
    assert.equal(copies.at(-1)?.copy, undefined, "a Mac session runs as the person and reads Grok's own file");
  });

  it("knows when a sign-in would not outlast a session, and how early Grok must count it due to renew it now", () => {
    const now = Date.parse("2026-10-29T12:00:00Z");
    const at = (offsetMs: number) => new Date(now + offsetMs).toISOString();
    const DAY = 24 * 60 * 60_000;
    const entry = (fields: Record<string, unknown>) =>
      JSON.stringify({ "grok.com": { key: "access", create_time: at(-DAY), refresh_token: "r", ...fields } });
    const renewal = (fields: Record<string, unknown>) => signInRenewal(entry(fields), now);
    const soon = renewal({ expires_at: at(10 * 60_000) });
    assert.equal(soon?.scope, "grok.com");
    assert.ok((soon?.leadSeconds ?? 0) >= 10 * 60, "ten minutes left of a day: due at once");
    assert.equal(renewal({ expires_at: at(-60 * 60_000) })?.leadSeconds, 300, "expired: Grok's own lead does it");
    assert.equal(renewal({ expires_at: at(3 * DAY) }), null, "three days left");
    // An hour-long token is renewed with half of it left, so the lead stays short of a new one's life.
    const hour = { create_time: at(-40 * 60_000), expires_at: at(20 * 60_000) };
    const hourly = renewal(hour)?.leadSeconds ?? 0;
    assert.ok(hourly >= 20 * 60 && hourly < 30 * 60, `twenty minutes left of an hour: ${hourly}`);
    assert.equal(renewal({ create_time: at(0), expires_at: at(60 * 60_000) }), null, "an hour just minted");
    assert.equal(renewal({ refresh_token: undefined, expires_at: at(60_000) }), null, "no refresh token to renew with");
    for (const fields of [{}, { expires_at: "soon" }, { expires_at: at(60_000), create_time: "then" }])
      assert.equal(renewal(fields), null, JSON.stringify(fields));
    for (const text of ["", "not json", "[]", '{"grok.com": null}']) assert.equal(signInRenewal(text, now), null);
    const two = JSON.stringify({
      "api.x.ai": { key: "k", create_time: at(-DAY), refresh_token: "r", expires_at: at(60 * 60_000) },
      "grok.com": { key: "a", create_time: at(-DAY), refresh_token: "r", expires_at: at(30 * 60_000) },
    });
    assert.equal(signInRenewal(two, now)?.scope, "grok.com", "the account that expires first counts");
  });

  it("on Windows has the person's own Grok renew a sign-in about to expire before a session copies it, once", async () => {
    // A session's copy has no refresh token, so it can never renew itself (#531).
    const home = path.join(await tmpDir("grok-renew-"), ".grok");
    await mkdir(home, { recursive: true });
    const file = path.join(home, "auth.json");
    let now = Date.now();
    const signIn = (key: string, ageMs: number, leftMs: number) =>
      JSON.stringify({
        "grok.com": {
          key,
          refresh_token: `refresh-${key}`,
          create_time: new Date(now - ageMs).toISOString(),
          expires_at: new Date(now + leftMs).toISOString(),
        },
      });
    const DAY = 24 * 60 * 60_000;
    await writeFile(file, signIn("access-1", DAY, 10 * 60_000));
    const asked: Array<{ scope: string; leadSeconds: number }> = [];
    const renewSignIn = async (renewal: { scope: string; leadSeconds: number }) => {
      asked.push(renewal);
      await writeFile(file, signIn("access-2", 0, 7 * DAY));
    };
    const keys: Array<string | undefined> = [];
    const stream = async function* (invocation: GrokInvocation) {
      const copy = invocation.env.GROK_AUTH_PATH;
      keys.push(copy ? JSON.parse(await readFile(copy, "utf8"))["grok.com"]?.key : undefined);
      yield* replay([]);
    };
    const { engine } = await engineWith(stream, { home, platform: "win32", renewSignIn });
    await Promise.all([
      engine.delegate({ cwd: await game(), prompt: "x" }),
      engine.delegate({ cwd: await game(), prompt: "y" }),
    ]);
    await engine.delegate({ cwd: await game(), prompt: "z" });
    assert.deepEqual(keys, ["access-2", "access-2", "access-2"], "every session reads the renewed sign-in");
    assert.equal(asked.length, 1, "one renewal for the runs that waited on it, none once renewed");
    assert.equal(asked[0]?.scope, "grok.com");
    assert.ok((asked[0]?.leadSeconds ?? 0) >= 10 * 60, "early enough that Grok renews it at once");

    await writeFile(file, signIn("dead", DAY, -60_000));
    const stuck = await engineWith(stream, {
      home,
      platform: "win32",
      clock: () => now,
      renewSignIn: async (renewal) => {
        asked.push(renewal);
      },
    });
    await stuck.engine.delegate({ cwd: await game(), prompt: "x" });
    await stuck.engine.delegate({ cwd: await game(), prompt: "x" });
    assert.equal(asked.length, 2, "a sign-in a renewal left as it was waits before it is tried again");
    assert.deepEqual(keys.slice(-2), ["dead", "dead"], "the session still gets what there is");
    now += 10 * 60_000;
    await stuck.engine.delegate({ cwd: await game(), prompt: "x" });
    assert.equal(asked.length, 3, "and is tried again later: the failure may have passed");

    const mac = await engineWith(stream, { home, platform: "darwin", renewSignIn });
    await mac.engine.delegate({ cwd: await game(), prompt: "x" });
    assert.equal(asked.length, 3, "a Mac session renews its sign-in itself");
  });

  it("waits only so long on a renewal, which Grok finishes and writes before it is asked to stop", {
    skip: process.platform === "win32" && "a shell script stands in for grok",
  }, async () => {
    // Stopping Grok between xAI's answer and its write would leave the person a spent refresh token.
    const root = await tmpDir("grok-renewal-");
    const home = path.join(root, ".grok");
    await mkdir(home, { recursive: true });
    const file = path.join(home, "auth.json");
    const expiring = (offsetMs: number) =>
      JSON.stringify({ "grok.com": { key: "k", expires_at: new Date(Date.now() + offsetMs).toISOString() } });
    await writeFile(file, expiring(60_000));
    const log = path.join(root, "log.txt");
    const script = path.join(root, "grok.mjs");
    await writeFile(
      script,
      `import { appendFileSync, writeFileSync } from "node:fs";
const log = (line) => appendFileSync(${JSON.stringify(log)}, line + "\\n");
log("lead " + process.env.GROK_AUTH_EARLY_INVALIDATION_SECS + " " + process.argv.slice(2).join(" "));
process.stdin.on("end", () => { log("input closed"); process.exit(0); });
process.stdin.resume();
setTimeout(() => { writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(expiring(7 * 24 * 60 * 60_000))}); log("renewed"); }, 800);
`,
    );
    const grok = path.join(root, "grok");
    await writeFile(grok, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
    const started = Date.now();
    await renewGrokSignIn(grok, {
      env: { PATH: process.env.PATH ?? "" },
      cwd: root,
      home,
      renewal: { scope: "grok.com", leadSeconds: 120 },
      waitMs: 200,
    });
    assert.ok(Date.now() - started < 700, "the run went on without the renewal");
    const deadline = Date.now() + 5_000;
    while (!(await readFile(log, "utf8").catch(() => "")).includes("input closed") && Date.now() < deadline)
      await sleep(50);
    assert.deepEqual((await readFile(log, "utf8")).trim().split("\n"), [
      "lead 120 agent stdio",
      "renewed",
      "input closed",
    ]);
  });

  it("clears the run folders a run that never finished left behind, before its first run", async () => {
    const { engine, root } = await engineWith(() => replay([]), { platform: "win32" });
    const temporary = path.join(root, "scratch", "tmp");
    await mkdir(path.join(temporary, "prompt-crashed"), { recursive: true });
    await writeFile(path.join(temporary, "prompt-crashed", "auth.json"), "{}");
    await mkdir(path.join(temporary, ".curl"), { recursive: true });
    await engine.delegate({ cwd: await game(), prompt: "x" });
    assert.deepEqual(await readdir(temporary), [".curl"], "only what is not a run's folder stays");
  });

  it("copies no sign-in for a session when Grok's file is missing or is not one, and writes nothing", async () => {
    const hostile = ["", "not json", "null", "[]", '"text"', '{"grok.com": "access"}', '{"grok.com": null}'];
    for (const text of hostile) assert.equal(sessionSignIn(text), null, JSON.stringify(text));
    const home = path.join(await tmpDir("grok-no-sign-in-"), ".grok");
    await mkdir(home, { recursive: true });
    const seen: Array<{ copy: string | undefined; beside: string[] }> = [];
    const { engine } = await engineWith(
      async function* (invocation) {
        const prompt = flag(invocation.argv, "--prompt-file") ?? "";
        seen.push({ copy: invocation.env.GROK_AUTH_PATH, beside: await readdir(path.dirname(prompt)) });
        yield* replay([]);
      },
      { home, platform: "win32" },
    );
    await engine.delegate({ cwd: await game(), prompt: "x" });
    await writeFile(path.join(home, "auth.json"), "not json");
    await engine.delegate({ cwd: await game(), prompt: "x" });
    assert.deepEqual(seen, [
      { copy: undefined, beside: ["prompt.json"] },
      { copy: undefined, beside: ["prompt.json"] },
    ]);
  });

  it("puts a picked model, an effort it offers and the pictures into the turn; an effort it does not offer stays out", async () => {
    const { engine, seen, prompts, beside } = await engineWith(() => replay([]), {
      probe: "grok-probe-signed-out-1.0.70.jsonl",
    });
    await engine.models();
    await engine.refreshModels(true);
    const cwd = await game();
    await engine.delegate({
      cwd,
      prompt: "Match this",
      model: "grok-4.6",
      effort: "xhigh",
      resume: "01a16f21",
      images: [
        { label: "reference", mimeType: "image/png", data: PNG_DATA },
        { label: "not a picture", mimeType: "image/png", data: "aGk=" },
      ],
    });
    await engine.delegate({ cwd, prompt: "x", model: "grok-4.5", effort: "xhigh" });
    const [first, second] = seen.map((invocation) => invocation.argv);
    assert.equal(flag(first, "--model"), "grok-4.6");
    assert.equal(flag(first, "--reasoning-effort"), "xhigh");
    assert.equal(flag(first, "--resume"), "01a16f21");
    assert.equal(flag(second, "--reasoning-effort"), undefined, "Grok 4.5 has no xhigh");
    const words = promptWords(prompts[0]);
    assert.match(words, /^Match this/);
    assertPicturesNamed(words, beside[0]);
    assert.deepEqual(beside[1], {}, "a turn with no picture has none beside its prompt");
  });

  it("runs a read-only session from a scratch folder, the only one its sandbox lets it write, with no editing tools", async () => {
    const { engine, seen, root } = await engineWith(async function* (invocation) {
      await access(path.join(invocation.cwd, ".studio", "bridge", "tool.mjs"), constants.R_OK);
      yield* replay([]);
    });
    const result = await engine.delegate({
      cwd: await game(),
      prompt: "Judge the build",
      readOnly: true,
      interviewTools: [{ name: "ask_user", description: "ask", parameters: { type: "object", properties: {} } }],
    });
    assert.equal(result.ok, true);
    const [invocation] = seen;
    assert.ok(invocation?.cwd.startsWith(path.join(root, "scratch")), "never the game folder");
    const argv = invocation?.argv ?? [];
    assert.ok(
      argv.includes("--always-approve"),
      "a refused call would end its turn: the sandbox, not Grok's ask mode, keeps the game as it is",
    );
    assert.match(flag(argv, "--disallowed-tools") ?? "", /search_replace,write/);
    assert.deepEqual(invocation?.sandbox?.writableRoots, [invocation?.cwd], "it writes only its own folder");
  });

  it("plans in Plan: read-only, from a folder of its own", async () => {
    const { engine, seen, prompts } = await engineWith(() => replay([]));
    const cwd = await game();
    await engine.delegate({
      cwd,
      prompt: "Add a boss",
      permissions: { mode: "plan", ask: async () => ({ decision: "deny" }) } as never,
    });
    assert.notEqual(seen[0]?.cwd, cwd);
    assert.deepEqual(seen[0]?.sandbox?.writableRoots, [seen[0]?.cwd], "the game folder stays read-only");
    assert.match((prompts[0] as Array<{ text: string }>)[0]?.text ?? "", /PLAN MODE/);
  });

  it("runs a chat the person set to Bypass as them, outside the studio's sandbox, as Codex's Bypass", async () => {
    const toolPath = path.join(os.tmpdir(), "studio-tools", "bin");
    const { engine, seen } = await engineWith(() => replay([]), { toolPath: async () => toolPath });
    const cwd = await game();
    const chat = (mode: string) => ({ mode, ask: async () => ({ decision: "deny" }) }) as never;
    await engine.delegate({ cwd, prompt: "Add a boss", permissions: chat("bypassPermissions") });
    const [invocation] = seen;
    assert.equal(invocation?.sandbox, null, "no sandbox: the person confirmed Bypass for this chat");
    assert.equal(invocation?.cwd, await realpath(cwd), "in the game folder");
    assert.equal(
      invocation?.env.PATH,
      toolPath,
      "the studio's toolchain, as a sandboxed session gets from its sandbox",
    );
    assert.ok(invocation?.argv.includes("--always-approve"), "it never asks, as in every build");
    assert.equal(flag(invocation?.argv, "--sandbox"), "off", "nor does Grok's own sandbox hold it");

    await engine.delegate({ cwd, prompt: "Look", readOnly: true, permissions: chat("bypassPermissions") });
    await engine.delegate({ cwd, prompt: "Build", permissions: chat("auto") });
    await engine.delegate({ cwd, prompt: "Build" });
    // Compact now, as the harness asks for it: unattended, read-only, with no chat's mode.
    await engine.delegate({ cwd, prompt: "", compact: true, readOnly: true, resume: "s" });
    assert.deepEqual(
      seen.slice(1).map((later) => later.sandbox === null),
      [false, false, false, false],
      "a read-only session of a Bypass chat, an Auto chat, unattended work and a compaction stay in the sandbox",
    );
    assert.equal(seen[2]?.env.PATH, undefined, "a sandboxed session's PATH is its sandbox's");
  });

  it("on Windows a Bypass chat runs as the person on Grok's own sign-in: no copy, and Grok renews it itself", async () => {
    const home = path.join(await tmpDir("grok-bypass-"), ".grok");
    await mkdir(home, { recursive: true });
    const now = Date.now();
    const signIn = JSON.stringify({
      "grok.com": {
        key: "access-1",
        refresh_token: "refresh-1",
        create_time: new Date(now - 24 * 60 * 60_000).toISOString(),
        expires_at: new Date(now + 10 * 60_000).toISOString(),
      },
    });
    await writeFile(path.join(home, "auth.json"), signIn);
    const renewals: unknown[] = [];
    const { engine, seen } = await engineWith(() => replay([]), {
      home,
      platform: "win32",
      renewSignIn: async (renewal) => {
        renewals.push(renewal);
      },
    });
    const bypass = { mode: "bypassPermissions", ask: async () => ({ decision: "deny" }) } as never;
    await engine.delegate({ cwd: await game(), prompt: "x", permissions: bypass });
    assert.equal(seen[0]?.env.GROK_AUTH_PATH, undefined, "Grok reads its own file, which the person may open");
    assert.equal(renewals.length, 0, "nobody renews it first: Grok renews its own sign-in as it runs");
    assert.equal(await readFile(path.join(home, "auth.json"), "utf8"), signIn);

    await engine.delegate({ cwd: await game(), prompt: "x" });
    assert.ok(seen[1]?.env.GROK_AUTH_PATH, "a sandboxed session still reads a copy");
    assert.equal(renewals.length, 1, "renewed first, as its copy cannot renew itself");
  });

  it("throws a failure the run policy acts on by its status, and reports any other as the build's outcome", async () => {
    const cwd = await game();
    const ending = async (name: string, stderr = "") => {
      const { engine } = await engineWith(async function* (invocation) {
        if (stderr) invocation.onStderr(stderr);
        yield* await events(name);
      });
      return engine.delegate({ cwd, prompt: "x", model: "grok-4.7" });
    };
    await assert.rejects(
      ending("grok-standin-auth-failed-1.0.70.jsonl"),
      (err) => err instanceof EngineError && err.kind === "auth",
    );
    await assert.rejects(
      ending("grok-standin-rate-limit-1.0.70.jsonl", await fixture("grok-standin-rate-limit-1.0.70.stderr")),
      (err) => err instanceof EngineError && err.kind === "rate_limit",
      "a 429 the CLI's error log named",
    );
    const refused = await ending("grok-standin-model-refused-1.0.70.jsonl");
    assert.equal(refused.ok, false);
    assert.match(refused.errorText ?? "", /^xAI refused grok-4\.7 [\s\S]*Pick another model/);
  });

  it("says to update a CLI xAI refuses as outdated, and reads outdated until the CLI changes", async () => {
    let version = "grok 1.0.3 (1a29d5bc12d4) [stable]";
    const root = await tmpDir("grok-outdated-");
    const engine = new GrokEngine({
      scratchRoot: path.join(root, "scratch"),
      home: path.join(root, ".grok"),
      resolveCli: async () => ({ ready: true, path: "/Users/me/.grok/bin/grok", version, detail: "ok" }),
      probe: () => probed(SIGNED_IN),
      execFn: async function* () {
        yield* await events("grok-outdated-cli-1.0.3.jsonl");
      },
    });
    const outcome = await engine.delegate({ cwd: await game(), prompt: "x" });
    assert.equal(outcome.ok, false, "an outcome the chat shows, never a fallback to another engine");
    assert.match(outcome.errorText ?? "", /too old for xAI[\s\S]*Update it in Settings › Model Providers/);
    const status = await engine.status();
    assert.equal(status.code, "error");
    assert.match(status.remedy ?? "", /Update Grok Build/);
    assert.equal((await engine.account()).cli.state, "incompatible", "Settings offers the update");
    version = "grok 1.0.70 (f50904eaee6c)";
    assert.equal((await engine.status()).code, "ready", "an updated CLI is asked afresh");
  });

  it("ends with Grok's own words when it does not know the model, while signed in", async () => {
    const { engine } = await engineWith(async function* () {
      yield* await events("grok-live-unknown-model-1.0.70.jsonl");
    });
    const outcome = await engine.delegate({ cwd: await game(), prompt: "x", model: "grok-9-does-not-exist" });
    assert.equal(outcome.ok, false);
    assert.match(outcome.errorText ?? "", /^Couldn't set model 'grok-9-does-not-exist'/);
  });

  it("calls a failure with no status a sign-in failure only when the CLI says it is signed out", async () => {
    const cwd = await game();
    const signedOut = await engineWith(
      async function* () {
        yield* await events("grok-not-signed-in-1.0.70.jsonl");
      },
      { probe: "grok-probe-signed-out-1.0.70.jsonl" },
    );
    await assert.rejects(
      signedOut.engine.delegate({ cwd, prompt: "x" }),
      (err) => err instanceof EngineError && err.kind === "auth",
    );
    const signedIn = await engineWith(async function* () {
      yield { type: "error", message: "Internal error: the session store is locked" };
    });
    const outcome = await signedIn.engine.delegate({ cwd, prompt: "x" });
    assert.equal(outcome.ok, false);
    assert.equal(outcome.errorText, "Internal error: the session store is locked");
  });

  it("hands back what a stopped or timed-out session did, with the id Continue resumes", async () => {
    const hang: GrokExec = async function* (invocation) {
      yield { type: "text", data: "Working on it" };
      yield { type: "usage", usage: { input_tokens: 10, output_tokens: 2 } };
      yield {
        type: "tool_call",
        toolCallId: "call_1",
        toolName: "run_terminal_command",
        status: "pending",
        rawInput: { command: "npm test" },
      };
      if (invocation.signal.aborted) return;
      await new Promise((resolve) => invocation.signal.addEventListener("abort", resolve, { once: true }));
    };
    const cwd = await game();
    const stop = new AbortController();
    const { engine } = await engineWith(hang);
    const stopped = engine.delegate({ cwd, prompt: "x", signal: stop.signal, resume: "01a16f21" });
    setTimeout(() => stop.abort(), 20);
    const byYou = await stopped;
    assert.equal(byYou.stopReason, "stopped");
    assert.equal(byYou.sessionId, "01a16f21");
    assert.equal(byYou.summary, "Working on it");
    assert.equal(byYou.usage.input_tokens, 10, "the responses it had finished are counted");
    const late = await (await engineWith(hang)).engine.delegate({ cwd, prompt: "x", timeoutMs: 20 });
    assert.equal(late.stopReason, "deadline");
  });

  it("compacts a session with Grok's own /compact, and says when it could not", async () => {
    const { engine, seen } = await engineWith(async function* () {
      yield* await events("grok-live-compact-1.0.70.jsonl");
    });
    const cwd = await game();
    const result = await engine.delegate({
      cwd,
      prompt: "",
      compact: true,
      resume: "01a1735b-2754-7a82-92a8-305b7dae91b1",
    });
    assert.equal(result.compacted, true);
    assert.equal(result.sessionId, "01a1735b-2754-7a82-92a8-305b7dae91b1");
    assert.deepEqual(seen[0]?.argv.slice(0, 4), ["-p", "/compact", "--resume", "01a1735b-2754-7a82-92a8-305b7dae91b1"]);
    const failed = await (
      await engineWith(() =>
        replay([
          { type: "error", message: 'Internal error: {"kind":"compact_failed","message":"degenerate summary"}' },
        ]),
      )
    ).engine.delegate({ cwd, prompt: "", compact: true, resume: "s" });
    assert.equal(failed.ok, false);
    assert.equal(failed.errorText, "degenerate summary");
  });
});

describe("Grok Build one-shot answers", () => {
  it("answers a judge with no tool approved, the critic's rules appended and its pictures in the prompt", async () => {
    const { engine, seen, prompts, beside } = await engineWith(async function* () {
      yield* await events("grok-live-judge-1.0.70.jsonl");
    });
    const response = await engine.complete({
      systemPrompt: "You judge builds.",
      messages: [
        {
          role: "user",
          content: "A or B?",
          images: [
            { data: PNG_DATA, mimeType: "image/png" },
            { data: "aGk=", mimeType: "image/png" },
          ],
        },
      ],
    });
    assert.equal(response.message.content, "Four");
    assert.equal(response.engine, "grok");
    const argv = seen[0]?.argv ?? [];
    assert.ok(!argv.includes("--always-approve") && !argv.includes("--allow"), "nothing it could run is approved");
    assert.match(flag(argv, "--disallowed-tools") ?? "", /run_terminal_command/);
    assert.ok(argv.includes("--disable-web-search"));
    const words = promptWords(prompts[0]);
    assert.match(words, /You judge builds\.[\s\S]*A or B\?[\s\S]*Answer only from what is written/);
    assertPicturesNamed(words, beside[0]);
    await assert.rejects(
      engine.complete({
        messages: [{ role: "user", content: "x" }],
        tools: [{ name: "t", description: "", parameters: {} }] as never,
      }),
      /take no studio tools/,
    );
  });
});

describe("Grok Build's command line", () => {
  it("Stop ends the whole session, not only the process the sandbox started", { skip: POSIX_ONLY }, async () => {
    const root = await tmpDir("grok-stop-tree-");
    const sandbox = await ProcessSandbox.create({
      writableRoots: [root],
      scratchDir: path.join(root, "scratch"),
      secretPaths: [],
      enabled: false,
    });
    try {
      const stopped = await stopOutlived(root, (cli, signal) =>
        grokEvents(sandbox, process.execPath, {
          argv: [cli],
          cwd: root,
          env: {},
          signal,
          domains: [],
          onStderr: () => {},
        }),
      );
      assert.deepEqual(stopped, { outlived: false, running: [] });
    } finally {
      await sandbox.dispose();
    }
  });

  it("starts the CLI in the sandbox with its arguments as words, the prompt never on the command line", async () => {
    const root = await tmpDir("grok-spawn-");
    // A stand-in CLI: Node, printing its arguments as one event and an error line on stderr.
    const cli = path.join(root, "cli.cjs");
    await writeFile(
      cli,
      'process.stderr.write("ERROR responses API error status=503 x\\n"); process.stdout.write(JSON.stringify({ type: "args", argv: process.argv.slice(2) }) + "\\n");\n',
    );
    const sandbox = await ProcessSandbox.create({
      writableRoots: [root],
      scratchDir: path.join(root, "scratch"),
      secretPaths: [],
      enabled: false,
    });
    const argv = grokTurnArgv({
      access: "build",
      promptFile: path.join(root, "it's prompt.json"),
      cwd: root,
    });
    let stderr = "";
    const seen: Array<Record<string, unknown>> = [];
    try {
      const invocation = {
        argv: [cli, ...argv],
        cwd: root,
        env: {},
        signal: new AbortController().signal,
        domains: [],
        onStderr: (chunk: string) => {
          stderr += chunk;
        },
      };
      for await (const event of grokEvents(sandbox, process.execPath, invocation)) seen.push(event);
    } finally {
      await sandbox.dispose();
    }
    assert.deepEqual(seen[0]?.argv, argv, "a path with a quote in it arrives as one word");
    assert.equal(grokStderrStatus(stderr), 503);
  });

  it("starts a Bypass chat's CLI as the person, in their environment less every credential and other vendors'", async () => {
    const root = await tmpDir("grok-outside-");
    // A stand-in CLI: Node, printing where it runs, its arguments and the variables it was given.
    const cli = path.join(root, "cli.cjs");
    await writeFile(
      cli,
      'const e = process.env; process.stdout.write(JSON.stringify({ type: "args", argv: process.argv.slice(2), cwd: process.cwd(), env: { PATH: e.PATH, GROK_HOME: e.GROK_HOME, XAI_API_KEY: e.XAI_API_KEY, OPENAI_API_KEY: e.OPENAI_API_KEY, GITHUB_TOKEN: e.GITHUB_TOKEN } }) + "\\n");\n',
    );
    const argv = grokTurnArgv({
      access: "build",
      promptFile: path.join(root, "it's prompt.json"),
      cwd: root,
    });
    const parent = {
      PATH: process.env.PATH,
      XAI_API_KEY: "xai-key",
      OPENAI_API_KEY: "openai-key",
      GITHUB_TOKEN: "github-token",
      GROK_HOME: "/elsewhere",
    };
    const toolPath = path.join(root, "tools");
    const invocation = {
      argv: [cli, ...argv],
      cwd: root,
      env: { GROK_HOME: path.join(root, ".grok"), PATH: toolPath },
      signal: new AbortController().signal,
      domains: [],
      onStderr: () => {},
    };
    const seen: Array<Record<string, unknown>> = [];
    for await (const event of grokOutside(process.execPath, invocation, parent)) seen.push(event);
    assert.deepEqual(seen[0]?.argv, argv, "a path with a quote in it arrives as one word");
    assert.equal(seen[0]?.cwd, await realpath(root));
    assert.deepEqual(seen[0]?.env, { PATH: toolPath, GROK_HOME: path.join(root, ".grok") }, "the studio's toolchain");

    const own = { ...invocation, env: { GROK_HOME: path.join(root, ".grok") } };
    const without: Array<Record<string, unknown>> = [];
    for await (const event of grokOutside(process.execPath, own, parent)) without.push(event);
    assert.equal((without[0]?.env as { PATH?: string })?.PATH, process.env.PATH, "else the person's own");
  });
});
