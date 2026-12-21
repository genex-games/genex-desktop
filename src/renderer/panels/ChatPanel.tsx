/**
 * Chat — user story 1 & 2. One thread at a time: the transcript is the active thread's slice of
 * the event log, never local state; consecutive tool calls group into a ToolChips block, the
 * composer is the PromptBar, and the busy line is the shimmering LoadingState.
 *
 * The panel's hooks are wired in `chat/use-chat-panel.ts`: the open thread (`use-chat-thread.ts`),
 * its composer (`use-chat-composer.ts`), its work (`use-chat-work.ts`) and sending
 * (`use-submit.ts` over `send-route.ts`). What the chat shows is derived in `chat/transcript.ts`;
 * the header is drawn by `chat/ChatPanelHeader.tsx`, the conversation by `chat/ChatConversation.tsx`
 * and the cards above the composer by `chat/ComposerDock.tsx`. This file lays them out and draws
 * the composer.
 */
import type { JSX, RefObject } from "react";
import { MessageOrigin } from "../../shared/protocol.ts";
import { RunState } from "../../shared/run-state.ts";
import { t } from "../../shared/i18n.ts";
import { EntryKind } from "../chat-entries.ts";
import { ChatFilesScope, useChatFilesRecheck } from "../chat-files.ts";
import type { ChatPanelProps } from "../chat/chat-panel-props.ts";
import { ChatConversation } from "../chat/ChatConversation.tsx";
import { ChatPanelHeader } from "../chat/ChatPanelHeader.tsx";
import { answerConsent, answerPermission, planPrompt } from "../chat/composer-cards.ts";
import { ComposerDock } from "../chat/ComposerDock.tsx";
import type { Send } from "../chat/use-submit.ts";
import type { OwnAnswer } from "../chat/waiting-cards.ts";
import { stepsOffer } from "../chat/engine-steps.ts";
import { EngineStepsCard } from "../chat/EngineStepsCard.tsx";
import { RewindDialog } from "../chat/RewindDialog.tsx";
import { type ChatParts, useChatPanel } from "../chat/use-chat-panel.ts";
import { heldAsksSignIn } from "../chat/use-launch-handover.ts";
import { chatPlaceholder } from "../composer-placeholder.ts";
import { notifyProblem } from "../state/toasts.ts";
import { isLocalDraft } from "../../shared/item-draft.ts";
import { useLocalItemsSettle } from "../chat/use-local-items.ts";
import { ChatSkeleton } from "../chat/ChatSkeleton.tsx";
import { chatRoom, trackSendBlocked } from "../chat/send-analytics.ts";
import { sendBlockOf } from "../chat/use-composer-model.ts";
import { QuestionVia, SendBlock, SendSource } from "../analytics/chat-vocabulary.ts";
import { sendQuestionAnswer } from "../analytics/events/chat.ts";
import { LoadFailed } from "../ui/LoadFailed.tsx";
import { PromptBar, type PromptBarHandle } from "../ui/PromptBar.tsx";
import { engineRewindNote } from "../engine-game.ts";

export function ChatPanel(props: ChatPanelProps): JSX.Element {
  const { loading } = props;
  const { parts, composerRef, chatExport } = useChatPanel(props);
  const { chat, rewind } = parts;
  useChatFilesRecheck(chat.threadId ?? null, chat.threadEvents.length);
  return (
    // Every file name this chat shows is asked about in this chat (renderer/chat-files.ts).
    <ChatFilesScope.Provider value={chat.threadId ?? null}>
      <div
        data-studio-chat={chat.isStudioThread || undefined}
        data-file-drop-zone
        className={`${chat.isStudioThread ? "studio-view" : ""} column flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-r border-line bg-page`}
      >
        <ChatPanelHeader {...parts} chatExport={chatExport} />
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            className="flex min-h-0 flex-1 flex-col"
            inert={loading}
            style={{ visibility: loading ? "hidden" : "visible" }}
          >
            <ChatConversation {...parts} />
            <ChatComposer {...parts} composerRef={composerRef} />
          </div>
          {loading && (
            <div className="absolute inset-0 bg-page">
              {props.loadError ? (
                <LoadFailed
                  message={t("Could not load this chat.")}
                  error={props.loadError}
                  onRetry={props.onRetryLoad}
                />
              ) : (
                <ChatSkeleton />
              )}
            </div>
          )}
          {rewind.target && (
            <RewindDialog
              key={rewind.target.eventId}
              {...rewind.target}
              engineNote={engineRewindNote(chat.folder)}
              returnFocus={rewind.returnFocus}
              onRewound={(result) => rewind.target && rewind.rewound(rewind.target, result)}
              onDismiss={rewind.dismiss}
            />
          )}
        </div>
      </div>
    </ChatFilesScope.Provider>
  );
}

/**
 * A new game's held first message already asks for the sign-in, with its own button: the composer's
 * card shows only once that sign-in is under way, for its steps, or to install a missing CLI.
 */
function heldHidesCard({ handover, composer }: ChatParts): boolean {
  return heldAsksSignIn(handover.held?.state, composer.gate.card);
}

/** A send while an agent's question waits: the person's own words are its answer, counted once it went. */
function questionSend(send: Send, thread: string | undefined): Send {
  return (text, extras, preserveDraft, source) => {
    const deliver = () => send(text, extras, preserveDraft, source);
    if (!text.trim()) return deliver();
    return sendQuestionAnswer({ thread, via: QuestionVia.OwnWords }, deliver);
  };
}

/**
 * The composer's send while a card waits: words go to the card's own answer when it takes them
 * (words for Claude instead of its request); pictures alone, and every other card, go to the chat.
 */
function ownSend(own: OwnAnswer | null, send: Send, thread: string | undefined): Send {
  const answer = own?.send;
  if (!answer) return own?.answersQuestion ? questionSend(send, thread) : send;
  return async (text, extras, preserveDraft) => {
    if (!text.trim()) return send(text, extras, preserveDraft);
    await answer(text.trim());
  };
}

/**
 * The chat's model cannot take a message now (`sendBlockOf`): Send keeps the prompt and points at
 * the model button. An answer a card takes itself needs no model, so it is never held.
 */
function modelHold(parts: ChatParts, own: OwnAnswer | null) {
  const { model } = parts.composer;
  const block = own?.send ? null : sendBlockOf(model, model.selected);
  return {
    modelUnavailable: block !== null,
    onModelUnavailable: () => {
      if (block) trackSendBlocked(parts, block, model.selected);
    },
  };
}

/** The quiet card an engine plugin offers above a game chat's composer: its steps, and what they did. */
function EngineSteps(parts: ChatParts): JSX.Element {
  const { chat, props, report } = parts;
  return (
    <EngineStepsCard
      offer={stepsOffer(chat.threadEvents)}
      onNotice={props.onNotice}
      onFinished={(says) => void report(says, MessageOrigin.SetupCard).catch(notifyProblem(props.onNotice))}
    />
  );
}

/** The composer and the cards docked above it: sign-in, questions, the plan and consents. */
function ChatComposer(parts: ChatParts & { composerRef: RefObject<PromptBarHandle | null> }): JSX.Element {
  const { chat, composer, work, submit, sendAnswered, composerRef, reply } = parts;
  const { threadId, transcript, working, run } = chat;
  const { drafts, gate, model, compact } = composer;
  const { plan } = work;
  const busy = drafts.busy;
  const { about } = reply;
  // A Listing draft card is the last thing in it: the box asks for an item or a change.
  const project = chat.meta.project ?? null;
  const underListing = transcript.readingEntries.at(-1)?.kind === EntryKind.ListingDraft;
  // A local draft waits for the game's publish: while this chat shows its card, or the game holds
  // one, Studio settles them when the chat opens, the window comes back and the publish finishes.
  const showsLocalDraft = transcript.readingEntries.some(
    (entry) => entry.kind === EntryKind.ListingDraft && isLocalDraft(entry.draft),
  );
  useLocalItemsSettle(project, showsLocalDraft);
  // A summary written mid-turn or mid-build would miss what is happening.
  const compactWaits = busy || working || chat.answering || run?.state === RunState.Running;
  return (
    <ComposerDock
      {...(threadId ? { conversationKey: threadId } : {})}
      loading={parts.props.loading}
      connectModel={chat.isStudioThread && !gate.needsSignIn && composer.noModel}
      signIn={heldHidesCard(parts) ? null : gate.card}
      genex={heldHidesCard(parts) ? null : gate.genex}
      questions={transcript.interviewQuestions.filter((entry) => entry.kind === EntryKind.Question)}
      questionsDisabled={busy || working}
      onAnswerQuestion={(answer) => sendAnswered(answer, undefined, true, SendSource.QuestionCard)}
      plan={planPrompt(parts, composerRef)}
      consents={transcript.pendingConsents.filter((entry) => entry.kind === EntryKind.Action)}
      onConsent={answerConsent}
      permissions={transcript.pendingPermissions.filter((entry) => entry.kind === EntryKind.Action)}
      onPermission={answerPermission}
      planModes={composer.permissions.planModes}
      steps={chat.isStudioThread ? null : <EngineSteps {...parts} />}
    >
      {(own) => (
        <PromptBar
          ref={composerRef}
          project={chat.meta.project}
          conversationKey={threadId}
          build={composer.build}
          about={
            about
              ? { label: about.label, placeholder: about.placeholder, onClear: () => reply.drop(about.threadId) }
              : null
          }
          activityLabel={work.activity.label}
          gameMode={!chat.isStudioThread}
          contextUsage={composer.contextUsage}
          onCompact={compact.compactNow}
          compacting={compact.compacting}
          compactBusy={compactWaits}
          // A finished or paused run is not a run in progress: leaving this true kept the
          // composer saying "Building" for the rest of the chat's life, and took the hours control
          // switch away with no way back.
          coordinating={run?.state === RunState.Running}
          leadListens={chat.leadListens}
          placeholder={
            own?.placeholder ??
            chatPlaceholder({
              revisingPlan: plan.revising,
              studio: chat.isStudioThread,
              // A game still waiting for its idea asks for one, as home does.
              draft: chat.isDraft || chat.folder?.provisional === true,
              item: underListing,
            })
          }
          value={drafts.draft}
          onChange={drafts.setDraft}
          model={model.bar}
          permissions={composer.permissions.bar}
          busy={busy}
          // A game chat with no model keeps its prompt: Connect AI model takes the model's place.
          disabled={composer.noModel && chat.isStudioThread}
          room={chatRoom(chat)}
          onSend={ownSend(own, submit, threadId)}
          stoppable={work.stoppable && Boolean(parts.props.activeThread)}
          onStop={work.stop.requestStop}
          blockSend={gate.needsSignIn}
          onBlockedSend={() => {
            trackSendBlocked(parts, SendBlock.SignInNeeded, model.selected);
            void gate.signIn();
          }}
          {...modelHold(parts, own)}
        />
      )}
    </ComposerDock>
  );
}
