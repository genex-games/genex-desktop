/**
 * Auto for an engine with no auto-approval classifier of its own: the same engine and model,
 * asked in a call of its own (no tools of its own to run, never the session's turn), whether one
 * risky action may run. Claude Code keeps its own Auto; a local model's session (Bonsai,
 * OpenRouter, a local server) asks this check before each command it runs in Auto
 * (local-session-permissions.ts), and a Codex session in Auto before each action Codex asks to run
 * beyond its box (codex.ts, on the app server). The check asks with a clean context, or, on a local
 * runtime whose server keeps one prompt in its cache, as the next message of the session's own
 * prompt (`session`). The check never allows by default: an answer it cannot read, a failed call or
 * a timeout asks the person instead, as Manual would.
 */
import { SECOND_MS } from "../../shared/duration.ts";
import { isContextFailure } from "../../shared/engine-requests.ts";
import type { Message } from "../types.ts";
import {
  AUTO_APPROVER_SYSTEM,
  AUTO_CHECK_WAITING,
  autoApproverAsk,
  autoCheckOnSession,
} from "./auto-approver-prompts.ts";
import { type CompleteRequest, type CompleteResponse, EngineError, type PermissionAsk } from "./types.ts";

/** How long a clean check may take before the person is asked instead. */
const AUTO_CHECK_TIMEOUT_MS = 60 * SECOND_MS;
/**
 * The check answers one short line, but a thinking model thinks first: with 200 tokens a local
 * server's thinking model ran out while still thinking and gave no answer, so every command went to
 * the person. A model that does not think stops after its line, well short of this.
 */
const AUTO_CHECK_TOKENS = 1024;
/** At most this much of the action's input is shown to the check. */
const ACTION_INPUT_CHARS = 4_000;

/** What the check decided. Wire-free: read only here and by the session that asked. */
export const AutoVerdict = { Allow: "allow", Deny: "deny", Ask: "ask" } as const;
export type AutoVerdict = (typeof AutoVerdict)[keyof typeof AutoVerdict];

/** The session's own prompt as its next turn sends it (local-session.ts): what a check on it continues. */
export type SessionPrompt = Pick<CompleteRequest, "systemPrompt" | "messages" | "tools" | "effort">;

/** The check's answer: its verdict, and why. */
export interface AutoApproval {
  verdict: AutoVerdict;
  reason: string;
}

/** What the check is asked with: the session's own engine's completion and model, the action, where. */
export interface AutoApprovalAsk {
  complete: (request: CompleteRequest) => Promise<CompleteResponse>;
  /** The session's own model; none when it runs on its engine's default. */
  model?: string | undefined;
  cwd: string;
  ask: PermissionAsk;
  signal: AbortSignal;
  /** The session's own prompt, when the check asks as its next message rather than with a clean context. */
  session?: SessionPrompt | undefined;
}

/** The one action as the check reads it. */
type CheckedAction = Parameters<typeof autoApproverAsk>[0];

/** The person decides: what an answer the check could not give means. */
const ASK_PERSON = (reason: string): AutoApproval => ({ verdict: AutoVerdict.Ask, reason });

/** The check's one line read as a verdict, or the person's to decide when it is not one. */
export function readVerdict(content: string): AutoApproval {
  const line = content.slice(content.indexOf("{"), content.lastIndexOf("}") + 1);
  try {
    const parsed = JSON.parse(line) as { decision?: unknown; reason?: unknown };
    const verdict = Object.values(AutoVerdict).find((value) => value === parsed.decision);
    if (!verdict) return ASK_PERSON("the Auto check gave no decision");
    return { verdict, reason: typeof parsed.reason === "string" ? parsed.reason.trim() : "" };
  } catch {
    return ASK_PERSON("the Auto check's answer could not be read");
  }
}

/** The action's input as the check reads it: its command, or its file and content, clipped. */
function inputOf(ask: PermissionAsk): string {
  const text = typeof ask.input.command === "string" ? ask.input.command : JSON.stringify(ask.input);
  return text.slice(0, ACTION_INPUT_CHARS);
}

/** The check with a clean context: its rules and the action alone. */
function cleanCheck({ model, signal }: AutoApprovalAsk, action: CheckedAction): CompleteRequest {
  return {
    ...(model ? { model } : {}),
    systemPrompt: AUTO_APPROVER_SYSTEM,
    messages: [{ role: "user", content: autoApproverAsk(action) }],
    maxTokens: AUTO_CHECK_TOKENS,
    temperature: 0,
    timeoutMs: AUTO_CHECK_TIMEOUT_MS,
    signal,
  };
}

/**
 * A reply for each call of the session's last model turn that has none yet, so the check's copy of
 * the prompt is one every server takes: a call with no reply before the next message is refused.
 */
function waitingReplies(messages: Message[]): Message[] {
  const last = messages.findLastIndex((message) => message.role === "assistant");
  if (last < 0) return [];
  const replied = new Set(messages.slice(last).map((message) => message.tool_call_id));
  const waiting = (messages[last]?.tool_calls ?? []).filter((call) => !replied.has(call.id));
  return waiting.map((call) => ({ role: "tool", tool_call_id: call.id, content: AUTO_CHECK_WAITING }));
}

/**
 * The check as the next message of the session's own prompt: the same system prompt, tools, effort
 * and messages, so a server that keeps one prompt in its cache reads only the new tail, and the
 * session's next turn finds its own prompt still there. A clean check pushed it out, and the next
 * turn read the whole session again (feedback report, 12-20: ~99K tokens after every command). It
 * takes as long as the session's own turns may: on a cold cache it reads what the next turn would.
 */
function checkOnSession({ model, signal }: AutoApprovalAsk, session: SessionPrompt, action: CheckedAction) {
  const question: Message = { role: "user", content: autoCheckOnSession(action) };
  const request: CompleteRequest = {
    ...(model ? { model } : {}),
    systemPrompt: session.systemPrompt,
    messages: [...session.messages, ...waitingReplies(session.messages), question],
    tools: session.tools,
    effort: session.effort,
    maxTokens: AUTO_CHECK_TOKENS,
    temperature: 0,
    signal,
  };
  return request;
}

/** Ask the session's own model whether this one action may run in Auto. */
export async function autoApprove(asked: AutoApprovalAsk): Promise<AutoApproval> {
  const { complete, cwd, ask, signal, session } = asked;
  const action = { title: ask.title ?? ask.tool, tool: ask.tool, input: inputOf(ask), cwd };
  try {
    const answer = await complete(session ? checkOnSession(asked, session, action) : cleanCheck(asked, action));
    return readVerdict(String(answer.message?.content ?? ""));
  } catch (err) {
    signal.throwIfAborted();
    // A session too long for one more message: the check asks with a clean context instead.
    if (session && err instanceof EngineError && isContextFailure(err.kind)) {
      const { session: _tooLong, ...clean } = asked;
      return autoApprove(clean);
    }
    return ASK_PERSON(`the Auto check failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}
