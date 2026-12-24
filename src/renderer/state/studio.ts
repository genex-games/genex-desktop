import { ToastFailure } from "../../shared/error-codes.ts";
import { unstable_batchedUpdates } from "react-dom";
import { createPublicationBatch } from "./refresher.ts";
import { browserVisibility, type VisibilitySource } from "./visibility.ts";
/**
 * The renderer's state, wired once: every domain store, the one `onEvent` subscription that feeds
 * them, the log poll, the bootstrap, and the commands that span stores (opening a game, sending,
 * removing a game).
 *
 * `createStudio(api)` takes any `StudioApi` — the preload's `window.studio` in the app, the fake
 * in `tests/helpers/fake-studio-api.ts` in tests — and `start()` subscribes. The app has one
 * instance (`studio()`), started before React mounts, so StrictMode's replayed effects cannot
 * subscribe twice or drop a reply.
 */
import type { AgentScreenEvent } from "../../shared/agent-screen.ts";
import { SECOND_MS } from "../../shared/duration.ts";
import type { ComposerSendOptions } from "../../shared/composer.ts";
import type { GameUpdate } from "../../shared/game-library.ts";
import { HarnessState } from "../../shared/protocol.ts";
import type { GameName } from "../../shared/game-project.ts";
import { t } from "../../shared/i18n.ts";
import type { Bootstrap, ConversationRecord, GameProject, StudioApi } from "../../shared/studio-api.ts";
import { UiEvent } from "../../shared/ui-events.ts";
import {
  type AnalyticsChoice,
  readAnalyticsChoice,
  replayDraw,
  replayRunning,
  writeAnalyticsChoice,
} from "../analytics/consent.ts";
import { track } from "../analytics/client.ts";
import { WorkspaceEvent } from "../analytics/events/workspace.ts";
import { gameRef } from "../analytics/game-ref.ts";
import { gameCreatedProperties, launchFailedProperties } from "../analytics/workspace-properties.ts";
import { GameCreatedFrom, LaunchFailReason, LaunchStage } from "../analytics/workspace-vocabulary.ts";
import { shouldWelcome } from "../onboarding/state.ts";
import {
  browserStorage,
  readText,
  removeKey,
  safeStorage,
  STORAGE_KEYS,
  writeText,
  type KeyValueStorage,
} from "../storage.ts";
import { parseModelKey } from "../model-key.ts";
import { rememberChatEffort, rememberChatModel } from "../stored-model.ts";
import type { ComposerExtras } from "../ui/PromptBar.tsx";
import {
  createAgentScreensStore,
  frameReceived,
  screenClosed,
  screensLoaded,
  type AgentScreensStore,
} from "./agent-screens.ts";
import { createCommandOutput, type CommandOutput } from "./command-output.ts";
import { createCommandRunsStore, terminalChanged, type CommandRunsStore } from "./command-runs.ts";
import { createEnginesStore, enginesLoaded, type EnginesStore } from "./engines.ts";
import { followProviderDefaults } from "../follow-default.ts";
import { createEventLogStore, type EventLogStore } from "./event-log.ts";
import {
  createLaunchStore,
  launchFailed,
  launchFinished,
  launchHanded,
  launchMade,
  launchNamed,
  launchOpened,
  launchStarted,
  returnTaken,
  type LaunchStore,
} from "./launch.ts";
import { createLayoutStore, type LayoutStore } from "./layout.ts";
import { createModelPickerStore, type ModelPickerStore } from "./model-picker.ts";
import { createProviderUsageStore, type ProviderUsageStore, usageReported } from "./provider-usage.ts";
import { createLibraryStore, delegationChanged, gameAdded, libraryBootstrapped, type LibraryStore } from "./library.ts";
import { createPluginsStore, PLUGIN_INDEX_POLL_MS, type PluginsStore } from "./plugins.ts";
import {
  createPlayStore,
  installsReported,
  type PlayStore,
  remixClosed,
  remixProgressed,
  sessionsReported,
  viewerReported,
} from "./play.ts";
import { createPeopleStore, type PeopleStore } from "./people.ts";
import { createGameAnalyticsStore, type GameAnalyticsStore } from "./game-analytics.ts";
import { createItemsStore, type ItemsStore, ItemsRead } from "./items.ts";
import { createGenexReviewStore, type GenexReviewStore } from "./genex-review.ts";
import { createPreviewAiStore, type PreviewAiStore } from "./preview-ai.ts";
import { type AiBudgetStore, createAiBudgetStore } from "./ai-budget.ts";
import { GENEX_PLUGIN_ID } from "../../shared/genex.ts";
import { createSharingStore, type SharingStore } from "./sharing.ts";
import {
  analyticsChosen,
  bootstrapFailed,
  bootstrapReady,
  bootstrapStarted,
  createSessionStore,
  welcomeFinished,
  type SessionStore,
} from "./session.ts";
import {
  createThreadsStore,
  gameRemovedFromThreads,
  harnessDown,
  isGameThread,
  projectOf,
  Room,
  roomOf,
  liveIdentified,
  liveHoldsNoPage,
  stageProjectSet,
  statusBootstrapped,
  personFirstReported,
  statusReported,
  threadAdded,
  threadReplaced,
  threadSelected,
  threadsLoaded,
  type ThreadsState,
  type ThreadsStore,
} from "./threads.ts";
import { createToastsStore, type Notify, notifyProblem, ToastTone, type ToastsStore } from "./toasts.ts";
import { uiEventReads } from "./ui-event-routes.ts";
import { createUpdateStore, updateDownloaded, type UpdateStore } from "./update.ts";
import { agentsFailed, agentsStarted, type AgentsStartStore, createAgentsStartStore } from "./agents-start.ts";

/** The log is the source of truth; this poll is the safety net for anything the stream missed. */
export const EVENT_POLL_MS = 3 * SECOND_MS;
/** What a launch says when it stops before making a game. */
const MESSAGE = {
  outOfUsage: (why: string) =>
    t("{why}. No game was made: send it again after the reset, from another account or with another model.", {
      why: why.replace(/[\s.]+$/, ""),
    }),
} as const;

/** An agent screen that went away. */
const SCREEN_CLOSED: AgentScreenEvent["state"] = "closed";

export interface StudioTimers {
  setInterval(run: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  setTimeout(run: () => void, ms: number): unknown;
}

const browserTimers: StudioTimers = {
  setInterval: (run, ms) => globalThis.setInterval(run, ms),
  clearInterval: (handle) => globalThis.clearInterval(handle as ReturnType<typeof setInterval>),
  setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
};

export interface Studio {
  readonly api: StudioApi;
  readonly session: SessionStore;
  readonly eventLog: EventLogStore;
  readonly threads: ThreadsStore;
  readonly library: LibraryStore;
  readonly engines: EnginesStore;
  readonly plugins: PluginsStore;
  /** Play: genex.games' catalog, Recent and the viewer (`play.ts`). */
  readonly play: PlayStore;
  /** Play's people: the Genex account, friends and profiles (`people.ts`). */
  readonly people: PeopleStore;
  /** The analytics of the account's games: reports, campaign links, events status (`game-analytics.ts`). */
  readonly gameAnalytics: GameAnalyticsStore;
  /** Create › Items: Browse, Selling and the presses on an item (`items.ts`). */
  readonly items: ItemsStore;
  /** The sidebar's line under each game on Genex: Public, In review, Taken down… (`genex-review.ts`). */
  readonly genexReview: GenexReviewStore;
  /** Save and Share on the open game's assets (`sharing.ts`). */
  readonly sharing: SharingStore;
  /** Live's play-time models and microphone ask per game (`preview-ai.ts`). */
  readonly previewAi: PreviewAiStore;
  /** Native games' AI budgets, as their pages in Play read them (`ai-budget.ts`). */
  readonly aiBudget: AiBudgetStore;
  readonly agentScreens: AgentScreensStore;
  readonly commandRuns: CommandRunsStore;
  /** What commands a reply offered have printed, outside React state. */
  readonly commandOutput: CommandOutput;
  readonly toasts: ToastsStore;
  readonly layout: LayoutStore;
  /** A game being started from home (`launch.ts`). */
  readonly launch: LaunchStore;
  /** Which subscription models the model picker lists, as set in Settings. */
  readonly modelPicker: ModelPickerStore;
  /** The subscriptions' plan limits as main keeps and pushes them (`provider-usage.ts`). */
  readonly providerUsage: ProviderUsageStore;
  /** A new version of the app waiting for a restart. */
  readonly update: UpdateStore;
  /** Whether the open studio's agents started, and the sidebar's Try again and report when not. */
  readonly agentsStart: AgentsStartStore;
  /** Subscribe to main's events, start the poll and bootstrap. Returns the stop. */
  start(): () => void;
  /** (Re)load everything main knows; a newer call wins over one still in flight. */
  bootstrap(): Promise<void>;
  /** Feed one UI event to the stores (what the `onEvent` subscription does). */
  handleUiEvent(event: UiEvent): void;
  /**
   * Hear every UI event after the stores took it, through the one `onEvent` subscription (each
   * extra IPC listener costs the preload one more). Returns the stop.
   */
  onUiEvent(listener: (event: UiEvent) => void): () => void;
  notify: Notify;
  /** Open a conversation the user picked. */
  selectThread(threadId: string): void;
  /** Go home: no conversation open, the composer that starts a new game. */
  goHome(): void;
  /** The first-launch welcome is done on this profile; home follows it. */
  finishWelcome(): void;
  /** The person's answer about usage analytics, kept on this profile, from the question or Settings → Privacy. */
  chooseAnalytics(choice: AnalyticsChoice): void;
  /**
   * Open a game's chat (made on demand by main) and put the game on the stage. Resolves with the
   * chat, or null when main refused (the refusal is toasted). `open` carries out the selection
   * itself (a view transition wraps it when leaving home).
   */
  enterProject(name: string, hooks?: OpenHooks): Promise<ConversationRecord | null>;
  renameThread(threadId: string, title: string): void;
  addGame(game: GameProject): void;
  saveGame(name: string, patch: GameUpdate): Promise<void>;
  /** Remove a game. True when the stage held it and home opened in its place. */
  removeGame(name: string): Promise<boolean>;
  /** Send from the open conversation, then read what the send wrote. */
  send(text: string, options: ComposerSendOptions): Promise<void>;
  /**
   * Home's first message starts a game: named by the model picked, made where chosen, opened. The
   * game's chat then sends the message itself (`launchHanded`). A refusal is toasted, and the words
   * wait for home again. One launch at a time.
   */
  launchGame(input: LaunchInput): Promise<void>;
  /** The opened chat took the launch's message. */
  launchHanded(id: string): void;
  /** The launch's message is the chat's: the launch is over. */
  launchFinished(id: string): void;
  /** Home's composer took back a failed launch's words. */
  returnTaken(): void;
}

/** How a game's chat is opened: something to do with the chat first, and the way the selection is made. */
export interface OpenHooks {
  beforeOpen?: (record: ConversationRecord) => void;
  open?: (select: () => void) => void;
  /** Load the game into Live too: a game home just made. Opening a game otherwise starts nothing. */
  start?: boolean;
}

/** What home sends a new game: the message, what it carries, the model it was written for, and where it goes. */
export interface LaunchInput {
  text: string;
  extras?: ComposerExtras;
  /** The model key home's composer had (`engine::model`), and its effort. */
  modelKey: string | null;
  effort: string | null;
  /** A folder chosen at home; the games folder when absent. */
  parent?: string;
}

/** Every domain store, created together. */
interface Stores {
  readonly publication: ReturnType<typeof createPublicationBatch>;
  readonly session: SessionStore;
  readonly eventLog: EventLogStore;
  readonly threads: ThreadsStore;
  readonly library: LibraryStore;
  readonly engines: EnginesStore;
  readonly plugins: PluginsStore;
  readonly play: PlayStore;
  readonly people: PeopleStore;
  readonly gameAnalytics: GameAnalyticsStore;
  readonly items: ItemsStore;
  readonly genexReview: GenexReviewStore;
  readonly sharing: SharingStore;
  readonly previewAi: PreviewAiStore;
  readonly aiBudget: AiBudgetStore;
  readonly agentScreens: AgentScreensStore;
  readonly commandRuns: CommandRunsStore;
  readonly commandOutput: CommandOutput;
  readonly toasts: ToastsStore;
  readonly layout: LayoutStore;
  readonly launch: LaunchStore;
  readonly modelPicker: ModelPickerStore;
  readonly providerUsage: ProviderUsageStore;
  readonly update: UpdateStore;
  readonly agentsStart: AgentsStartStore;
}

/** What the stores run on: the storage, the timers, whether the window shows, and the wall clock. */
interface StoresHost {
  storage: KeyValueStorage | null;
  timers: StudioTimers;
  visibility: VisibilitySource;
  now: () => number;
}

/**
 * The game analytics store, holding only the signed-in account's numbers: it starts on the account
 * the people store remembers and is cleared the moment that account changes or signs out.
 */
function gameAnalyticsFor(api: StudioApi, people: PeopleStore, host: StoresHost): GameAnalyticsStore {
  const { timers, visibility, now } = host;
  const store = createGameAnalyticsStore(api, {
    now,
    setInterval: (run, ms) => timers.setInterval(run, ms),
    clearInterval: (handle) => timers.clearInterval(handle),
    hidden: () => visibility.hidden(),
  });
  store.accountChanged(people.getState().me?.id ?? null);
  people.subscribe((state, before) => {
    if (state.me?.id !== before.me?.id) store.accountChanged(state.me?.id ?? null);
  });
  return store;
}

/** The engines store; each list it takes moves fresh chats' picks to a provider's new default. */
function enginesFor(api: StudioApi, storage: KeyValueStorage | null): EnginesStore {
  const store = createEnginesStore(api);
  store.subscribe((state, before) => {
    if (state.list !== before.list) followProviderDefaults(storage, state.list);
  });
  return store;
}

function createStores(api: StudioApi, host: StoresHost): Stores {
  const { storage, timers, visibility } = host;
  const publication = createPublicationBatch(unstable_batchedUpdates);
  const people = createPeopleStore(api, storage);
  return {
    publication,
    session: createSessionStore(),
    eventLog: createEventLogStore(api, publication.publish),
    threads: createThreadsStore(api, {
      lastGameThreadId: readText(STORAGE_KEYS.lastGameThread, storage),
      publish: publication.publish,
    }),
    library: createLibraryStore(api, timers, visibility, publication.publish),
    engines: enginesFor(api, storage),
    plugins: createPluginsStore(api),
    // A change from a card's menu shows on a profile's cards too.
    play: createPlayStore(api, storage, Date.now, (gameId, next) => people.gameChanged(gameId, next)),
    people,
    gameAnalytics: gameAnalyticsFor(api, people, host),
    items: createItemsStore(api, timers),
    genexReview: createGenexReviewStore(api),
    sharing: createSharingStore(api, timers),
    previewAi: createPreviewAiStore(api),
    aiBudget: createAiBudgetStore(api),
    agentScreens: createAgentScreensStore(),
    commandRuns: createCommandRunsStore(),
    commandOutput: createCommandOutput(),
    toasts: createToastsStore((run, ms) => timers.setTimeout(run, ms)),
    layout: createLayoutStore(storage),
    launch: createLaunchStore(),
    modelPicker: createModelPickerStore(storage),
    providerUsage: createProviderUsageStore(api),
    update: createUpdateStore(),
    agentsStart: createAgentsStartStore(api),
  };
}

/** What the commands share: the api, the stores, the storage and the two app-wide actions. */
interface StudioContext {
  readonly api: StudioApi;
  readonly stores: Stores;
  readonly storage: KeyValueStorage | null;
  readonly follower: StageFollower;
  readonly visibility: VisibilitySource;
  /** The wall clock, for when a launch began. */
  now(): number;
  notify: Notify;
  selectThread(threadId: string): void;
}

interface StageFollower {
  /** The threads changed: remember the stage's game and the last game chat. */
  threadsChanged(): void;
}

/**
 * The stage's game and the last game chat, remembered as they change. Moving the stage to a game
 * loads nothing: Live keeps the game it holds (`liveProject`), paused while out of sight, so going
 * back to it finds it as it was left, and a game it does not hold waits for the person's Play.
 */
function stageFollower(threads: ThreadsStore, storage: KeyValueStorage | null): StageFollower {
  let followed: string | null = projectOf(threads.getState());
  let lastGame = threads.getState().lastGameThreadId;
  const follow = (): void => {
    const project = projectOf(threads.getState());
    if (project === followed) return;
    followed = project;
    if (project) writeText(STORAGE_KEYS.reviewProject, project, storage);
  };
  const rememberLastGame = (): void => {
    const next = threads.getState().lastGameThreadId;
    if (next === lastGame) return;
    lastGame = next;
    if (next) writeText(STORAGE_KEYS.lastGameThread, next, storage);
    else removeKey(STORAGE_KEYS.lastGameThread, storage);
  };
  return {
    threadsChanged() {
      follow();
      rememberLastGame();
    },
  };
}

/**
 * The threads a bootstrap opens on: its records and status, and nothing selected. Every launch
 * starts at home, whatever was open last; ⌘1 and the sidebar go back to it.
 */
function openedThreads(state: ThreadsState, boot: Bootstrap): ThreadsState {
  return statusBootstrapped(threadsLoaded(state, boot.threads), boot.threadStatus);
}

/** The clock and the dice a bootstrap draws an install's replay with. */
interface Chance {
  now(): number;
  random(): number;
}

/**
 * The analytics a bootstrap opens with: the build's config when this launch may offer it, the
 * profile's answer, and the end of this install's replay week. The replay is drawn once, at the
 * first launch that offers analytics (`analytics/consent.ts`).
 */
function analyticsOpening(boot: Bootstrap, firstLaunch: boolean, storage: KeyValueStorage | null, chance: Chance) {
  const analytics = boot.analytics ?? null;
  if (!analytics) return { analytics, analyticsChoice: null, replayUntil: null };
  const now = chance.now();
  const draw = replayDraw(storage, { firstLaunch, now, random: chance.random });
  return {
    analytics,
    analyticsChoice: readAnalyticsChoice(storage),
    replayUntil: replayRunning(draw, now) ? draw.until : null,
  };
}

/** (Re)load everything main knows; a newer call wins over one still in flight. */
function bootstrapper(
  api: StudioApi,
  stores: Stores,
  storage: KeyValueStorage | null,
  chance: Chance,
): () => Promise<void> {
  const { session, eventLog, library, engines, threads, plugins, agentScreens, update, agentsStart, genexReview } =
    stores;
  let generation = 0;
  return async () => {
    const version = ++generation;
    const superseded = (): boolean => version !== generation;
    session.setState((state) => bootstrapStarted(state), true);
    eventLog.unbootstrap();
    try {
      const boot = await api.bootstrap();
      if (superseded()) return;
      eventLog.bootstrap(boot);
      library.setState((state) => libraryBootstrapped(state, boot), true);
      engines.setState((state) => enginesLoaded(state, boot.engines), true);
      threads.setState((state) => openedThreads(state, boot), true);
      const welcome = shouldWelcome(boot.welcome, boot.games.length, safeStorage(storage));
      const { developer, playWebOrigin: playWeb } = boot;
      const analytics = analyticsOpening(boot, welcome, storage, chance);
      const opening = { welcome, developer, playWeb, ...analytics, launch: boot.launch ?? null };
      session.setState((state) => bootstrapReady(state, opening), true);
      void plugins.refresh();
      void plugins.refreshIndex();
      void genexReview.refresh();
      // An update downloaded before this window opened, or before a reload, still waits.
      const ready = await api.readyUpdate().catch(() => null);
      if (superseded()) return;
      update.setState((state) => updateDownloaded(state, ready), true);
      // Agents that would not start before this window opened, or before a reload, still say so.
      void agentsStart.refresh();
      const screens = await api.agentScreens().catch(() => []);
      if (superseded()) return;
      agentScreens.setState((state) => screensLoaded(state, screens), true);
    } catch (error) {
      if (superseded()) return;
      session.setState((state) => bootstrapFailed(state, error instanceof Error ? error.message : String(error)), true);
    }
  };
}

/** The events that change a store directly, beyond the reads they ask for. */
function applyUiEvent(
  {
    agentScreens,
    threads,
    layout,
    library,
    update,
    play,
    agentsStart,
    providerUsage,
    items,
    genexReview,
    previewAi,
  }: Stores,
  event: UiEvent,
): void {
  switch (event.type) {
    case UiEvent.PreviewAi:
      previewAi.heard(event.payload);
      break;
    case UiEvent.GenexReviewChanged:
      // A game's review changed: the sidebar's lines are read again.
      void genexReview.refresh();
      break;
    case UiEvent.PluginEvent:
      // The Genex plugin said something of a game (a publish went): its line may now say Public.
      if (event.payload?.id === GENEX_PLUGIN_ID) void genexReview.refresh();
      break;
    case UiEvent.ItemDrafted:
      // A new or changed item of the account's: Selling, once shown, reads it again.
      if (items.getState().selling.read !== ItemsRead.Idle) void items.readSelling();
      break;
    case UiEvent.ItemsLocal:
      // Main's record of a game's local drafts changed: a card showing one of them reads it again.
      if (Object.hasOwn(items.getState().local, event.payload.project)) void items.readLocal(event.payload.project);
      break;
    case UiEvent.ProviderUsage:
      providerUsage.setState((state) => usageReported(state, event.payload.reports), true);
      break;
    case UiEvent.PlayViewer:
      // The bar's Remix closed the viewer: the copy is made of the game it showed, as a card's is.
      if (remixClosed(play.getState().viewer, event.payload)) void play.remixViewed();
      play.setState((state) => viewerReported(state, event.payload), true);
      break;
    case UiEvent.PlayRemix:
      play.setState((state) => remixProgressed(state, event.payload), true);
      break;
    case UiEvent.PlayInstalls:
      play.setState((state) => installsReported(state, event.payload), true);
      break;
    case UiEvent.PlaySessions:
      play.setState((state) => sessionsReported(state, event.payload), true);
      break;
    case UiEvent.PreviewIdentity:
      threads.setState((state) => liveIdentified(state, event.payload), true);
      break;
    case UiEvent.PreviewFrame:
      agentScreens.setState((state) => frameReceived(state, event.payload), true);
      break;
    case UiEvent.PreviewScreen:
      if (event.payload.state === SCREEN_CLOSED)
        agentScreens.setState((state) => screenClosed(state, event.payload.handle), true);
      break;
    case UiEvent.HarnessState:
      // Only a ready harness has threads running; any other state leaves no working line.
      if (event.payload.state !== HarnessState.Ready) threads.setState((state) => harnessDown(state), true);
      break;
    case UiEvent.HarnessStatus: {
      const all = event.payload.all;
      if (all) threads.setState((state) => statusReported(state, all), true);
      break;
    }
    case UiEvent.PersonFirst:
      threads.setState((state) => personFirstReported(state, event.payload), true);
      break;
    case UiEvent.UpdateReady:
      update.setState((state) => updateDownloaded(state, event.payload), true);
      break;
    case UiEvent.HarnessStartFailed:
      agentsStart.setState((state) => agentsFailed(state, event.payload.failure), true);
      break;
    case UiEvent.StudioReady:
      agentsStart.setState(agentsStarted, true);
      break;
    case UiEvent.DelegationStarted:
    case UiEvent.DelegationFinished:
      library.setState(
        (state) =>
          delegationChanged(state, {
            started: event.type === UiEvent.DelegationStarted,
            project: event.payload?.project,
            active: event.payload?.active,
          }),
        true,
      );
      break;
  }
}

/** Read again what an event says changed. */
function refreshAfter(stores: Stores, event: UiEvent): void {
  if (event.type === UiEvent.GameChanged) {
    void stores.publication.run(() =>
      Promise.all([stores.threads.refresh(), stores.eventLog.refresh(), stores.library.refreshGames()]),
    );
    return;
  }
  const reads = uiEventReads(event);
  if (reads.threads) void stores.threads.refresh();
  if (reads.events) void stores.eventLog.refresh();
  if (reads.games) void stores.library.refreshGames();
  if (reads.engines) void stores.engines.refresh();
  if (reads.plugins) {
    void stores.plugins.refresh();
    // A plugin that was just updated is no longer one the index has a newer release for.
    void stores.plugins.refreshIndex();
  }
  if (reads.assets) stores.library.refreshAssets(reads.assets.project);
}

/**
 * Open a game's chat (made on demand by main) and put the game on the stage. `beforeOpen` runs
 * with the chat before it is selected; `open` makes the selection (at once, by default). Opening
 * a game never starts it: Live keeps the game it holds, and a game it does not hold waits for Play.
 * Opening the game Live holds while it is on the stage reloads it, as the sidebar always did; `start`
 * loads a game home just made.
 */
async function enterProject(
  ctx: StudioContext,
  name: string,
  { beforeOpen, open = (select) => select(), start = false }: OpenHooks = {},
): Promise<ConversationRecord | null> {
  const { api, stores, storage, notify } = ctx;
  const threadsNow = stores.threads.getState();
  const onStage = roomOf(threadsNow) === Room.Build && projectOf(threadsNow) === name;
  const reload = start || (onStage && threadsNow.liveProject === name);
  let record: ConversationRecord;
  try {
    record = await api.threadForGame(name);
  } catch (error) {
    notifyProblem(notify)(error);
    return null;
  }
  stores.threads.setState((state) => threadAdded(state, record), true);
  beforeOpen?.(record);
  // A game started here is Live's from now: its stage waits for the page rather than offering Play.
  if (start) stores.threads.setState((state) => liveIdentified(state, { project: name, error: null }), true);
  open(() => {
    ctx.selectThread(record.id);
    if (!isGameThread(record)) stores.threads.setState((state) => stageProjectSet(state, name), true);
  });
  writeText(STORAGE_KEYS.reviewProject, name, storage);
  if (!reload) {
    void stores.library.refreshGames();
    return record;
  }
  void api
    .loadPreview(name)
    .then((page) => {
      // Main loads nothing for a game with no kind yet, and answers no address: its page loads once it has one.
      if (page === "") stores.threads.setState((state) => liveHoldsNoPage(state, name), true);
      return stores.library.refreshGames();
    })
    .catch((error: unknown) => {
      if (start) stores.threads.setState((state) => liveHoldsNoPage(state, name), true);
      notifyProblem(notify)(error);
    });
  return record;
}

/** Untitled game: what a game is called when even naming it failed. */
const UNTITLED_GAME = t("Untitled game");
let launches = 0;

/**
 * The name for a launch's game: the model's, else Untitled game, waiting for an idea, and whether
 * the picked model is out of usage (`limited`). Never fails.
 */
async function launchName(api: StudioApi, input: LaunchInput): Promise<GameName> {
  const { engine, model } = parseModelKey(input.modelKey);
  const request = { prompt: input.text, ...(engine ? { engine } : {}), ...(model ? { model } : {}) };
  const named = await api.nameGame(request).catch(() => null);
  const limited = typeof named?.limited === "string" && named.limited.trim() ? { limited: named.limited.trim() } : {};
  const title = named?.title.trim();
  if (!title) return { title: UNTITLED_GAME, provisional: true, ...limited };
  return named?.provisional ? { title, provisional: true, ...limited } : { title, ...limited };
}

/** The new chat opens on home's model and effort, the ones its first message was written for. */
function keepComposerChoice(storage: KeyValueStorage | null, threadId: string, input: LaunchInput): void {
  const kept = safeStorage(storage);
  if (input.modelKey) rememberChatModel(kept, threadId, input.modelKey);
  if (input.effort) rememberChatEffort(kept, threadId, input.effort);
}

/** A launch that stopped, for usage analytics: the step, why, how long it had run, and main's refusal code. */
function launchStopped(ctx: StudioContext, input: LaunchInput, startedAt: number) {
  return (stage: LaunchStage, reason: LaunchFailReason, failure?: unknown): void =>
    track(
      WorkspaceEvent.GameLaunchFailed,
      launchFailedProperties({
        stage,
        reason,
        startedAt,
        at: ctx.now(),
        customLocation: Boolean(input.parent),
        failure,
      }),
    );
}

async function launchGame(ctx: StudioContext, input: LaunchInput): Promise<void> {
  const { api, stores, storage, notify } = ctx;
  const { launch } = stores;
  if (launch.getState().launch) return;
  const id = `launch-${++launches}`;
  const known = stores.library.getState().games.map((game) => game.name);
  const startedAt = ctx.now();
  const stopped = launchStopped(ctx, input, startedAt);
  launch.setState(
    (state) => launchStarted(state, { id, text: input.text, extras: input.extras, at: startedAt, known }),
    true,
  );
  const { title, provisional, limited } = await launchName(api, input);
  // The picked model cannot take the game's first turn: no game waits empty for it, and the words go back home.
  if (limited) {
    notify(MESSAGE.outOfUsage(limited), ToastTone.Error, ToastFailure.OutOfUsage);
    launch.setState((state) => launchFailed(state, id), true);
    stopped(LaunchStage.Naming, LaunchFailReason.UsageLimit);
    return;
  }
  launch.setState((state) => launchNamed(state, id, title), true);
  let made = false;
  try {
    const options = { ...(input.parent ? { parent: input.parent } : {}), ...(provisional ? { provisional } : {}) };
    const creatingAt = ctx.now();
    const game = await api.createGame(title, ...(Object.keys(options).length ? [options] : []));
    made = true;
    // The launch learns its game as the library lists it, so its placeholder row never sits
    // beside the game's own while the chat opens (a library refresh can land first).
    launch.setState((state) => launchMade(state, id, game.name), true);
    stores.library.setState((state) => gameAdded(state, game), true);
    track(
      WorkspaceEvent.GameCreated,
      gameCreatedProperties({
        from: GameCreatedFrom.Home,
        startedAt: creatingAt,
        at: ctx.now(),
        customLocation: Boolean(input.parent),
        provisional: provisional === true,
        games: stores.library.getState().games.length,
        ref: gameRef(game.name, storage),
      }),
    );
    const record = await enterProject(ctx, game.name, {
      beforeOpen: (opened) => keepComposerChoice(storage, opened.id, input),
      start: true,
    });
    if (!record) {
      launch.setState((state) => launchFailed(state, id), true);
      stopped(LaunchStage.Opening, LaunchFailReason.OpenRefused);
      return;
    }
    launch.setState((state) => launchOpened(state, id, { project: game.name, threadId: record.id }), true);
  } catch (error) {
    notifyProblem(notify)(error);
    launch.setState((state) => launchFailed(state, id), true);
    // A game made and then lost on the way to its chat failed opening; otherwise main refused making it.
    if (made) stopped(LaunchStage.Opening, LaunchFailReason.OpenRefused, error);
    else stopped(LaunchStage.Creating, LaunchFailReason.CreateRefused, error);
  }
}

/** Remove a game. True when the stage held it and home opened in its place. */
async function removeGame({ stores, storage }: StudioContext, name: string): Promise<boolean> {
  const { library, threads } = stores;
  await library.removeGame(name);
  if (readText(STORAGE_KEYS.reviewProject, storage) === name) removeKey(STORAGE_KEYS.reviewProject, storage);
  const before = threads.getState();
  if (projectOf(before) !== name) return false;
  threads.setState((state) => gameRemovedFromThreads(state, name), true);
  const after = threads.getState();
  if (after.activeThreadId && after.activeThreadId !== before.activeThreadId)
    writeText(STORAGE_KEYS.activeThread, after.activeThreadId, storage);
  return true;
}

/** Subscribe to main's events and start the poll and the bootstrap. Returns the stop. */
function startStores(
  ctx: StudioContext,
  bootstrap: () => Promise<void>,
  timers: StudioTimers,
  handle: (event: UiEvent) => void,
): () => void {
  const { api, stores, follower } = ctx;
  const unfollow = stores.threads.subscribe((state, previous) => {
    follower.threadsChanged();
    if (state.records === previous.records) return;
    const ids = new Set(state.records.filter((record) => !record.metadata?.archived).map((record) => record.id));
    for (const record of previous.records) if (!ids.has(record.id)) stores.eventLog.forgetThread(record.id);
  });
  const off = api.onEvent(handle);
  const offTerminal = api.onTerminal((event) => {
    stores.commandOutput.terminalEvent(event);
    stores.commandRuns.setState((state) => terminalChanged(state, event), true);
  });
  // Ticks before the bootstrap has set the cursor defer to one read right after it.
  const refresh = () => {
    if (!ctx.visibility.hidden()) void stores.eventLog.refresh();
  };
  const poll = timers.setInterval(refresh, EVENT_POLL_MS);
  // A release published while the studio runs is offered without a restart.
  const indexPoll = timers.setInterval(() => {
    if (!ctx.visibility.hidden()) void stores.plugins.refreshIndex();
  }, PLUGIN_INDEX_POLL_MS);
  const unwatchVisibility = ctx.visibility.subscribe(refresh);
  void bootstrap();
  return () => {
    off();
    offTerminal();
    unfollow();
    unwatchVisibility();
    timers.clearInterval(poll);
    timers.clearInterval(indexPoll);
  };
}

export function createStudio(
  api: StudioApi,
  options: {
    storage?: KeyValueStorage | null;
    timers?: StudioTimers;
    visibility?: VisibilitySource;
    now?: () => number;
    /** A draw in [0, 1): which installs record a replay. */
    random?: () => number;
  } = {},
): Studio {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const timers = options.timers ?? browserTimers;
  const visibility = options.visibility ?? browserVisibility;
  const now = options.now ?? Date.now;
  const stores = createStores(api, { storage, timers, visibility, now });
  const { session, threads, library } = stores;
  const notify: Notify = (text, tone = ToastTone.Info, code = null, channel = null) =>
    stores.toasts.notify(text, tone, code, channel);
  const selectThread = (threadId: string): void => {
    threads.setState((state) => threadSelected(state, threadId), true);
    writeText(STORAGE_KEYS.activeThread, threadId, storage);
  };
  const follower = stageFollower(threads, storage);
  const ctx: StudioContext = {
    visibility,
    now,
    api,
    stores,
    storage,
    follower,
    notify,
    selectThread,
  };
  const bootstrap = bootstrapper(api, stores, storage, { now: ctx.now, random: options.random ?? Math.random });
  const uiListeners = new Set<(event: UiEvent) => void>();
  const handleUiEvent = (event: UiEvent): void => {
    applyUiEvent(stores, event);
    refreshAfter(stores, event);
    for (const listener of uiListeners) listener(event);
  };

  return {
    api,
    ...stores,
    start: () => startStores(ctx, bootstrap, timers, handleUiEvent),
    bootstrap,
    handleUiEvent,
    onUiEvent(listener) {
      uiListeners.add(listener);
      return () => void uiListeners.delete(listener);
    },
    notify,
    selectThread,
    goHome() {
      threads.setState((state) => threadSelected(state, null), true);
    },
    finishWelcome() {
      writeText(STORAGE_KEYS.welcomed, "1", storage);
      session.setState((state) => welcomeFinished(state), true);
    },
    chooseAnalytics(choice) {
      writeAnalyticsChoice(storage, choice);
      session.setState((state) => analyticsChosen(state, choice), true);
    },
    enterProject: (name, hooks) => enterProject(ctx, name, hooks),
    renameThread(threadId, title) {
      void api
        .renameThread(threadId, title)
        .then((record) => threads.setState((state) => threadReplaced(state, record), true), notifyProblem(notify));
    },
    addGame(game) {
      library.setState((state) => gameAdded(state, game), true);
    },
    saveGame: (name, patch) => library.saveGame(name, patch),
    removeGame: (name) => removeGame(ctx, name),
    launchGame: (input) => launchGame(ctx, input),
    launchHanded(id) {
      stores.launch.setState((state) => launchHanded(state, id), true);
    },
    launchFinished(id) {
      stores.launch.setState((state) => launchFinished(state, id), true);
    },
    returnTaken() {
      stores.launch.setState((state) => returnTaken(state), true);
    },
    async send(text, sendOptions) {
      const thread = threads.getState().activeThreadId;
      await api.send(text, { ...(thread ? { thread } : {}), ...sendOptions });
      await stores.eventLog.refresh();
      void library.refreshGames();
      void threads.refresh();
    },
  };
}

let instance: Studio | null = null;
let started = false;

/** The app's one studio, over the preload's `window.studio`. */
export function studio(): Studio {
  instance ??= createStudio(window.studio);
  return instance;
}

/** Wire the app's studio once: before React mounts, so no effect ever subscribes it. */
export function startStudio(): Studio {
  const current = studio();
  if (!started) {
    started = true;
    current.start();
  }
  return current;
}
