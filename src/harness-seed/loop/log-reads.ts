/**
 * How the loop reads a chat's log. An engine's telemetry (a delegated session's mirrored trace, its
 * activity and its context readings) is most of a long chat's log: a Codex chat of 167,000 events
 * took 150 seconds before its next answer started, and its reads timed out, because every
 * message read the whole log several times over (#933). Nothing that reads the conversation, its
 * runs or its queue needs that telemetry, so these reads leave it out and the host never opens it.
 */
import type { HarnessEvent, HostCall } from "../types/harness.d.ts";
import { HostMethod } from "./host-methods.ts";
import { EventKind, RunEvent } from "./run-events.ts";

/**
 * The prefix of a delegated session's mirrored events (`delegated.<engine>`). The app's copy is
 * `DELEGATED_PREFIX` in shared/custom-events.ts. Defined here, not in run-events.ts: a seed upgrade
 * keeps an agent-edited run-events.ts, and a new name imported from a kept file would stop the
 * harness loading.
 */
export const DELEGATED_PREFIX = "delegated.";

/**
 * The kinds of record a chat read leaves out (`events.list`'s `omit`; an entry ending in "."
 * names a family). The app's copy is shared/custom-events.ts `ENGINE_TELEMETRY`.
 */
export const ENGINE_TELEMETRY: readonly string[] = [DELEGATED_PREFIX, RunEvent.SessionActivity, RunEvent.ContextUsage];

/** Whatever can call the host: a turn's `ctx` or the studio's `host`. */
type Caller = { call: HostCall };

/** The chat's log without engine telemetry, after `after` when given. */
export function readChatLog(caller: Caller, threadId: string, after?: string | null): Promise<HarnessEvent[]> {
  return caller.call(HostMethod.EventsList, {
    threadId,
    ...(after ? { after } : {}),
    omit: [...ENGINE_TELEMETRY],
  });
}

/**
 * The chat's log as a reader of its session finds it (chat-session.ts `lastContractorSession`):
 * without engine telemetry once the chat has ever written a session bookmark, else the whole log,
 * since a chat from before the bookmark finds its session in an engine's mirrored `init`. A
 * bookmark a compaction or a rewind emptied (`harnessView` drops its session) still counts: the
 * chat's own delegations write a bookmark whenever they open a session, so a mirrored `init` in
 * such a chat is a worker's or a reviewer's, never the chat's own.
 */
export async function readSessionLog(caller: Caller, threadId: string): Promise<HarnessEvent[]> {
  const lean = await readChatLog(caller, threadId);
  if (lean.some(bookmarksSession)) return lean;
  return caller.call(HostMethod.EventsList, { threadId });
}

/** A chat's own session bookmark (`contractor_session`). */
function bookmarksSession(event: HarnessEvent): boolean {
  const data = event?.data;
  return data?.type === EventKind.Custom && data.event_type === RunEvent.ContractorSession;
}
