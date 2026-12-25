/**
 * A chat turn Ollama's small context refused: under the error, one line offering "Raise context to
 * 32K" (or the larger size the refusal says the turn needs), which copies the model with a larger
 * context and switches the chat to it.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EntryAction, EntryKind, toEntries } from "../../src/renderer/chat-entries.ts";
import { raiseContextButton } from "../../src/renderer/words.ts";
import type { EventData, EventEnvelope } from "../../src/shared/event-log.ts";
import {
  madeByRaiseContext,
  raisedContextName,
  raisedContextOf,
  raiseSizeFor,
} from "../../src/shared/ollama-context.ts";

const event = (id: number, data: EventData, turn = "turn-1"): EventEnvelope => ({
  id: String(id).padStart(6, "0"),
  thread_id: "t1",
  turn_id: turn,
  session_id: null,
  created_at: new Date(id).toISOString(),
  data,
});
const started = (id: number, metadata: Record<string, unknown>, turn?: string) =>
  event(id, { type: "turn_started", metadata }, turn);
const ended = (id: number, harnessFailure: unknown, turn?: string) =>
  event(id, { type: "turn_ended", status: "error", metadata: { harnessFailure } }, turn);
const refused = (
  engine: string,
  model: string,
  code = "context_too_small",
  contextNeeded?: unknown,
): EventEnvelope[] => [
  started(1, { engine, model }),
  event(2, { type: "error", message: "Ollama runs this model with a 4,096-token context" }),
  ended(3, { code, ...(contextNeeded === undefined ? {} : { contextNeeded }) }),
];

type ActionEntry = Extract<ReturnType<typeof toEntries>[number], { kind: typeof EntryKind.Action }>;
const raiseLines = (events: EventEnvelope[]): ActionEntry[] =>
  toEntries(events).flatMap((entry) =>
    entry.kind === EntryKind.Action && entry.action === EntryAction.RaiseContext ? [entry] : [],
  );

describe("raising a local model's context from the chat", () => {
  it("offers Raise context to 32K under an Ollama turn its context refused", () => {
    const entries = toEntries(refused("ollama", "qwen3:8b"));
    const [line] = raiseLines(refused("ollama", "qwen3:8b"));
    assert.equal(entries.at(-2)?.kind, EntryKind.System, "the error's own line comes first");
    assert.deepEqual(line?.raiseContext, { model: "qwen3:8b", tokens: 32_768, copiedAt: null, refusedAt: 3 });
    assert.equal(
      line?.text,
      "Genex can copy qwen3:8b to run with a 32K context. The copy shares its files, so nothing is downloaded.",
    );
    assert.equal(raiseContextButton(32_768), "Raise context to 32K");
    assert.equal(entries.at(-1)?.id, line?.id, "the offer sits under the error that explains it");
  });

  // Field, 12-19: 28 turns in 30 days were refused on a 32K copy (an Unreal or Roblox project's
  // instructions and tools alone take more than 70% of 32K), and the chat offered nothing more, while
  // the refusal's advice, Ollama's own context setting, does not reach a copy's fixed context.
  it("offers the size the refusal says the turn needs, with a word on memory above 32K", () => {
    const [line] = raiseLines(refused("ollama", "qwen3:8b", "context_too_small", 65_536));
    assert.deepEqual(line?.raiseContext, { model: "qwen3:8b", tokens: 65_536, copiedAt: null, refusedAt: 3 });
    assert.equal(
      line?.text,
      "Genex can copy qwen3:8b to run with a 64K context. The copy shares its files, so nothing is downloaded, but a context this large takes more memory and can run slower.",
    );
    assert.equal(raiseContextButton(65_536), "Raise context to 64K");
    const [small] = raiseLines(refused("ollama", "qwen3:8b", "context_too_small", 16_384));
    assert.equal(small?.raiseContext?.tokens, 32_768, "no copy is smaller than 32K");
  });

  it("offers a copy that is still too small a larger copy, saying Ollama's setting does not reach it", () => {
    const [line] = raiseLines(refused("ollama", "qwen3:8b-32k", "context_too_small", 65_536));
    assert.deepEqual(line?.raiseContext, { model: "qwen3:8b-32k", tokens: 65_536, copiedAt: 32_768, refusedAt: 3 });
    assert.equal(
      line?.text,
      "qwen3:8b-32k keeps the 32K context it was copied with, so Ollama's own context setting does not change it. Genex can copy it to run with 64K instead. Nothing is downloaded, but a larger context takes more memory and can run slower.",
    );
    const [unsaid] = raiseLines(refused("ollama", "qwen3:8b-32k"));
    assert.equal(unsaid?.raiseContext?.tokens, 65_536, "a refusal that names no need asks for the next size up");
    const [needsLess] = raiseLines(refused("ollama", "qwen3:8b-64k", "context_too_small", 32_768));
    assert.equal(needsLess?.raiseContext?.tokens, 131_072, "a copy refused needs more than it has");
  });

  it("offers nothing for another failure, another engine, a need no copy holds or a turn it did not see start", () => {
    assert.deepEqual(raiseLines(refused("ollama", "qwen3:8b", "context_full")), []);
    assert.deepEqual(raiseLines(refused("openrouter", "qwen/qwen3-8b")), []);
    assert.deepEqual(raiseLines(refused("ollama", raisedContextName("qwen3:8b", 131_072))), [], "128K is the largest");
    assert.deepEqual(raiseLines(refused("ollama", "qwen3:8b", "context_too_small", 262_144)), [], "no copy holds it");
    assert.deepEqual(raiseLines(refused("ollama", "")), []);
    assert.deepEqual(raiseLines([ended(3, { code: "context_too_small" })]), [], "no model to copy");
    for (const failure of [undefined, null, "context_too_small", { code: 7 }, { code: "Context_Too_Small" }])
      assert.deepEqual(raiseLines([started(1, { engine: "ollama", model: "qwen3:8b" }), ended(2, failure)]), []);
  });

  it("reads a refusal's need only when it is a plausible context length", () => {
    for (const contextNeeded of [0, -65_536, 1.5, "65536", null, Number.NaN, 1e12])
      assert.equal(
        raiseLines(refused("ollama", "qwen3:8b", "context_too_small", contextNeeded))[0]?.raiseContext?.tokens,
        32_768,
        JSON.stringify(contextNeeded),
      );
  });

  it("names the copy after the original's tag and its size", () => {
    assert.equal(raisedContextName("qwen3:8b"), "qwen3:8b-32k");
    assert.equal(raisedContextName("qwen3:8b", 65_536), "qwen3:8b-64k");
    assert.equal(raisedContextName("qwen3:8b-32k", 131_072), "qwen3:8b-128k");
    assert.equal(raisedContextName("llama3:latest-64k", 131_072), "llama3:latest-128k");
    assert.equal(raisedContextOf("qwen3:8b-64k"), 65_536);
    assert.equal(raisedContextOf("qwen3:8b"), null);
    assert.equal(raiseSizeFor(40_000), 65_536);
    assert.equal(raiseSizeFor(131_073), null);
    assert.equal(raisedContextName("llama3"), "llama3:latest-32k");
    assert.equal(raisedContextName("hf.co/user/model:Q4_K_M"), "hf.co/user/model:Q4_K_M-32k");
    assert.equal(raisedContextName("localhost:5000/team/model"), "localhost:5000/team/model:latest-32k");
  });

  // An earlier release made 16K copies, which Genex's instructions and tools alone outgrow.
  it("offers a 16K copy an earlier release made the raise again, named after its original", () => {
    const lines = raiseLines(refused("ollama", "qwen3:8b-16k"));
    assert.equal(lines.length, 1, "16K was too small, so the offer stands");
    assert.equal(raisedContextName("qwen3:8b-16k"), "qwen3:8b-32k");
    assert.equal(raisedContextName("llama3:latest-16k"), "llama3:latest-32k");
    assert.equal(madeByRaiseContext("qwen3:8b-16k"), true);
    assert.equal(madeByRaiseContext("qwen3:8b-32k"), true);
    assert.equal(madeByRaiseContext("qwen3:8b-128k"), true);
    assert.equal(madeByRaiseContext("qwen3:8b"), false);
  });
});
