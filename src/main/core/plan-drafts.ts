/**
 * The plan a reviewed request waits on: the lead writes it without tools, and the
 * thread's metadata keeps it (with a `plan_review` record in the log) until the user answers.
 * `PlanReviewController` (`../plan-review.ts`) owns the approval gate; this module is its host.
 */
import { type ComposerSendOptions, type PlanReview, PlanReviewState } from "../../shared/composer.ts";
import { conversationThrough, latestRun, runSnapshot } from "../../shared/chat-run.ts";
import { CustomEvent, customEventData, ENGINE_TELEMETRY } from "../../shared/custom-events.ts";
import { StopReason } from "../../shared/engine-requests.ts";
import { EventKind, type Message } from "../../shared/event-log.ts";
import { WorkClass } from "../../shared/harness-api.ts";
import { t } from "../../shared/i18n.ts";
import { UiEvent } from "../../shared/ui-events.ts";
import type { CompleteResponse, Engine } from "../../substrate/engines/types.ts";
import type { EventEnvelope } from "../../substrate/types.ts";
import { type PlanDraft, PlanReviewController } from "../plan-review.ts";
import type { StudioCore } from "../studio-core.ts";
import type { CoreInternals } from "./internals.ts";
import {
  PLAN_CONTINUATION_PROMPT,
  PLAN_SHORTER_SYSTEM_PROMPT,
  PLAN_SYSTEM_PROMPT,
  planContext,
} from "./plan-drafts-prompts.ts";

/** Additional calls allowed when the engine cuts a plan short. */
const MAX_PLAN_CONTINUATIONS = 3;
/** How many of the conversation's last messages the plan is written from. */
const PLAN_RECENT_MESSAGES = 20;
/** The most of that conversation, in characters, counted from its end. */
const PLAN_CONVERSATION_CHARS = 18_000;
/** The most of the run's state, and of its saved plan, in characters of JSON each. */
const PLAN_STATE_CHARS = 12_000;

/** What the user reads when a plan cannot be written. */
const MESSAGE = {
  cannotPlan: () => t("This provider cannot prepare a reviewable plan. Choose another model."),
} as const;

type PlanCore = Pick<StudioCore, "store" | "engines" | "budget" | "mainThread" | "append" | "emit" | "sendUserMessage">;
type PlanFacts = Pick<CoreInternals, "capabilityFacts" | "rewind">;
type PlanningEngine = Engine & Required<Pick<Engine, "complete">>;

/** What the controller asks for: the request text, its options, and the plan it revises. */
interface PlanAsk {
  text: string;
  options: ComposerSendOptions;
  signal: AbortSignal;
  prior?: PlanReview | null;
}

/** The plan-review gate, keeping its reviews in thread metadata and asking the lead for plans. */
export function createPlanReviews(core: PlanCore, x: PlanFacts): PlanReviewController {
  return new PlanReviewController({
    load: (thread) => loadReview(core, thread),
    save: (thread, review) => saveReview(core, thread, review),
    generate: (text, options, signal, prior) => draftPlan(core, x, { text, options, signal, prior }),
    dispatch: (text, options) => core.sendUserMessage(text, options),
  });
}

async function loadReview(core: PlanCore, thread: string): Promise<PlanReview | null> {
  const record = await core.store.getRecord(thread);
  return (record.metadata as { planReview?: PlanReview } | undefined)?.planReview ?? null;
}

async function saveReview(core: PlanCore, thread: string, review: PlanReview): Promise<void> {
  await core.store.updateThread(thread, { metadata: { planReview: review } });
  const { options: _options, ...payload } = review;
  await core.append([customEventData(CustomEvent.PlanReview, payload)], thread);
  core.emit(UiEvent.ThreadUpdated, { threadId: thread });
}

/** One tool-free completion of the plan's request, billed as user work. */
type PlanCompletion = (messages: Message[], systemPrompt?: string) => Promise<CompleteResponse>;

/**
 * The plan, continued while the engine cuts it short; when it still has no end, asked for once
 * more, shorter. A plan that never reached its end keeps none of its text. Each completion is
 * billed separately, with the original context and one copy of the draft.
 */
async function draftPlan(core: PlanCore, x: PlanFacts, ask: PlanAsk): Promise<PlanDraft> {
  const engine = await planningEngine(core, ask.options.engine);
  const context = await planRequest(core, x, engine.id, ask);
  const { model, effort, preferences, frames } = ask.options;
  const original: Message = { role: "user", content: context, ...(frames?.length ? { images: frames } : {}) };
  const complete: PlanCompletion = (messages, systemPrompt = PLAN_SYSTEM_PROMPT) =>
    core.budget.run(
      WorkClass.User,
      () =>
        engine.complete({
          model,
          effort,
          preferences,
          signal: ask.signal,
          fitReplyToContext: true,
          systemPrompt,
          messages,
          tools: [],
        }),
      engine.id,
    );
  const plan = (await continuedPlan(complete, original, ask.signal)) ?? (await shorterPlan(complete, original, ask));
  return plan === null ? { plan: "", truncated: true } : { plan };
}

/**
 * The plan with its continuations, or null when it has no end: still cut after the last
 * continuation allowed, or a reply came back blank, repeated or failed on the way.
 */
async function continuedPlan(complete: PlanCompletion, original: Message, signal: AbortSignal): Promise<string | null> {
  let plan = "";
  let previous = "";
  for (let attempt = 0; attempt <= MAX_PLAN_CONTINUATIONS; attempt++) {
    signal.throwIfAborted();
    let response: CompleteResponse;
    try {
      response = await complete(planMessages(original, plan));
    } catch (error) {
      if (!plan || signal.aborted) throw error;
      break;
    }
    const part = replyText(response);
    const trimmed = part.trim();
    const stalled = !trimmed || trimmed === previous || trimmed === plan.trim();
    if (stalled) break;
    plan += part;
    if (response.stopReason !== StopReason.Length) return plan;
    previous = trimmed;
  }
  return null;
}

/** One fresh, shorter plan from the request alone, or null when that reply was cut short too. */
async function shorterPlan(complete: PlanCompletion, original: Message, ask: PlanAsk): Promise<string | null> {
  ask.signal.throwIfAborted();
  const response = await complete([original], PLAN_SHORTER_SYSTEM_PROMPT);
  return response.stopReason === StopReason.Length ? null : replyText(response);
}

/** A completion's reply as text. */
function replyText(response: CompleteResponse): string {
  const content = response.message.content;
  return typeof content === "string" ? content : JSON.stringify(content);
}

/** Continue from the accumulated Markdown without replaying earlier requests to continue. */
function planMessages(original: Message, plan: string): Message[] {
  if (!plan) return [original];
  return [original, { role: "assistant", content: plan }, { role: "user", content: PLAN_CONTINUATION_PROMPT }];
}

/** The engine the user picked, or the first one ready; it must be able to answer a completion. */
async function planningEngine(core: PlanCore, engineId: string | undefined): Promise<PlanningEngine> {
  const engine = engineId ? core.engines.get(engineId) : await core.engines.firstReady();
  if (!canComplete(engine)) throw new Error(MESSAGE.cannotPlan());
  return engine;
}

function canComplete(engine: Engine | null): engine is PlanningEngine {
  return typeof engine?.complete === "function";
}

/**
 * The plan's one user message: the capabilities this thread's builders have (recorded as applied
 * to planning), the conversation so far, the plan being revised, the run's state and the request.
 */
async function planRequest(core: PlanCore, x: PlanFacts, engineId: string, ask: PlanAsk): Promise<string> {
  const thread = ask.options.thread ?? core.mainThread;
  // A rewound chat is planned from the conversation that remains.
  const events = await x.rewind.harnessView(thread, await core.store.listEvents(thread, { omit: ENGINE_TELEMETRY }));
  const run = latestRun(events);
  const journal = run ? await core.store.readArtifact(thread, `autopilot_${run.runId}`).catch(() => null) : null;
  const conversation = spokenMessages(events);
  const record = await core.store.getRecord(thread);
  const project = ask.options.project ?? (record.metadata as { project?: string } | undefined)?.project;
  const { revision, text: capabilities } = await x.capabilityFacts(thread, project);
  await core.append(
    [
      // Not `customEventData`: the log records "no game" as null, which the shared payload type lacks.
      {
        type: EventKind.Custom,
        event_type: CustomEvent.PlanningCapabilitiesApplied,
        payload: { revision, engine: engineId, project: project ?? null },
      },
    ],
    thread,
  );
  return planContext({
    capabilities,
    originalRequest: conversation.find((m) => m.role === "user")?.content ?? ask.prior?.text ?? ask.text,
    recentConversation: recentLines(conversation),
    ...(ask.prior?.plan
      ? { previous: { plan: ask.prior.plan, approved: ask.prior.state === PlanReviewState.Approved } }
      : {}),
    ...(run
      ? {
          build: {
            state: JSON.stringify(runSnapshot(events, run.runId)).slice(0, PLAN_STATE_CHARS),
            savedPlan: JSON.stringify(savedPlan(journal)).slice(0, PLAN_STATE_CHARS),
          },
        }
      : {}),
    latestRequest: ask.text,
  });
}

/** What the user and the lead said in the conversation, oldest first. */
function spokenMessages(events: EventEnvelope[]): Message[] {
  return conversationThrough(events)
    .flatMap((e) => (e.data.type === EventKind.Messages ? e.data.messages : []))
    .filter((m) => m.role === "user" || m.role === "assistant");
}

/** The conversation's last messages as `role: text` lines, cut to the character cap from the end. */
function recentLines(conversation: Message[]): string {
  return conversation
    .slice(-PLAN_RECENT_MESSAGES)
    .map((m) => `${m.role}: ${m.content}`)
    .join("\n")
    .slice(-PLAN_CONVERSATION_CHARS);
}

/** The plan an Autopilot journal saved: the director's, else the journal's own, else none. */
function savedPlan(journal: unknown): unknown {
  const saved = journal as { director?: { plan?: unknown }; plan?: unknown } | null;
  return saved?.director?.plan ?? saved?.plan ?? null;
}
