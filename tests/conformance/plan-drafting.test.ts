/**
 * Characterization of the plan a reviewed request asks the lead for: the tool-free completions
 * the core sends when a message arrives with "Review plan" on, and what it records around it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixtureEngines } from "../../src/main/dev/fixtures.ts";
import { pendingPlanReview } from "../../src/renderer/chat/transcript.ts";
import { APPROVED_PLAN_HEADING, type PlanReview, PlanReviewState } from "../../src/shared/composer.ts";
import { EngineFailureKind, StopReason } from "../../src/shared/engine-requests.ts";
import { type CompleteRequest, EngineError } from "../../src/substrate/engines/types.ts";
import { coreLite } from "../helpers/core-lite.ts";

const SYSTEM_PROMPT =
  "Write a concise implementation plan for the requested game or change in the existing conversation. Preserve the previous plan, decisions and completed work; revise only what the latest request changes. This is a planning-only step before explicit user approval. Do not execute work or call tools. Write a concise plan the person can approve or change. Do not claim to have inspected files. Return only the plan.";

async function fixtureCore() {
  const { core } = await coreLite({ engines: fixtureEngines() });
  const thread = await core.createGameThread();
  const [engine] = core.engines.all();
  assert.ok(engine);
  return { core, thread, engine };
}

async function planningCore(replies: Array<string | Error> = ["First plan", "Second plan"], cuts = 0) {
  const { core, thread, engine } = await fixtureCore();
  const requests: CompleteRequest[] = [];
  engine.complete = async (request) => {
    requests.push(request);
    const content = replies[requests.length - 1] ?? "Later plan";
    if (content instanceof Error) throw content;
    return {
      message: { role: "assistant", content },
      usage: { input_tokens: 10, output_tokens: 5 },
      stopReason: requests.length <= cuts ? StopReason.Length : "end",
      model: "fixture",
      engine: engine.id,
    };
  };
  return { core, thread, engine, requests };
}

/** The request's one user message, split into its blank-line separated sections. */
function contextSections(request: CompleteRequest | undefined): string[] {
  assert.ok(request);
  assert.equal(request.messages.length, 1);
  return String(request.messages[0]?.content).split("\n\n");
}

test("a reviewed request asks the lead for a tool-free plan with the conversation and the request", async () => {
  const { core, thread, engine, requests } = await planningCore();
  const said = Array.from({ length: 22 }, (_, i) => ({
    role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
    content: `line ${i}`,
  }));
  await core.append([{ type: "messages", messages: said }], thread);

  await core.sendUserMessage("Make a garden", { thread, engine: engine.id, reviewPlan: true });

  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.equal(request?.systemPrompt, SYSTEM_PROMPT);
  assert.equal(request?.maxTokens, undefined);
  assert.equal(request?.fitReplyToContext, true);
  assert.deepEqual(request?.tools, []);
  const sections = contextSections(request);
  assert.match(sections[0] ?? "", /planning is tool-free/);
  const recent = said
    .slice(-20)
    .map((m) => `${m.role}: ${m.content}`)
    .join("\n");
  assert.deepEqual(sections.slice(-3), [
    "Original request: line 0",
    `Recent conversation:\n${recent}`,
    "Latest request:\nMake a garden",
  ]);

  const events = await core.store.listEvents(thread);
  const applied = events.flatMap((e) =>
    e.data.type === "custom" && e.data.event_type === "planning_capabilities_applied" ? [e.data.payload] : [],
  );
  assert.equal(applied.length, 1);
  const payload = applied[0] as { revision: number; engine: string; project: string | null };
  assert.deepEqual(payload, { revision: payload.revision, engine: engine.id, project: null });
});

test("a plan cut inside a table continues from its exact text and approval sends the whole plan once", async (context) => {
  const parts = ["| 模块 | 用途 |\n|---|---|\n| 深", "空 | 探测 |", "\n\n验收：检查地图。"];
  const { core, thread, engine, requests } = await planningCore(parts, 2);
  const sent: string[] = [];
  context.mock.method(core.host, "dispatch", async (action: { text: string }) => sent.push(action.text));
  const frames = [{ label: "reference", mimeType: "image/png", data: "AAAA" }];
  const before = core.budget.today().user;
  await core.sendUserMessage("Make a map", { thread, engine: engine.id, reviewPlan: true, frames });
  assert.equal(requests.length, 3);
  assert.equal(core.budget.today().user - before, 45);
  for (const [index, request] of requests.entries()) {
    assert.equal(request.fitReplyToContext, true);
    assert.equal(request.maxTokens, undefined);
    assert.deepEqual(request.tools, []);
    assert.deepEqual(request.messages[0]?.images, frames);
    if (!index) continue;
    assert.deepEqual(request.messages[0], requests[0]?.messages[0]);
    assert.deepEqual(request.messages[1], { role: "assistant", content: parts.slice(0, index).join("") });
    assert.equal(request.messages[2]?.role, "user");
    assert.equal(request.messages.length, 3);
  }
  const review = (await core.store.getRecord(thread)).metadata?.planReview as PlanReview;
  assert.equal(review.plan, parts.join(""));
  assert.ok(!review.truncated);
  assert.equal(await core.answerPlan(thread, review.id, true), true);
  assert.deepEqual(sent, ["Make a map" + APPROVED_PLAN_HEADING + parts.join("") + "\n\nProceed with this plan."]);
});

test("a plan still cut after three continuations is asked for once more, shorter, from the request alone", async (context) => {
  const parts = ["one ", "two ", "three ", "four"];
  const { core, thread, engine, requests } = await planningCore([...parts, "Short plan"], 4);
  const sent: string[] = [];
  context.mock.method(core.host, "dispatch", async (action: { text: string }) => sent.push(action.text));
  await core.sendUserMessage("Make a garden", { thread, engine: engine.id, reviewPlan: true });
  assert.equal(requests.length, 5);
  const shorter = requests[4];
  assert.deepEqual(shorter?.messages, [requests[0]?.messages[0]]);
  assert.ok(shorter?.systemPrompt?.startsWith(SYSTEM_PROMPT));
  assert.notEqual(shorter?.systemPrompt, SYSTEM_PROMPT);
  assert.equal(shorter?.fitReplyToContext, true);
  assert.deepEqual(shorter?.tools, []);
  const review = (await core.store.getRecord(thread)).metadata?.planReview as PlanReview;
  assert.equal(review.state, PlanReviewState.Waiting);
  assert.equal(review.plan, "Short plan");
  assert.ok(!review.truncated);
  assert.equal(await core.answerPlan(thread, review.id, true), true);
  assert.deepEqual(sent, ["Make a garden" + APPROVED_PLAN_HEADING + "Short plan\n\nProceed with this plan."]);
});

test("a plan no attempt finished fails with none of its text, cannot start a build, and Try again starts over", async (context) => {
  const cut = ["Lay the hedges ", "then the pond ", "then the paths ", "then the gate", "Hedges, pond, pa"];
  const { core, thread, engine, requests } = await planningCore([...cut, "Complete replacement"], 5);
  const dispatch = context.mock.method(core.host, "dispatch", async () => {});
  const options = { thread, engine: engine.id, reviewPlan: true };
  await core.sendUserMessage("Make a garden", options);
  const review = (await core.store.getRecord(thread)).metadata?.planReview as PlanReview;
  assert.equal(requests.length, 5);
  const recorded = pendingPlanReview(await core.store.listEvents(thread));
  assert.deepEqual(recorded, {
    id: review.id,
    state: PlanReviewState.Failed,
    text: "Make a garden",
    failure: EngineFailureKind.Other,
    truncated: true,
  });
  assert.equal(review.plan, undefined);
  assert.equal(await core.answerPlan(thread, review.id, true), false);
  assert.equal(dispatch.mock.callCount(), 0);
  await core.sendUserMessage(review.text, options);
  assert.equal(requests.length, 6);
  assert.equal(requests[5]?.systemPrompt, SYSTEM_PROMPT);
  assert.equal(requests[5]?.messages.length, 1);
  for (const part of cut) assert.ok(!requests[5]?.messages[0]?.content.includes(part.trim()));
  const retried = (await core.store.getRecord(thread)).metadata?.planReview as PlanReview;
  assert.equal(retried.state, PlanReviewState.Waiting);
  assert.equal(retried.plan, "Complete replacement");
  assert.ok(!retried.truncated);
  assert.equal(await core.answerPlan(thread, retried.id, false), true);
});

test("a blank, repeated or failed continuation goes on to the shorter plan, never to a half plan", async () => {
  for (const reply of ["   ", "Partial", "\nPartial ", new Error("busy")]) {
    const { core, thread, engine, requests } = await planningCore(["Partial", reply, "Short plan"], 1);
    await core.sendUserMessage("Make a garden", { thread, engine: engine.id, reviewPlan: true });
    const review = (await core.store.getRecord(thread)).metadata?.planReview as PlanReview;
    assert.equal(requests.length, 3);
    assert.deepEqual(requests[2]?.messages, [requests[0]?.messages[0]]);
    assert.equal(review.state, PlanReviewState.Waiting);
    assert.equal(review.plan, "Short plan");
    assert.ok(!review.truncated);
  }
});

test("an engine failure on the shorter attempt is the plan's failure, with its own recovery", async () => {
  const limit = new EngineError(EngineFailureKind.RateLimit, "fixture", "Too many requests");
  const { core, thread, engine, requests } = await planningCore(["Partial", new Error("busy"), limit], 1);
  await core.sendUserMessage("Make a garden", { thread, engine: engine.id, reviewPlan: true });
  const review = (await core.store.getRecord(thread)).metadata?.planReview as PlanReview;
  assert.equal(requests.length, 3);
  assert.equal(review.state, PlanReviewState.Failed);
  assert.equal(review.failure, EngineFailureKind.RateLimit);
  assert.equal(review.error, "Too many requests");
  assert.equal(review.plan, undefined);
  assert.ok(!review.truncated);
});

test("cancelling while a cut plan is continued stops there: no later reply, no shorter plan", async () => {
  for (const cancelAt of [2, 4]) {
    const { core, thread, engine } = await fixtureCore();
    let signal: AbortSignal | undefined;
    let calls = 0;
    engine.complete = async (request) => {
      if (++calls === cancelAt) {
        signal = request.signal;
        const review = pendingPlanReview(await core.store.listEvents(thread));
        if (review) await core.answerPlan(thread, review.id, false);
      }
      return {
        message: { role: "assistant", content: `Part ${calls}` },
        usage: { input_tokens: 10, output_tokens: 5 },
        stopReason: StopReason.Length,
        model: "fixture",
        engine: engine.id,
      };
    };
    await core.sendUserMessage("Make a garden", { thread, engine: engine.id, reviewPlan: true });
    assert.equal(signal?.aborted, true);
    assert.equal(calls, cancelAt);
    assert.equal(pendingPlanReview(await core.store.listEvents(thread))?.state, PlanReviewState.Cancelled);
  }
});

test("a revision carries the previous proposed plan, and a long conversation is cut to its end", async () => {
  const { core, thread, engine, requests } = await planningCore();
  const long = "x".repeat(20_000);
  await core.append([{ type: "messages", messages: [{ role: "user", content: long }] }], thread);

  await core.sendUserMessage("Make a garden", { thread, engine: engine.id, reviewPlan: true });
  const pending = (await core.store.getRecord(thread)).metadata?.planReview as PlanReview;
  assert.equal(pending.plan, "First plan");
  await core.sendUserMessage("Make the flowers blue", { thread });

  assert.equal(requests.length, 2);
  const sections = contextSections(requests[1]);
  const recent = sections.find((s) => s.startsWith("Recent conversation:\n")) ?? "";
  assert.equal(recent.length, "Recent conversation:\n".length + 18_000);
  assert.ok(recent.endsWith("x"));
  assert.deepEqual(sections.slice(-3), [
    "Previous proposed plan:\nFirst plan",
    "Latest request:\nMake a garden",
    "Requested revision:\nMake the flowers blue",
  ]);
});

test("the fixture's cut-plan script ends as a plan no attempt finished", async () => {
  const { core, thread, engine } = await fixtureCore();
  await core.sendUserMessage("fixture:plan-cut make a garden", { thread, engine: engine.id, reviewPlan: true });
  const review = (await core.store.getRecord(thread)).metadata?.planReview as PlanReview;
  assert.equal(review.state, PlanReviewState.Failed);
  assert.equal(review.truncated, true);
  assert.equal(review.plan, undefined);
});

test("a provider without completions cannot plan, and the review says so", async () => {
  const { core, thread, engine } = await fixtureCore();
  engine.complete = undefined;
  await core.sendUserMessage("Make a garden", { thread, engine: engine.id, reviewPlan: true });
  const review = (await core.store.getRecord(thread)).metadata?.planReview as PlanReview;
  assert.equal(review.state, "failed");
  assert.equal(review.error, "This provider cannot prepare a reviewable plan. Choose another model.");
});
