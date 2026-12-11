/** Harness RPC: the event log, threads, artifacts and turns. */
import { harnessTurnFailure } from "../../shared/engine-requests.ts";
import { HostMethod, type HarnessHostHandlers, isHostMethod } from "../../shared/harness-api.ts";
import { assistGrants, followAssistDeliveries } from "../core/desktop-assist.ts";
import { inboxOf } from "../core/inbox.ts";
import { refuseHostRecords } from "../core/harness-events.ts";
import { threadOr } from "../core/main-thread.ts";
import type { CoreInternals, StudioCore } from "../studio-core.ts";

/** Why an event call from the harness is refused. */
const MESSAGE = {
  unknownTurn: (turnId: string) => `unknown turn: ${turnId}`,
  harnessRestarted: "the harness restarted before this turn began",
  turnFailed: (threadId: string, failure: object) =>
    `[turn] a chat turn on ${threadId} failed: ${JSON.stringify(failure)}`,
} as const;

/** The kinds an `events.list` leaves out, as the editable harness sent them: strings only. */
function kindsOf(omit: unknown): string[] {
  return Array.isArray(omit) ? omit.filter((kind): kind is string => typeof kind === "string" && kind !== "") : [];
}

export function eventsRpc(core: StudioCore, x: CoreInternals) {
  return {
    // — event log —
    [HostMethod.EventsAppend]: async (p) => {
      const threadId = threadOr(core, p.threadId);
      refuseHostRecords(p.batch);
      const latest = await core.append(p.batch, threadId);
      await x.rewind.forgetCompactedSession(threadId, p.batch);
      x.rewind.checkpointQueueRecords(threadId, p.batch);
      // A message the queue answered or took back is nobody's to answer any more; one still
      // queued outlives a Stop.
      x.permissions.followQueueRecords(threadId, p.batch);
      // An assist's message delivered into a running turn takes its grant there, by interrupt too.
      followAssistDeliveries(assistGrants(core), threadId, p.batch);
      return latest;
    },
    // A rewound chat reads without its withdrawn rows and sessions (`core/rewind.ts`).
    // A read nobody waits for any more stops (`signal`): one past its deadline used to go on
    // reading a long chat while the harness asked again (#933).
    [HostMethod.EventsList]: async (p, call) => {
      const threadId = threadOr(core, p.threadId);
      const omit = kindsOf(p.omit);
      const events = await core.store.listEvents(threadId, {
        ...(p.after ? { after: p.after } : {}),
        ...(p.limit ? { limit: p.limit } : {}),
        ...(omit.length ? { omit } : {}),
        ...(call ? { signal: call.signal } : {}),
      });
      return x.rewind.harnessView(threadId, events);
    },
    [HostMethod.EventsHead]: async (p) => core.store.head(threadOr(core, p.threadId)),
    [HostMethod.EventsMessages]: async (p, call) => x.rewind.harnessMessages(threadOr(core, p.threadId), call?.signal),
    [HostMethod.EventsInbox]: async () => inboxOf(core.store).pending(core.store),
    [HostMethod.ThreadMain]: async () => core.mainThread,
    [HostMethod.ThreadList]: async () => core.store.listThreads(),
    [HostMethod.ThreadFork]: async (p) =>
      core.store.forkThread(p.threadId, p.upToInclusive, p.title ? { title: p.title } : {}),
    [HostMethod.ArtifactRead]: async (p) => core.store.readArtifact(threadOr(core, p.threadId), p.artifactId),
    [HostMethod.ArtifactWrite]: async (p) =>
      core.store.writeArtifact(threadOr(core, p.threadId), p.artifactId, p.value),
    // — turns —
    [HostMethod.TurnBegin]: async (p) => {
      const threadId = threadOr(core, p.threadId);
      // Nothing of the answer runs before the folder it may change has been saved.
      const generation = x.harnessGeneration;
      await x.rewind.checkpointBefore(threadId);
      // The loop that asked is gone (restarted while this waited): no turn for it to end.
      if (generation !== x.harnessGeneration) throw new Error(MESSAGE.harnessRestarted);
      const turn = await core.turns.beginTurn(threadId, {
        ...(p.input ? { input: p.input } : {}),
        ...(p.metadata ? { metadata: p.metadata } : {}),
      });
      if (generation !== x.harnessGeneration) {
        await turn.end("cancelled").catch(() => {});
        throw new Error(MESSAGE.harnessRestarted);
      }
      x.openTurns.set(turn.turnId, turn);
      return { turnId: turn.turnId, sessionId: turn.sessionId, head: turn.latestEventId };
    },
    [HostMethod.TurnAppend]: async (p) => {
      const turn = x.openTurns.get(p.turnId);
      if (!turn) throw new Error(MESSAGE.unknownTurn(p.turnId));
      refuseHostRecords(p.batch);
      const { latestEventId, events } = await turn.write(p.batch);
      for (const event of events) x.indexEvent(event);
      return latestEventId;
    },
    [HostMethod.TurnEnd]: async (p) => {
      const turn = x.openTurns.get(p.turnId);
      if (!turn) return null;
      // How the chat's engine failed reaches the record from main: the harness knows only the words.
      const failed = core.turns.takeFailure(turn.threadId);
      // Why a turn the harness ran threw, in the harness's typed words, each field checked here.
      const harnessFailure = harnessTurnFailure(p.failure, isHostMethod);
      if (harnessFailure) core.options.onLog?.(MESSAGE.turnFailed(turn.threadId, harnessFailure), "stderr");
      const metadata = {
        ...(p.outcome ? { outcome: p.outcome } : {}),
        ...failed,
        ...(harnessFailure ? { harnessFailure } : {}),
      };
      const head = await turn.end(p.status ?? "ok", Object.keys(metadata).length ? metadata : undefined);
      x.openTurns.delete(p.turnId);
      x.afterTurnEnds(turn.threadId);
      return head;
    },
  } satisfies Partial<HarnessHostHandlers>;
}
