/**
 * How a chat's turn failed reaches its record: when the engine of the chat's own session fails,
 * whether it throws or answers with a result that did not end well, the turn's end keeps the typed
 * failure kind (and the provider's limit), as a Loop lead's does, so `chat_turn_ended` can say why
 * the reply never came.
 */
import assert from "node:assert/strict";
import { after, it } from "node:test";
import { type DelegateResult, EngineFailureKind, StopReason } from "../../src/shared/engine-requests.ts";
import { EngineError } from "../../src/substrate/engines/types.ts";
import { type Rig, startRig, waitForLog } from "../helpers/studio-rig.ts";

const RETRY_AFTER_MS = 90_000;
const rigs: Rig[] = [];
after(async () => {
  for (const rig of rigs) await rig.stop().catch(() => {});
});

type Logged = Awaited<ReturnType<Rig["core"]["listAllEvents"]>>[number];
const endsTurnOf = (event: Logged, thread: string) => event.thread_id === thread && event.data.type === "turn_ended";

/** A session that answered without ending well: its stop reason, and its own words. */
const ended = (stopReason: StopReason, errorText: string): DelegateResult => ({
  ok: false,
  summary: "",
  usage: { engine: "codex" },
  turns: 1,
  engine: "codex",
  stopReason,
  errorText,
  sessionId: "ended-session",
});

const CASES = [
  {
    answer: () =>
      Promise.reject(new EngineError(EngineFailureKind.RateLimit, "codex", "You've hit your limit", RETRY_AFTER_MS)),
    failure: EngineFailureKind.RateLimit,
    limit: { kind: EngineFailureKind.RateLimit, retryAfterMs: RETRY_AFTER_MS },
  },
  {
    answer: () => Promise.reject(new EngineError(EngineFailureKind.Unavailable, "codex", "529 overloaded_error")),
    failure: EngineFailureKind.Unavailable,
    limit: undefined,
  },
  {
    answer: () => Promise.reject(new Error("the CLI closed its pipe")),
    failure: EngineFailureKind.Other,
    limit: undefined,
  },
  // Field case (Windows, 0.2.15): a session that answered with an error read as a turn that went well.
  {
    answer: () => Promise.resolve(ended(StopReason.Error, "the turn failed")),
    failure: EngineFailureKind.Other,
    limit: undefined,
  },
  {
    answer: () => Promise.resolve(ended(StopReason.Deadline, "time budget exhausted")),
    failure: EngineFailureKind.Timeout,
    limit: undefined,
  },
] as const;

it("a chat's own session that fails, thrown or answered, ends its turn with the engine's failure kind and limit", async () => {
  const rig = await startRig();
  rigs.push(rig);
  for (const [index, { answer, failure, limit }] of CASES.entries()) {
    // A game of its own each: a game's chat is one thread.
    await rig.core.games.scaffold(`failed-turn-${index}`);
    const thread = await rig.core.createGameThread(`failed-turn-${index}`);
    rig.core.engines.register({
      id: "codex",
      label: "fixture",
      kind: "delegated",
      status: async () => ({ code: "ready", detail: "" }),
      models: async () => [],
      delegate: answer,
    });
    await rig.core.sendUserMessage(`Is the river ready? (${index})`, { thread, engine: "codex" });
    const log = await waitForLog(
      rig.core,
      (events) => events.some((e) => endsTurnOf(e, thread)),
      30_000,
      `turn ${index} to end`,
    );
    const ended = log.find((e) => endsTurnOf(e, thread));
    const metadata = (ended?.data as { metadata?: Record<string, unknown> } | undefined)?.metadata ?? {};
    assert.equal(metadata.failure, failure, `case ${index}: ${JSON.stringify(metadata)}`);
    assert.deepEqual(metadata.limit, limit, `case ${index}`);
  }
});
