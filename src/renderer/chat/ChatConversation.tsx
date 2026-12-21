/**
 * The chat's scrolling conversation: Studio's intro, the transcript with its earlier pages loaded
 * ahead of the reader, messages on their way, the work below it and the follow-ups that wait for it.
 */
import { memo, useMemo, useRef, useCallback, useLayoutEffect, type JSX, type ReactNode } from "react";
import { PerformanceBoundary } from "../performance.tsx";
import { PerformanceComponent } from "../../shared/performance.ts";
import { t } from "../../shared/i18n.ts";
import { QueueState } from "../../shared/message-queue.ts";
import { composerPictures } from "../../shared/chat-rewind.ts";
import { StopVia } from "../analytics/chat-vocabulary.ts";
import { EntryKind } from "../chat-entries.ts";
import { QueuedMessage, SendingMessage } from "../panels/QueuedMessage.tsx";
import { MessageOrigin } from "../../shared/protocol.ts";
import { type Notify, notifyProblem } from "../state/toasts.ts";
import { Button } from "../ui/Button.tsx";
import { Presence, type PresenceChild } from "../ui/Presence.tsx";
import { PLAN_WORDS, pluginTurnedOnWords } from "../words.ts";
import type { ChatHistory } from "./chat-panel-props.ts";
import { ChatWork } from "./ChatWork.tsx";
import { type ConversationEntry, entrySize, WORK_KIND } from "./conversation-entries.ts";
import { JumpToLatest } from "./JumpToLatest.tsx";
import { SendPlacement } from "./pending-sends.ts";
import { focusPromptEnd, restorePictures, type TakenBack, takeBack } from "./put-back.ts";
import { StreamingReply } from "./StreamingReply.tsx";
import { StudioIntro } from "./StudioIntro.tsx";
import { continuedEntrance } from "./transcript-motion.ts";
import { TranscriptEntry, type TranscriptContext } from "./TranscriptEntry.tsx";
import type { ChatParts } from "./use-chat-panel.ts";
import type { FollowScroll } from "./use-follow-scroll.ts";
import type { PendingSends } from "./use-pending-sends.ts";
import type { ThreadTranscript } from "./use-thread-transcript.ts";
import { UserMessage } from "./UserMessage.tsx";
import type { GenexNoticeProps } from "../ui/GenexNotice.tsx";
import { HeldFirstMessage } from "./HeldFirstMessage.tsx";
import type { HeldFirstSend } from "./use-launch-handover.ts";
import { PLAN_PROVIDERS } from "../ui/usage-words.ts";
import { NEW_ROW, type RowEntrance, VirtualTranscript } from "./VirtualTranscript.tsx";
import { useRowFactSource } from "./row-facts.ts";

/** The transcript's context: the chat's run, game and pictures, and what its cards and bubbles do. */
function useTranscriptContext(parts: ChatParts): TranscriptContext {
  const latest = useRef(parts);
  latest.current = parts;
  const { props, chat, rewind } = parts;
  const rewindable = useRowFactSource(rewind.offers);
  const { activeRunId, pausedRunId } = chat;
  const runsNow = useMemo(() => ({ activeRunId, pausedRunId }), [activeRunId, pausedRunId]);
  const runs = useRowFactSource(useCallback(() => runsNow, [runsNow]));
  const actions = useMemo(
    () => ({
      onApprovePlan: () => latest.current.submit(PLAN_WORDS.go, undefined, true),
      onRevisePlan: () => {
        const { composer, focusComposer } = latest.current;
        if (!composer.drafts.draft) composer.drafts.setDraft(PLAN_WORDS.changePrefill);
        focusComposer();
      },
      onUseModel: (key: string) => latest.current.composer.model.bar.onPick(key),
      onPluginTurnedOn: (name: string) => {
        const { report, props } = latest.current;
        void report(pluginTurnedOnWords(name), MessageOrigin.PluginTurnedOn).catch(notifyProblem(props.onNotice));
      },
    }),
    [],
  );
  return useMemo(
    () => ({
      runs,
      project: chat.project,
      threadId: chat.threadId ?? null,
      images: chat.transcript.imagesByEntry,
      onShowLive: props.onShowLive,
      onShowAssets: props.onShowAssets,
      onOpenStudio: props.onOpenStudio,
      onNotice: props.onNotice,
      ...actions,
      canRewind: rewindable,
      onRewind: rewind.open,
      ...(!chat.isStudioThread && chat.project && chat.threadId
        ? { commands: { threadId: chat.threadId, project: chat.project } }
        : {}),
    }),
    [
      runs,
      chat.project,
      chat.threadId,
      chat.transcript.imagesByEntry,
      chat.isStudioThread,
      props.onShowLive,
      props.onShowAssets,
      props.onOpenStudio,
      props.onNotice,
      actions,
      rewindable,
      rewind.open,
    ],
  );
}

/** Retain a view's identity while its consumed fields stay equal. */
function useStableView<T extends object>(value: T): T {
  const previous = useRef(value);
  const keys = Object.keys(value) as (keyof T)[];
  if (
    Object.keys(previous.current).length !== keys.length ||
    keys.some((key) => !Object.is(previous.current[key], value[key]))
  )
    previous.current = value;
  return previous.current;
}

/** Keep draft updates in the composer; callbacks still read the latest panel state. */
export function ChatConversation(parts: ChatParts): JSX.Element {
  const latest = useRef(parts);
  latest.current = parts;
  const context = useTranscriptContext(parts);
  const actions = useMemo(
    () => ({
      ask: (question: string) => void latest.current.submit(question),
      streaming: (showing: boolean) => latest.current.stream.onShowing(showing),
      jumpToLatest: () => latest.current.follow.jumpToLatest(),
      loadEarlier: () => latest.current.props.history.loadEarlier(),
      actOnHeld: () => latest.current.handover.act(),
      sendNow: () => latest.current.work.stop.requestStop(StopVia.SendNow),
      // Its words go before any draft already there, as a rewound message's do; pictures alone add none.
      editQueued: (message: TakenBack) =>
        takeBack(window.studio, message, (back) => {
          if (back.text.trim()) latest.current.composer.drafts.putBack(back.threadId, back.text);
          restorePictures(back.threadId, [back]);
          focusPromptEnd();
        }),
      handlers: {
        onWheel: (event: Parameters<FollowScroll["handlers"]["onWheel"]>[0]) =>
          latest.current.follow.handlers.onWheel(event),
        onPointerDown: (event: Parameters<FollowScroll["handlers"]["onPointerDown"]>[0]) =>
          latest.current.follow.handlers.onPointerDown(event),
        onKeyDown: (event: Parameters<FollowScroll["handlers"]["onKeyDown"]>[0]) =>
          latest.current.follow.handlers.onKeyDown(event),
        onScroll: () => latest.current.follow.handlers.onScroll(),
      },
    }),
    [],
  );
  const history = useStableView({ ...parts.props.history, loadEarlier: actions.loadEarlier });
  const follow = useStableView({ ...parts.follow, ...actions });
  const transcript = useStableView(parts.chat.transcript);
  const sends = useStableView({
    shown: parts.chat.sends.shown,
    adoptedRows: parts.chat.sends.adoptedRows,
    placeholders: parts.chat.sends.placeholders,
  });
  const line = useStableView(parts.work.line);
  const view = useStableView({
    history,
    follow,
    transcript,
    sends,
    line,
    threadId: parts.chat.threadId,
    events: parts.chat.events,
    idle: !parts.composer.drafts.busy && !parts.chat.working,
    studioIntro: parts.chat.isStudioThread && !parts.props.loading && !history.hasMore,
    noModel: parts.composer.noModel,
    visibleEntries: parts.work.visibleEntries,
    liveWorkId: parts.work.liveWorkId,
    streaming: parts.stream.showing,
    loading: parts.props.loading,
    onNotice: parts.props.onNotice,
    held: parts.handover.held,
    heldEngine: parts.composer.model.selectedEngine?.id,
    heldBrand: heldBrand(parts.composer.model.selectedEngine),
    // Only while a message is held: the notice is a new object on every render.
    heldGenex: parts.handover.held ? parts.composer.gate.genex : null,
    heldMissingCli: parts.composer.gate.card?.missingCli === true,
    onActOnHeld: actions.actOnHeld,
    // A Stop already under way sends what waits once it settles: nothing more to press.
    onSendNow: parts.work.stoppable && !parts.work.stop.stopping ? actions.sendNow : null,
    onEditQueued: actions.editQueued,
    rewindAvailable: parts.rewind.available,
  });
  return <ConversationContent view={view} context={context} onAsk={actions.ask} onStreaming={actions.streaming} />;
}

/** What the held block calls the model's provider: a subscription by its brand, else its own name. */
function heldBrand(engine: { id: string; label: string } | undefined): string {
  if (!engine) return "";
  return PLAN_PROVIDERS[engine.id]?.brand ?? engine.label;
}

type ConversationSends = Pick<PendingSends, "shown" | "adoptedRows" | "placeholders">;

type ConversationView = {
  history: ChatHistory;
  follow: FollowScroll;
  transcript: ThreadTranscript;
  sends: ConversationSends;
  line: ChatParts["work"]["line"];
  threadId: string | undefined;
  events: ChatParts["chat"]["events"];
  idle: boolean;
  studioIntro: boolean;
  noModel: boolean;
  visibleEntries: ChatParts["work"]["visibleEntries"];
  /** The work group the busy line shows under its words, until the transcript takes it over. */
  liveWorkId: string | null;
  /** A reply is being written on screen. */
  streaming: boolean;
  /** The chat is loading: what arrives with it is simply there. */
  loading: boolean;
  onNotice: Notify;
  /** A game's first message from home while it cannot go yet (`use-launch-handover.ts`). */
  held: HeldFirstSend | null;
  heldEngine: string | undefined;
  heldBrand: string;
  /** The Genex notice the held message shows in place of a sign-in, while a Genex model cannot build yet. */
  heldGenex: GenexNoticeProps | null;
  /** The held message's subscription has no CLI installed: its block offers no sign-in. */
  heldMissingCli: boolean;
  onActOnHeld: () => void;
  /** Stop the work a waiting message waits for, so it goes now; null when there is none to stop. */
  onSendNow: (() => void) | null;
  /** Take a waiting message off the queue and back to the composer. */
  onEditQueued: (message: TakenBack) => Promise<void>;
  /** The bubbles' Rewind can be pressed now (between answers); otherwise it is hidden. */
  rewindAvailable: boolean;
};

/**
 * How a transcript row arrives (`VirtualTranscript`'s `entrance`). A saved message carries on the
 * opening its bubble began in the same place; a reply taking over the one written on screen is
 * already there; work taking over from the busy line that showed it (`wasLive`, the line's group
 * until this render) is seen at once while its room opens; anything else that arrives after the
 * rows before it opens; history is simply there.
 */
function rowEntrance(
  entry: ConversationEntry,
  appended: boolean,
  view: Pick<ConversationView, "sends" | "streaming">,
  wasLive: string | null,
): RowEntrance | null {
  const placeholder = view.sends.placeholders.get(entry.id);
  if (placeholder?.placement === SendPlacement.Transcript) {
    const from = continuedEntrance(placeholder.shownAt, performance.now());
    return from === null ? null : { from, fade: true };
  }
  if (!appended) return null;
  if (entry.kind === WORK_KIND && entry.id === wasLive) return TAKEN_OVER;
  return entry.kind === EntryKind.Assistant && view.streaming ? null : NEW_ROW;
}

/** Work the busy line showed under its words: seen at once in its place, while the room it takes opens. */
const TAKEN_OVER: RowEntrance = { from: 0, fade: false };

const ConversationContent = memo(function ConversationContent({
  view,
  context,
  onAsk,
  onStreaming,
}: {
  view: ConversationView;
  context: TranscriptContext;
  onAsk: (question: string) => void;
  onStreaming: (showing: boolean) => void;
}): JSX.Element {
  const { history, follow, transcript, sends, threadId, studioIntro, loading, onNotice } = view;
  const studioEmpty = studioIntro && transcript.readingEntries.length === 0 && view.idle;
  // The busy line's work group as last drawn: the row that takes it over is already in its place.
  const shownLive = useRef<string | null>(null);
  useLayoutEffect(() => {
    shownLive.current = view.liveWorkId;
  });
  const renderItem = useCallback(
    (entry: Parameters<typeof TranscriptEntry>[0]["entry"]) => (
      <PerformanceBoundary id={PerformanceComponent.TranscriptRow}>
        <TranscriptEntry entry={entry} context={context} />
      </PerformanceBoundary>
    ),
    [context],
  );
  return (
    <PerformanceBoundary id={PerformanceComponent.ChatConversation}>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <ChatScroll follow={follow} rewindAvailable={view.rewindAvailable}>
          {studioIntro && <StudioIntro empty={studioEmpty} disabled={view.noModel} onAsk={onAsk} />}
          {history.pageError && <EarlierFailed onRetry={history.loadEarlier} />}
          <VirtualTranscript
            key={threadId}
            items={view.visibleEntries}
            scroller={follow.scroller}
            follow={follow.atBottom}
            hold={follow.holding}
            entrance={(entry, appended) => rowEntrance(entry, appended, view, shownLive.current)}
            still={loading}
            renderItem={renderItem}
            sizeOf={entrySize}
          />
          <PendingBubbles key={`pending:${threadId}`} sends={sends} />
          {view.held && (
            <HeldFirstMessage
              held={view.held}
              engine={view.heldEngine}
              brand={view.heldBrand}
              genex={view.heldGenex}
              missingCli={view.heldMissingCli}
              onAct={view.onActOnHeld}
            />
          )}
          <StreamingReply threadId={threadId} events={view.events} onShowing={onStreaming} />

          <ChatWork key={`work:${threadId}`} {...view.line} still={loading} onNotice={onNotice} />
          {threadId && (
            <WaitingFollowUps
              key={`waiting:${threadId}`}
              threadId={threadId}
              transcript={transcript}
              sends={sends}
              still={loading}
              onNotice={onNotice}
              onEdit={view.onEditQueued}
              onSendNow={view.onSendNow}
            />
          )}
        </ChatScroll>
        <JumpToLatest unseen={follow.unseen} working={!view.idle} onJump={follow.jumpToLatest} />
      </div>
    </PerformanceBoundary>
  );
});

/**
 * The transcript's scroller: it follows the newest entry until the reader scrolls away. Whether
 * Rewind can be pressed is said here, once, rather than by each bubble, so its coming and going
 * between answers draws no row again.
 */
function ChatScroll({
  follow,
  rewindAvailable,
  children,
}: {
  follow: FollowScroll;
  rewindAvailable: boolean;
  children: ReactNode;
}): JSX.Element {
  return (
    <div
      ref={follow.scroller}
      {...follow.handlers}
      data-rewind-off={rewindAvailable ? undefined : ""}
      // The virtual transcript owns anchoring. Native anchoring to the active workers
      // below it would jump past an expanded tool list and unmount its disclosure.
      style={{ overflowAnchor: "none" }}
      data-chat-scroll
      aria-label={t("Conversation")}
      tabIndex={0}
      // Nothing in the conversation is wider than its column: a long unbroken line wraps or scrolls
      // in its own box, never the whole conversation sideways.
      className="h-full overflow-x-clip overflow-y-auto px-5 py-5"
    >
      <div className="chat-conversation-stack flex min-w-0 flex-col gap-4">{children}</div>
    </div>
  );
}

/** An earlier page that did not load: the only time paging shows, since the next page loads ahead of the reader. */
function EarlierFailed({ onRetry }: { onRetry: () => Promise<void> }): JSX.Element {
  return (
    <div role="alert" className="flex items-center justify-center gap-2 text-xs text-red">
      {t("Could not load earlier messages.")}
      <Button variant="ghost" onClick={() => void onRetry()}>
        {t("Try again")}
      </Button>
    </div>
  );
}

/**
 * Messages on their way that show at the end of the conversation until their rows arrive. Each
 * opens in place; its saved row takes over where it is, carrying the opening on (`rowEntrance`).
 * A send that failed closes.
 */
function PendingBubbles({ sends }: { sends: ConversationSends }): JSX.Element {
  const bubbles = sends.shown
    .filter((send) => send.placement === SendPlacement.Transcript)
    .map((send) => ({
      key: send.clientId,
      node: (
        <div data-pending-send className="flow-root min-w-0">
          <UserMessage text={send.text} frames={send.frames} />
        </div>
      ),
    }));
  return <Presence handedOver={(clientId) => savedFrom(sends, clientId)}>{bubbles}</Presence>;
}

/** Whether a bubble on its way became a saved row (its row took its place). */
const savedFrom = (sends: ConversationSends, clientId: string): boolean =>
  [...sends.placeholders.values()].some((placeholder) => placeholder.clientId === clientId);

/**
 * Follow-ups that wait below the current work until it reads them, then those still being sent;
 * each reads Sending… either way, and one no turn has taken yet can be sent now, edited or
 * removed. A waiting message keeps the place of the bubble it was sent as; delivered, it closes
 * here as it opens where it was read.
 */
function WaitingFollowUps({
  threadId,
  transcript,
  sends,
  still,
  onNotice,
  onEdit,
  onSendNow,
}: {
  threadId: string;
  transcript: ThreadTranscript;
  sends: ConversationSends;
  /** The chat is loading: its waiting messages are simply there. */
  still: boolean;
  onNotice: Notify;
  onEdit: (message: TakenBack) => Promise<void>;
  onSendNow: (() => void) | null;
}): JSX.Element {
  const waiting = transcript.waitingEntries.flatMap((entry): PresenceChild[] => {
    const queued = transcript.queuedByEvent.get(entry.id);
    if (entry.kind !== EntryKind.User || !queued) return [];
    const images = transcript.imagesByEntry.get(entry.id);
    return [
      {
        key: sends.placeholders.get(entry.id)?.clientId ?? entry.id,
        node: (
          <QueuedMessage
            threadId={threadId}
            messageId={queued.messageId}
            sending={queued.state === QueueState.Steering}
            text={entry.text}
            {...(images ? { images: { count: images.count } } : {})}
            onNotice={onNotice}
            onEdit={() =>
              onEdit({
                threadId,
                messageId: queued.messageId,
                text: entry.text,
                pickedImages: composerPictures(queued),
              })
            }
            {...(onSendNow ? { onSendNow } : {})}
          />
        ),
      },
    ];
  });
  const sending = sends.shown
    .filter((send) => send.placement === SendPlacement.Waiting)
    .map((send) => ({ key: send.clientId, node: <SendingMessage text={send.text} frames={send.frames} /> }));
  return <Presence still={still}>{[...waiting, ...sending]}</Presence>;
}
