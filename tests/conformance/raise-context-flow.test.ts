import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ChatEvent } from "../../src/renderer/analytics/events/chat.ts";
import { ContextRaiseOutcome } from "../../src/renderer/analytics/chat-vocabulary.ts";
import { countRaiseOffer, raiseContext } from "../../src/renderer/chat/raise-context.ts";

describe("Raise context", () => {
  it("lists the models again before the chat switches to the copy, and counts how it went", async () => {
    const steps: string[] = [];
    const tracked: { event: string; properties: Record<string, unknown> }[] = [];
    let now = 1_000;
    const deps = {
      raise: async (model: string, tokens: number) => {
        steps.push(`raise ${model} to ${tokens}`);
        now += 4_000;
        return `${model}-${tokens / 1024}k`;
      },
      refreshEngines: async () => {
        steps.push("refresh");
      },
      track: (event: string, properties: Record<string, unknown>) => tracked.push({ event, properties }),
      now: () => now,
    };
    const key = await raiseContext("qwen3:8b", 65_536, deps);
    assert.equal(key, "ollama::qwen3:8b-64k");
    // The copy is in the engines' list before the chat picks it, so the pick never reads as dropped.
    assert.deepEqual(steps, ["raise qwen3:8b to 65536", "refresh"]);
    assert.deepEqual(tracked, [
      {
        event: ChatEvent.ContextRaiseFinished,
        properties: { outcome: ContextRaiseOutcome.Raised, duration_ms: 4_000, tokens: 65_536 },
      },
    ]);
  });

  it("counts a copy Ollama refused, says nothing of its words, and lets the caller show the failure", async () => {
    const tracked: { event: string; properties: Record<string, unknown> }[] = [];
    const deps = {
      raise: async () => {
        throw new Error("model 'C:\\Users\\alice\\secret' not found");
      },
      refreshEngines: async () => {
        throw new Error("never asked");
      },
      track: (event: string, properties: Record<string, unknown>) => tracked.push({ event, properties }),
      now: () => 0,
    };
    await assert.rejects(raiseContext("qwen3:8b", 32_768, deps), /not found/);
    assert.deepEqual(tracked, [
      {
        event: ChatEvent.ContextRaiseFinished,
        properties: { outcome: ContextRaiseOutcome.Failed, duration_ms: 0, tokens: 32_768 },
      },
    ]);
  });

  it("still switches when the list could not be read again", async () => {
    const key = await raiseContext("llama3.1", 32_768, {
      raise: async () => "llama3.1:latest-32k",
      refreshEngines: async () => {
        throw new Error("offline");
      },
      track: () => {},
      now: () => 0,
    });
    assert.equal(key, "ollama::llama3.1:latest-32k");
  });
});

describe("Raise context offered", () => {
  const MINUTE = 60_000;
  const counter = (now: number) => {
    const tracked: { event: string; properties: Record<string, unknown> }[] = [];
    const deps = {
      track: (event: string, properties: Record<string, unknown>) => tracked.push({ event, properties }),
      now: () => now,
      counted: new Set<string>(),
    };
    return { tracked, deps };
  };

  // Field, 12-24: a person whose turns Ollama refused three times never pressed Raise context, and
  // nothing said whether the line had come up at all.
  it("counts a fresh offer once, however often its line renders, with its size and whether it is a copy's", () => {
    const { tracked, deps } = counter(10 * MINUTE);
    const offer = { model: "qwen3:8b", tokens: 32_768, copiedAt: null, refusedAt: 10 * MINUTE - 2_000 } as const;
    countRaiseOffer("e1", offer, deps);
    countRaiseOffer("e1", offer, deps);
    countRaiseOffer("e2", { ...offer, model: "qwen3:8b-32k", tokens: 65_536, copiedAt: 32_768 }, deps);
    assert.deepEqual(tracked, [
      { event: ChatEvent.ContextRaiseOffered, properties: { tokens: 32_768, again: false } },
      { event: ChatEvent.ContextRaiseOffered, properties: { tokens: 65_536, again: true } },
    ]);
  });

  it("does not count a line reread from history, or one whose refusal has no readable time", () => {
    const { tracked, deps } = counter(60 * MINUTE);
    const offer = { model: "qwen3:8b", tokens: 32_768, copiedAt: null } as const;
    countRaiseOffer("old", { ...offer, refusedAt: 60 * MINUTE - 11 * MINUTE }, deps);
    countRaiseOffer("undated", { ...offer, refusedAt: Number.NaN }, deps);
    assert.deepEqual(tracked, []);
    assert.equal(deps.counted.size, 0, "a skipped line can still count if it comes up fresh");
  });
});
