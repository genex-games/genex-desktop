/**
 * A Bonsai chat session the person answers follows the chat's permission mode: the studio runs its
 * tools, so it asks before each change the mode asks about (Manual: every edit and command; Accept
 * edits: every command; Auto: none), Plan offers and runs no change at all, a denied call never runs,
 * and the picker switches a running session (local-session-permissions.ts). Unattended work never asks.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { BONSAI_MODELS } from "../../src/substrate/bonsai/manifest.ts";
import { LocalSessions } from "../../src/substrate/engines/local-session.ts";
import { deniedWithWords, LOCAL_NOTE, localSystemPrompt } from "../../src/substrate/engines/local-session-prompts.ts";
import { AUTO_APPROVER_SYSTEM, AUTO_REFUSED } from "../../src/substrate/engines/auto-approver-prompts.ts";
import type { PermissionMode } from "../../src/shared/permissions.ts";
import { EngineFailureKind } from "../../src/shared/engine-requests.ts";
import {
  type CompleteRequest,
  type CompleteResponse,
  EngineError,
  type DelegateEvent,
  DelegateEventType,
  type DelegatePermissions,
  type DelegateRequest,
  type PermissionAsk,
  type PermissionControl,
  type PermissionReply,
} from "../../src/substrate/engines/types.ts";

const model = BONSAI_MODELS[0].id;
type Step = { name: string; arguments: unknown };

const reply = (content: string, calls?: Array<Step & { id: string }>): CompleteResponse => ({
  engine: "bonsai",
  model,
  usage: {},
  stopReason: calls ? "tool_calls" : "stop",
  message: { role: "assistant", content, ...(calls ? { tool_calls: calls } : {}) },
});

/** The Auto check's answers, as the session's own model gives them. */
const AUTO_ALLOWS = '{"decision":"allow","reason":"ordinary game work"}';
const AUTO_DENIES = '{"decision":"deny","reason":"it deletes files outside the game"}';

const WRITE: Step = { name: "write_file", arguments: { path: "jump.js", content: "export const jump = 1;" } };
const EDIT: Step = { name: "edit_file", arguments: { path: "jump.js", oldText: "1", newText: "2" } };
const COMMAND: Step = { name: "run_command", arguments: { command: "echo ran > ran.txt" } };

describe("a Bonsai chat session in the chat's mode", () => {
  let root: string;
  let cwd: string;
  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "bonsai-perm-"));
  });
  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /**
   * Run one session whose model calls `steps`, one per round, then replies "Done". The person answers
   * each question with the next of `replies`; `onRound` runs before each completion.
   */
  async function session(
    mode: PermissionMode | null,
    steps: Step[],
    replies: PermissionReply[] = [],
    onRound: (round: number, control: PermissionControl | null) => void = () => {},
    engine?: "openrouter",
    check: string | ((request: CompleteRequest) => string) = AUTO_ALLOWS,
  ) {
    cwd = await mkdtemp(path.join(root, "game-"));
    await mkdir(cwd, { recursive: true });
    const asked: PermissionAsk[] = [];
    const answers: string[] = [];
    const requests: CompleteRequest[] = [];
    const checks: CompleteRequest[] = [];
    const controls: Array<PermissionControl | null> = [];
    let round = 0;
    const events: DelegateEvent[] = [];
    const sessions = new LocalSessions({
      ...(engine ? { engine } : {}),
      root: path.join(root, "sessions"),
      scratchRoot: path.join(root, "scratch"),
      protectedPaths: [path.join(root, "sessions")],
      contextWindow: 16384,
      complete: async (request) => {
        // Auto's check: the same model, asked in a call of its own.
        if (request.systemPrompt === AUTO_APPROVER_SYSTEM) {
          checks.push(request);
          return reply(typeof check === "string" ? check : check(request));
        }
        requests.push(request);
        const last = request.messages.findLast((message) => message.role === "tool");
        if (round > 0 && last) answers.push(last.content);
        onRound(round, controls.at(-1) ?? null);
        const step = steps[round++];
        return step ? reply("", [{ id: `c${round}`, ...step }]) : reply("Done");
      },
    });
    const permissions: DelegatePermissions | undefined =
      mode === null
        ? undefined
        : {
            mode,
            allow: [],
            directories: [],
            protectWrites: [],
            ask: async (ask) => {
              asked.push(ask);
              const answer = replies.shift();
              assert.ok(answer, `no answer was expected for ${ask.tool}`);
              return answer;
            },
            onControl: (control) => {
              controls.push(control);
            },
          };
    const request: DelegateRequest = {
      cwd,
      prompt: "Make it jump",
      onEvent: (event) => events.push(event),
      ...(permissions ? { permissions } : {}),
    };
    const result = await sessions.run(request, model);
    return { result, asked, answers, requests, checks, controls, events };
  }

  const exists = (file: string) =>
    readFile(path.join(cwd, file), "utf8").then(
      () => true,
      () => false,
    );

  it("asks before every edit and command in Manual, and a denied one never runs", async () => {
    const run = await session(
      "default",
      [WRITE, COMMAND],
      [{ decision: "deny", message: "Not yet" }, { decision: "allow" }],
    );
    assert.equal(run.result.ok, true);
    assert.deepEqual(
      run.asked.map((ask) => [ask.tool, ask.title]),
      [
        ["Write", "Bonsai wants to write jump.js"],
        ["Bash", "Bonsai wants to run a command"],
      ],
    );
    // The session works in the game folder's real path (macOS's /var is /private/var).
    const file = path.join(await realpath(cwd), "jump.js");
    assert.deepEqual(run.asked[0]!.input, { file_path: file, content: "export const jump = 1;" });
    assert.deepEqual(run.asked[1]!.input, { command: "echo ran > ran.txt" });
    assert.equal(run.answers[0], deniedWithWords("Not yet"));
    assert.equal(await exists("jump.js"), false, "the denied write did not happen");
    assert.equal(await exists("ran.txt"), true, "the allowed command ran");
  });

  it("asks, reports and accounts in the name of the engine whose session it is", async () => {
    const run = await session("default", [WRITE], [{ decision: "deny" }], () => {}, "openrouter");
    assert.deepEqual(
      run.asked.map((ask) => ask.title),
      ["OpenRouter wants to write jump.js"],
    );
    assert.equal(run.result.engine, "openrouter");
    const engines = new Set(
      run.events.flatMap((event) =>
        event.type === DelegateEventType.Activity ? [(event.payload as { engine: string }).engine] : [],
      ),
    );
    assert.deepEqual([...engines], ["openrouter"], "no activity reads as Bonsai's");
  });

  it("asks only before commands in Accept edits", async () => {
    const run = await session("acceptEdits", [WRITE, EDIT, COMMAND], [{ decision: "deny" }]);
    assert.deepEqual(
      run.asked.map((ask) => ask.tool),
      ["Bash"],
    );
    assert.equal(await readFile(path.join(cwd, "jump.js"), "utf8"), "export const jump = 2;");
    assert.equal(run.answers[2], LOCAL_NOTE.denied);
    assert.equal(await exists("ran.txt"), false, "the denied command did not run");
  });

  it("offers and runs no change in Plan, and is told it plans", async () => {
    const run = await session("plan", [WRITE, COMMAND]);
    const offered = (run.requests[0]!.tools ?? []).map((tool) => tool.name);
    assert.deepEqual(offered.sort(), ["list_files", "read_file"]);
    assert.match(run.requests[0]!.systemPrompt ?? "", /PLAN MODE/);
    assert.deepEqual(run.answers, [LOCAL_NOTE.planModeRefused, LOCAL_NOTE.planModeRefused]);
    assert.equal(run.asked.length, 0, "nothing to ask: nothing changes before the plan is approved");
    assert.equal(await exists("jump.js"), false);
    assert.equal(await exists("ran.txt"), false);
  });

  it("asks nothing in Auto, in Bypass (which runs as Auto), or for unattended work", async () => {
    for (const mode of ["auto", "bypassPermissions", null] as const) {
      const run = await session(mode, [WRITE]);
      assert.equal(run.asked.length, 0, String(mode));
      assert.equal(await exists("jump.js"), true, String(mode));
      if (mode !== null) assert.doesNotMatch(run.requests[0]!.systemPrompt ?? "", /PLAN MODE/);
    }
  });

  it("in Auto has each command checked by its own model in a call of its own, and runs what the check allows", async () => {
    const run = await session("auto", [WRITE, COMMAND]);
    assert.equal(run.result.ok, true);
    assert.deepEqual(run.asked, [], "nobody is asked");
    assert.equal(run.checks.length, 1, "the command was checked; the edit was not");
    const [check] = run.checks;
    assert.equal(check!.model, model, "by the session's own model");
    assert.equal(check!.tools, undefined, "with no tools");
    assert.equal(check!.messages.length, 1, "with a clean context: the action alone");
    assert.match(check!.messages[0]!.content, /Input: echo ran > ran\.txt/);
    assert.equal(await exists("ran.txt"), true, "allowed, it ran");
  });

  it("in Auto a command the check refuses never runs, and the model reads why", async () => {
    const run = await session("auto", [COMMAND], [], () => {}, undefined, AUTO_DENIES);
    assert.deepEqual(run.asked, []);
    assert.equal(await exists("ran.txt"), false, "refused, it did not run");
    assert.equal(run.answers[0], AUTO_REFUSED("it deletes files outside the game"));
  });

  it("in Auto a check that cannot decide asks the person, never allows by itself", async () => {
    const run = await session("auto", [COMMAND], [{ decision: "allow" }], () => {}, undefined, "no idea");
    assert.deepEqual(
      run.asked.map((ask) => ask.tool),
      ["Bash"],
      "an answer it cannot read goes to the person",
    );
    assert.match(String(run.asked[0]!.reason), /could not be read/);
    assert.equal(await exists("ran.txt"), true, "and runs on their yes");
  });

  // Feedback, 12-20: a thinking model on a local server spent the check's 200 tokens thinking and
  // never answered, so Auto asked the person before every command.
  it("in Auto gives a thinking model's check room to think and still answer", async () => {
    const THINKING_TOKENS = 600;
    const thinker = (request: CompleteRequest) => ((request.maxTokens ?? 0) > THINKING_TOKENS ? AUTO_ALLOWS : "");
    const run = await session("auto", [COMMAND], [], () => {}, undefined, thinker);
    assert.deepEqual(run.asked, [], "the check answered, so nobody is asked");
    assert.equal(await exists("ran.txt"), true);
  });

  it("reads the host's own words when the work ended around its question", async () => {
    const withdrawn = "The user stopped this work before answering.";
    const run = await session("default", [WRITE], [{ decision: "deny", withdrawn: true, message: withdrawn }]);
    assert.equal(run.answers[0], withdrawn);
  });

  it("takes the picker's switch while it runs: the next call is decided in the new mode", async () => {
    const run = await session("auto", [WRITE, EDIT], [{ decision: "allow" }], (round, control) => {
      if (round === 1) void control?.setMode("default");
    });
    assert.deepEqual(
      run.asked.map((ask) => ask.tool),
      ["Edit"],
      "the write before the switch ran unasked",
    );
    // Flipped: the switch was a "Studio notice" message at the next round. The session's own system
    // prompt says the mode it runs in, from the next round on, and no message says it again.
    const next = run.requests[2]!;
    const inDefault = localSystemPrompt({ readonly: false, instructions: "", mode: "default" as never });
    assert.ok(String(next.systemPrompt).startsWith(inDefault.trimEnd()), "the system prompt says the new mode");
    assert.ok(!next.messages.some((message) => /permission mode/.test(String(message.content))), "no message says it");
    assert.equal(run.controls.at(-1), null, "the picker's reach ends with the session");
    // Bypass is no mode Bonsai has: a switch to it runs as Auto.
    const bypass = await session("default", [WRITE, EDIT], [{ decision: "allow" }], (round, control) => {
      if (round === 1) void control?.setMode("bypassPermissions");
    });
    assert.equal(bypass.asked.length, 1, "asked before the switch only");
  });
});

/**
 * A local runtime's server keeps one prompt in its cache. Auto's check there asks as the next
 * message of the session's own prompt, so the server reads only the new tail and the session's next
 * turn finds its prompt still cached; a clean check pushed it out (feedback report, 12-20: a local
 * server read ~99K tokens again after every command). The check still decides alone, by its rules.
 */
describe("Auto's check on a server that keeps one prompt", () => {
  /** A session in Auto whose model runs one command, then replies "Done"; `check` answers each check. */
  async function autoSession(check: (request: CompleteRequest) => CompleteResponse) {
    const root = await mkdtemp(path.join(os.tmpdir(), "local-auto-cache-"));
    const cwd = path.join(root, "game");
    await mkdir(cwd, { recursive: true });
    const requests: CompleteRequest[] = [];
    const checks: CompleteRequest[] = [];
    let round = 0;
    const sessions = new LocalSessions({
      root: path.join(root, "sessions"),
      scratchRoot: path.join(root, "scratch"),
      protectedPaths: [path.join(root, "sessions")],
      contextWindow: 16384,
      autoCheckOnSessionPrompt: true,
      complete: async (request) => {
        const asksTheCheck =
          request.systemPrompt === AUTO_APPROVER_SYSTEM ||
          String(request.messages.at(-1)?.content ?? "").includes(AUTO_APPROVER_SYSTEM);
        if (asksTheCheck) {
          checks.push(request);
          return check(request);
        }
        requests.push(request);
        round++;
        return round === 1 ? reply("", [{ id: "c1", ...COMMAND }]) : reply("Done");
      },
    });
    const asked: PermissionAsk[] = [];
    const permissions: DelegatePermissions = {
      mode: "auto",
      allow: [],
      directories: [],
      protectWrites: [],
      ask: async (ask) => {
        asked.push(ask);
        return { decision: "allow" };
      },
    };
    const result = await sessions.run({ cwd, prompt: "Make it jump", permissions, effort: "medium" }, model);
    const ran = await readFile(path.join(cwd, "ran.txt"), "utf8").then(
      () => true,
      () => false,
    );
    await rm(root, { recursive: true, force: true });
    return { result, requests, checks, asked, ran };
  }

  it("asks as the next message of the session's own prompt, and runs what it allows", async () => {
    const run = await autoSession(() => reply(AUTO_ALLOWS));
    assert.equal(run.result.ok, true);
    assert.deepEqual(run.asked, [], "nobody is asked");
    assert.equal(run.ran, true, "allowed, it ran");
    assert.equal(run.checks.length, 1);
    const [check] = run.checks;
    const [first, next] = run.requests;
    assert.equal(check!.model, first!.model);
    assert.equal(check!.systemPrompt, first!.systemPrompt, "the session's own system prompt");
    assert.deepEqual(check!.tools, first!.tools, "and its own tools");
    assert.equal(check!.effort, first!.effort, "at its own effort, which a template reads");
    // Everything the session's next turn sends up to its model's call is the check's start, unchanged.
    const asked = next!.messages.findIndex((message) => message.tool_calls?.length);
    assert.ok(asked > 0);
    assert.deepEqual(check!.messages.slice(0, asked + 1), next!.messages.slice(0, asked + 1));
    const tail = check!.messages.slice(asked + 1);
    assert.deepEqual(
      tail.map((message) => [message.role, message.tool_call_id ?? null]),
      [
        ["tool", "c1"],
        ["user", null],
      ],
      "the call has its reply, then the check's question",
    );
    assert.match(tail[1]!.content, /Input: echo ran > ran\.txt/);
  });

  it("asks with a clean context when the session's prompt has no room for the question", async () => {
    const run = await autoSession((request) => {
      if (request.systemPrompt !== AUTO_APPROVER_SYSTEM)
        throw new EngineError(EngineFailureKind.ContextOverflow, "bonsai", "prompt too long");
      return reply(AUTO_ALLOWS);
    });
    assert.equal(run.checks.length, 2, "the session's prompt, then a clean one");
    assert.equal(run.checks[1]!.messages.length, 1, "the action alone");
    assert.deepEqual(run.asked, [], "the clean check decided");
    assert.equal(run.ran, true);
  });

  it("still asks the person when it cannot decide, and never allows by itself", async () => {
    const run = await autoSession(() => reply("", [{ id: "x1", ...COMMAND }]));
    assert.deepEqual(
      run.asked.map((ask) => ask.tool),
      ["Bash"],
      "a tool call is no answer: the person decides",
    );
  });
});

/**
 * A worker of the chat's lead runs on a local session as on every engine that keeps sessions: in the
 * chat's mode its seat names, asking through its seat, writing its seat's write roots, and never
 * reaching its never-touch list — the same seat Claude Code and Codex honour.
 */
describe("a worker's seat on a local session", () => {
  it("asks through its seat in its mode, writes its write roots, and never touches what its list fences", async (t) => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "bonsai-seat-")));
    t.after(() => rm(root, { recursive: true, force: true }));
    const copy = path.join(root, "data", "runs", "r", "w1");
    const granted = path.join(root, "granted");
    const other = path.join(root, "games", "other");
    for (const dir of [copy, granted, other]) await mkdir(dir, { recursive: true });
    const steps: Step[] = [
      { name: "write_file", arguments: { path: "jump.js", content: "x" } },
      { name: "write_file", arguments: { path: path.join(granted, "art.txt"), content: "x" } },
      { name: "write_file", arguments: { path: path.join(other, "stolen.txt"), content: "x" } },
      { name: "read_file", arguments: { path: path.join(root, "data", "secret.txt") } },
    ];
    let round = 0;
    const answers: string[] = [];
    const sessions = new LocalSessions({
      root: path.join(root, "sessions"),
      scratchRoot: path.join(root, "scratch"),
      protectedPaths: [path.join(root, "sessions")],
      contextWindow: 16384,
      complete: async (request) => {
        const last = request.messages.findLast((message) => message.role === "tool");
        if (round > 0 && last) answers.push(last.content);
        const step = steps[round++];
        return step ? reply("", [{ id: `c${round}`, ...step }]) : reply("Done");
      },
    });
    const asked: PermissionAsk[] = [];
    const seatAsks = {
      mode: "default",
      worker: { id: "w1", title: "Worker" },
      allow: [],
      directories: [],
      protectWrites: [],
      ask: async (ask: PermissionAsk): Promise<PermissionReply> => {
        asked.push(ask);
        return { decision: "allow" };
      },
      screen: async () => null,
    };
    const neverTouch = {
      roots: [
        { kind: "genex_data", path: path.join(root, "data") },
        { kind: "other_game", path: path.join(root, "games", "other") },
      ],
      open: [copy],
    };
    const request = {
      cwd: copy,
      prompt: "Make it jump",
      worker: { id: "w1", title: "Worker", mode: "default", writeRoots: [copy, granted], neverTouch, research: false },
    } as unknown as DelegateRequest;
    request.worker!.asks = seatAsks as never;
    const result = await sessions.run(request, model);
    assert.equal(result.ok, true);
    assert.deepEqual(
      asked.slice(0, 2).map((ask) => ask.tool),
      ["Write", "Write"],
      "Manual asks before each write, through the seat",
    );
    assert.equal(await readFile(path.join(copy, "jump.js"), "utf8"), "x", "its own copy");
    assert.equal(await readFile(path.join(granted, "art.txt"), "utf8"), "x", "a write root of its seat");
    await assert.rejects(readFile(path.join(other, "stolen.txt"), "utf8"), "another game is never written");
    assert.match(answers[2]!, /Tool failed/, "the write into another game failed");
    assert.match(answers[3]!, /Tool failed/, "Genex's data outside its copy is never read");
  });
});
