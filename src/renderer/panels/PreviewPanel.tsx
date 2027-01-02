import { useSharedSnapshot } from "../use-shared-snapshot.ts";
/**
 * The stage — user story 1, 2, 4.
 *
 * Two views. Live: the actual pixels come from a native `WebContentsView` that main positions
 * on top of this placeholder, so this component owns the rectangle and reports it back. When
 * nothing can run yet (no model) the stage teaches setup instead of sitting empty.
 *
 * Builds: an Autopilot run as a timeline (`RunGraph`) — every part's rounds with their stills
 * and the judges' verdicts, live. A reply about a node goes through the chat's composer
 * (`reply-about.ts`) and lands in the builders' next brief through the steering inbox. An earlier
 * build opens from its result card in the chat (`open-build.ts`); the latest is Builds' default.
 * The stage never pulls itself there: the one thing a user always wants to see is their game,
 * so Live stays until they choose otherwise, and it never changes while they watch it — a new
 * build or a changed game marks Reload instead (`stage.ts` holds the rules).
 *
 * `stage/` holds the pieces: the live page load and its probe, the native view's rectangle, the
 * build-problem strip, what waits for Live's Reload, the strip over the stage and its empty states.
 */
import { keepBuilding, keepsBuildingOn } from "../keep-building.ts";
import type { JSX, ReactNode } from "react";
import { Activity, lazy, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { mergeChatEvents } from "../../shared/chat-history.ts";
import { canBuildWith } from "../../shared/engine-descriptor.ts";
import { ObserverLive } from "../../shared/observers.ts";
import type { ConversationRecord, EventEnvelope } from "../../shared/event-log.ts";
import type { PluginInfo } from "../../shared/plugins.ts";
import type { GameKind } from "../../shared/project-facts.ts";
import {
  buildHistory,
  type HistoryEntry,
  projectBuildGraph,
  replyTarget,
  type StageLog,
  stageLogOf,
  stageRunGraph,
  workerThreadsOf,
} from "../build-progress.ts";
import { RunState } from "../../shared/run-state.ts";
import type { BesideTarget } from "../open-beside.ts";
import { OPEN_BUILD_EVENT } from "../open-build.ts";
import { replyAbout } from "../reply-about.ts";
import { type RunGraph as RunGraphModel, runBuilding, runIdOf } from "../run-graph.ts";
import { type StageWatch, StageView } from "../stage.ts";
import { threadLog } from "../state/event-log.ts";
import { useEventLog, useLaunch, useShallow, useThreads } from "../state/hooks.ts";
import { isWorkingStatus } from "../state/threads.ts";
import { studio } from "../state/studio.ts";
import type { EngineDescriptor, GameProject } from "../types.ts";
import {
  chosenLiveView,
  type LiveView,
  latestShot,
  liveViewsFor,
  picturesGraph,
  type SettledGraphs,
  settledGraphOf,
  settledKeys,
} from "../live-views.ts";
import { useStill } from "../stills.ts";
import { readText, storageKeyFor, writeText } from "../storage.ts";
import { WEB_BUILD_SHOWN_EVENT } from "../web-build-shown.ts";
import { isPlanning, runIdIn } from "../words.ts";
import { useDesignBoard } from "./design/use-design-board.ts";
import { useShopItems } from "./shop/use-shop-items.ts";
import type { DesignBoard } from "../../shared/design-board.ts";
import type { ListingRecord } from "../../shared/item-draft.ts";
import { FileViewer } from "./FileViewer.tsx";
import type { Notify } from "../state/toasts.ts";
import { RunGraph } from "./RunGraph.tsx";
import type { BuildTabs } from "./run-graph/chrome.tsx";
import type { Reply } from "./RunInspector.tsx";
import { useLiveBehind } from "./stage/live-behind.ts";
import { BuildTrouble, useBuildProblem } from "./stage/build-problem.tsx";
import { useLiveLoad, useLiveProbe, useLoadOnceStarted, useWebGamePage } from "./stage/live-load.ts";
import { useStageControls } from "./stage/live-run.ts";
import { useNativeViewBounds } from "./stage/native-bounds.ts";
import { PluginCardStage } from "./stage/PluginCardStage.tsx";
import { resolveStageView, stageFlags, stageHas } from "./stage/stage-flags.ts";
import { EmptyGame, LiveLoading, NoGame, PlanningBuild, StoppedGame } from "./stage/StageBody.tsx";
import { StageAiBar, useEditorPlayAi } from "./stage/EditorPlayAi.tsx";
import { StageStrip } from "./stage/StageStrip.tsx";
import { keptViews, type StageTabKey, tabChoice, webBuildView } from "./stage/stage-tabs.ts";
import { StillsStage } from "./stage/StillsStage.tsx";

/** Shop loads when it opens: the stage's first paint carries none of it. */
const ShopStage = lazy(() => import("./shop/ShopStage.tsx"));
/** …and so does Design. */
const DesignStage = lazy(() => import("./design/DesignStage.tsx"));
/** …and the Assets canvas, with its tabs, search and share window. */
const AssetsCanvas = lazy(() => import("./AssetsCanvas.tsx").then((stage) => ({ default: stage.AssetsCanvas })));
import { UnrealStage } from "./stage/UnrealStage.tsx";
import { firstMessageAt, type GraphProjection, planningEnded, slowGraphProperties } from "../analytics/builds-stage.ts";
import { track } from "../analytics/client.ts";
import { gameRef } from "../analytics/game-ref.ts";
import { AnalyticsEvent } from "../analytics/events.ts";
import { BuildSurface, HistoryVia, PlanningEnd } from "../analytics/events/builds.ts";
import { noteStageSwitch } from "../analytics/workspace-trackers.ts";
import { StageSwitchVia } from "../analytics/workspace-vocabulary.ts";
import type { LiveAbout } from "./stage/live-load.ts";
import { playGame } from "../game-play.ts";
import { unrealProjectOf } from "../unreal-game.ts";

const EMPTY_WORKER_EVENTS: EventEnvelope[] = [];

interface Props {
  games: GameProject[];
  /** The conversation whose builds the stage draws; its whole log is read once it is shown. */
  threadId: string | null;
  runsRoot: string | null;
  status: string;
  project: string | null;
  engines: EngineDescriptor[];
  /** `~/AI Games`, as a human reads it. */
  gamesRootLabel: string;
  /** The stage's view is App's, so the chat's morning card can put it back on Live. */
  view: StageView;
  onView: (view: StageView) => void;
  onNotice: Notify;
  /** Installed plugins — App's list, refreshed on `plugins.changed`; the toolbar and the dialog read one copy. */
  plugins: PluginInfo[];
  visible: boolean;
  sidebarOverlay: boolean;
  /** A file or image opened from the chat: a fourth tab until it is closed. */
  beside?: BesideTarget | null;
  onCloseBeside?: () => void;
}

/** The earlier build the user opened for this conversation, if any; the latest shows otherwise. */
function useHistorySelection(threadId: string | null) {
  const [historySelection, setHistorySelection] = useState<{ threadId: string | null; runId: string } | null>(null);
  const selectedRun = historySelection?.threadId === threadId ? historySelection.runId : null;
  const select = useCallback(
    (runId: string, latest: string | undefined): void =>
      setHistorySelection(runId === latest ? null : { threadId, runId }),
    [threadId],
  );
  return { selectedRun, select };
}

/** Move the stage to `view`, first naming for usage analytics what moved it. */
function viewVia(onView: (view: StageView) => void, via: StageSwitchVia, view: StageView): void {
  noteStageSwitch(via);
  onView(view);
}

/** The run a `studio:open-build` names, when it is one of this conversation's builds. */
function openedRun(event: Event, history: ReadonlyArray<{ runId: string }>): string | null {
  const runId: unknown = event instanceof CustomEvent ? event.detail?.runId : undefined;
  if (typeof runId !== "string" || !history.some((run) => run.runId === runId)) return null;
  return runId;
}

/** An earlier build opened: how far back it is, and whether it still runs. */
function noteHistoryOpened(history: readonly HistoryEntry[], runId: string, via: HistoryVia): void {
  const index = history.findIndex((run) => run.runId === runId);
  if (index < 0) return;
  track(AnalyticsEvent.BuildsHistoryOpened, {
    via,
    index_from_newest: history.length - 1 - index,
    running: history[index]?.state === RunState.Running,
  });
}

/** An earlier build opens from its result card in the chat; the latest is Builds' own default. */
function useOpenBuild(
  history: readonly HistoryEntry[],
  select: (runId: string, latest: string | undefined) => void,
  onView: (view: StageView) => void,
): void {
  const historyRef = useRef(history);
  historyRef.current = history;
  useEffect(() => {
    const open = (event: Event): void => {
      const runs = historyRef.current;
      const runId = openedRun(event, runs);
      if (!runId) return;
      noteHistoryOpened(runs, runId, HistoryVia.ChatCard);
      select(runId, runs.at(-1)?.runId);
      viewVia(onView, StageSwitchVia.OpenBuild, StageView.Builds);
    };
    window.addEventListener(OPEN_BUILD_EVENT, open);
    return () => window.removeEventListener(OPEN_BUILD_EVENT, open);
  }, [select, onView]);
}

/**
 * What sits above the stage rather than over it: a build that failed. Above, not inside: the game
 * runs in a native view that paints on top of this window, so a caption in the rectangle would be
 * behind the game.
 */
function StageBanners({ trouble }: { trouble: ReturnType<typeof useBuildProblem> }): JSX.Element | null {
  // Try again presses while this game's build stays broken.
  const attempts = useRef({ project: "", count: 0 });
  const problem = trouble.buildProblem;
  if (!problem) return null;
  const retry = (): void => {
    const seen = attempts.current;
    attempts.current = { project: problem.project, count: seen.project === problem.project ? seen.count + 1 : 1 };
    track(AnalyticsEvent.GameBuildRetryPressed, {
      attempt: attempts.current.count,
      needs_install: problem.needsInstall,
    });
    void window.studio.reloadPreview({ retry: true }).catch(() => {});
  };
  return (
    <BuildTrouble
      problem={problem}
      installing={trouble.installing}
      installLines={trouble.installLines}
      onInstall={trouble.installPackages}
      onRunScripts={trouble.runSetupScripts}
      onReload={retry}
    />
  );
}

/**
 * The records of a thread's log the stage reads (`stageLogOf`). They are picked as the log's store
 * changes, not while the stage draws: a batch that adds none of them (an agent's tool calls) keeps the
 * array, so it draws nothing here.
 */
function useStageLog(threadId: string | null): EventEnvelope[] {
  const kept = useRef<StageLog | null>(null);
  return useEventLog((state) => {
    const source = threadLog(state, threadId);
    if (kept.current?.source !== source) kept.current = stageLogOf(kept.current, source);
    return kept.current.events;
  });
}

/** The conversation's builds: its whole log and its current run's workers' logs, folded into the graph and its history. */
function useStageGraph({
  project,
  threadId,
  runsRoot,
  selectedRun,
  buildsVisible,
}: {
  project: string | null;
  threadId: string | null;
  runsRoot: string | null;
  selectedRun: string | null;
  buildsVisible: boolean;
}) {
  // The stage draws a thread's whole story, not the bounded all-threads tail: its log, and each of
  // the current run's workers' logs, are read in full once and then kept live.
  const events = useDeferredValue(useStageLog(threadId));
  useEffect(() => {
    if (threadId) return studio().eventLog.watchThread(threadId);
  }, [threadId]);
  const history = useMemo(() => buildHistory(events, threadId), [events, threadId]);
  const firstSaid = useMemo(() => firstMessageAt(events), [events]);
  const [workerRun, setWorkerRun] = useState<string | null>(null);
  const workerFields = useThreads(
    useShallow((state) =>
      workerRun ? workerThreadsOf(state.records, workerRun).flatMap((worker) => [worker.id, worker.title ?? ""]) : [],
    ),
  );
  const workers = useMemo(() => {
    const records: Array<Pick<ConversationRecord, "id" | "title">> = [];
    for (let index = 0; index < workerFields.length; index += 2) {
      const id = workerFields[index];
      const title = workerFields[index + 1];
      if (id !== undefined) records.push({ id, title });
    }
    return records;
  }, [workerFields]);
  const workerLogs = useEventLog(
    useShallow((s) => (buildsVisible ? workers.map((worker) => threadLog(s, worker.id)) : [])),
  );
  const workerEvents = useMemo(
    () => (buildsVisible ? mergeChatEvents(...workerLogs) : EMPTY_WORKER_EVENTS),
    [workerLogs, buildsVisible],
  );
  const projection = useMemo(() => {
    if (!project) return null;
    const started = performance.now();
    const log = mergeChatEvents(workerEvents, events);
    const value = projectBuildGraph(log, threadId, workers, runsRoot, selectedRun, { includeWorkers: buildsVisible });
    const measure = { ms: performance.now() - started, events: log.length, parts: value?.facets.length ?? 0 };
    return { value, measure: { ...measure, buildsShown: buildsVisible } };
  }, [events, workerEvents, threadId, workers, runsRoot, project, selectedRun, buildsVisible]);
  useSlowGraphNote(projection?.measure ?? null);
  const graph = useSharedSnapshot(projection?.value ?? null);
  // The run's workers write their own threads; the graph reads each one's whole log. A chat turn's
  // workers are pool sessions with no threads named after a run.
  const shownRunId = graph ? runIdOf(graph) : null;
  useEffect(() => {
    setWorkerRun(shownRunId);
  }, [shownRunId]);
  // The run Live answers to: the shown graph's, or (a chat turn's shown) the newest run's.
  const runGraph = useMemo(
    () => stageRunGraph(events, threadId, runsRoot, graph, history),
    [events, threadId, runsRoot, graph, history],
  );
  useEffect(() => {
    if (!buildsVisible) return;
    const release = workers.map((worker) => studio().eventLog.watchThread(worker.id));
    return () => {
      for (const stop of release) stop();
    };
  }, [workers, buildsVisible]);
  // An earlier run's graph, for Live's pictures when the stage's run took none yet: a finished run is
  // projected once per thread, not again with every batch of its log.
  const settled = useRef<{ key: string; graphs: SettledGraphs }>({ key: "", graphs: new Map() });
  const earlierGraph = useMemo(() => {
    const key = `${threadId}\n${runsRoot}`;
    if (settled.current.key !== key) settled.current = { key, graphs: new Map() };
    return settledGraphOf(
      settled.current.graphs,
      (runId: string) => projectBuildGraph(events, threadId, [], runsRoot, runId, { includeWorkers: false }),
      settledKeys(events, history),
    );
  }, [events, threadId, runsRoot, history]);
  return { history, graph, runGraph, earlierGraph, firstSaid };
}

/** When a slow projection of the stage's graph was last sent, across stages: at most one in a while. */
let slowGraphSentAt: number | null = null;

/** Send a projection of the stage's graph that blocked the window, with its size (`slowGraphProperties`). */
function useSlowGraphNote(projection: GraphProjection | null): void {
  useEffect(() => {
    if (!projection) return;
    const now = Date.now();
    const properties = slowGraphProperties(projection, now, slowGraphSentAt);
    if (!properties) return;
    slowGraphSentAt = now;
    track(AnalyticsEvent.BuildsGraphSlow, properties);
  }, [projection]);
}

/**
 * The run the stage draws: the conversation's build history, the one opened from it (the latest
 * by default), its graph, and whether a new run is still being planned. `tabs` are the history as
 * the Builds bar's tabs: each opens its build, the newest goes back to the latest.
 */
function useStageRun({
  project,
  threadId,
  runsRoot,
  status,
  onView,
  buildsVisible,
}: {
  project: string | null;
  threadId: string | null;
  runsRoot: string | null;
  status: string;
  onView: (view: StageView) => void;
  buildsVisible: boolean;
}) {
  const { selectedRun, select } = useHistorySelection(threadId);
  const { history, graph, runGraph, earlierGraph, firstSaid } = useStageGraph({
    project,
    threadId,
    runsRoot,
    selectedRun,
    buildsVisible,
  });
  useOpenBuild(history, select, onView);
  const latestRun = history.at(-1)?.runId;
  const historyIndex = history.findIndex((run) => run.runId === (selectedRun ?? latestRun));
  const planningRun = isPlanning(status) ? runIdIn(status) : null;
  const planning = Boolean(!selectedRun && planningRun && planningRun !== graph?.runId);
  const shownRun = history[historyIndex];
  const tabs = useMemo(
    () => ({
      builds: history,
      open: shownRun?.runId ?? null,
      onOpen: (runId: string) => {
        noteHistoryOpened(history, runId, HistoryVia.Tab);
        select(runId, latestRun);
      },
    }),
    [history, shownRun, select, latestRun],
  );
  return { selectedRun, history, graph, runGraph, planning, tabs, earlierGraph, firstSaid };
}

/** The run whose pictures Live's own view shows (`picturesGraph`): the stage's run, else the newest earlier one with some. */
function useLivePictures(
  run: Pick<ReturnType<typeof useStageRun>, "runGraph" | "history" | "earlierGraph">,
  liveView: LiveView,
  wanted: boolean,
): RunGraphModel | null {
  const { runGraph, history, earlierGraph } = run;
  return useMemo(() => {
    if (!wanted) return runGraph;
    const runs = history.filter((entry) => entry.chat !== true).map((entry) => entry.runId);
    return picturesGraph(runGraph, runs, earlierGraph, liveView);
  }, [wanted, runGraph, history, earlierGraph, liveView]);
}

/**
 * A game with nothing to show whose chat is working on it (or that home is still launching) is
 * having its first plan written. A game launched from home writes from when its message was sent.
 * Its end is counted (`usePlanningEnded`).
 */
function useFirstPlan(project: string | null, status: string, graph: RunGraphModel | null): { since?: number } | null {
  const launching = useLaunch((s) => s.launch?.project === project);
  const launched = useLaunch((s) => s.planning);
  const building = isWorkingStatus(status) || launching;
  const since = launched?.project === project ? launched.at : undefined;
  const planning = Boolean(project && building && !runBuilding(graph));
  const firstPlan = useMemo(() => {
    if (!planning) return null;
    return since === undefined ? {} : { since };
  }, [planning, since]);
  usePlanningEnded(project, firstPlan, graph);
  return firstPlan;
}

/** What ended a first plan's wait: another game on the stage, else a run building or the chat done without one. */
function planningEndOf(sameGame: boolean, building: boolean): PlanningEnd {
  if (!sameGame) return PlanningEnd.LeftGame;
  return building ? PlanningEnd.RunStarted : PlanningEnd.TurnEnded;
}

/**
 * The first plan's wait, once it ends: a run started, the chat stopped without one, or the person
 * left the game while it planned. A wait that began before this stage counts from its own start.
 */
function usePlanningEnded(
  project: string | null,
  firstPlan: { since?: number } | null,
  graph: RunGraphModel | null,
): void {
  const wait = useRef<{ project: string; since: number; fromHome: boolean; gameRef: string | null } | null>(null);
  const building = runBuilding(graph);
  useEffect(() => {
    const open = wait.current;
    const sameGame = open?.project === project;
    const over = !sameGame || !firstPlan;
    if (open && over) {
      wait.current = null;
      track(AnalyticsEvent.BuildPlanningEnded, planningEnded(open, planningEndOf(sameGame, building), Date.now()));
    }
    if (!firstPlan || !project || wait.current) return;
    const since = firstPlan.since ?? Date.now();
    wait.current = { project, since, fromHome: firstPlan.since !== undefined, gameRef: gameRef(project) };
  }, [project, firstPlan, building]);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // StrictMode's development remount follows at once: only a stage that stays gone ends the wait.
      queueMicrotask(() => {
        const open = wait.current;
        if (mounted.current || !open) return;
        wait.current = null;
        track(AnalyticsEvent.BuildPlanningEnded, planningEnded(open, PlanningEnd.LeftGame, Date.now()));
      });
    };
  }, []);
}

/** What Live's wait needs to know of the game: when it was made, and when its chat's first message went. */
function useLiveAbout(game: GameProject | null, firstSaid: number | null) {
  const about = useRef<LiveAbout | null>(null);
  about.current = { createdAt: game?.createdAt ?? null, firstMessageAt: firstSaid };
  return about;
}

/**
 * Follow up in chat about a node of this run: the composer takes a chip naming it; none without a
 * chat, and none on a chat turn's graph, whose workers take no notes through a run's inbox.
 */
function replyFor(threadId: string | null, graph: RunGraphModel): ((reply: Reply) => void) | null {
  const target = replyTarget(graph);
  if (!threadId || !target) return null;
  return (reply) => replyAbout({ threadId, ...target, ...reply });
}

/**
 * Live with no game to show: the Planner while the first plan is written (one Planner from the
 * first frame the game loads to its first picture, never drawn twice), else the loader or the
 * empty game.
 */
function LiveStates({
  view,
  runGraph,
  project,
  onWatch,
  onPlay,
  onResume,
}: {
  view: StageContentsView;
  /** the run Live answers to: a run building fills an empty or stopped stage */
  runGraph: RunGraphModel | null;
  project: string | null;
  onWatch: () => void;
  onPlay: (head: string, surface: BuildSurface) => Promise<void>;
  onResume: () => void;
}): JSX.Element | null {
  const { firstPlan, liveLoading, showEmpty, gameStopped, gameIdle, loader } = view;
  if (firstPlan && (liveLoading || showEmpty)) return <PlanningBuild {...firstPlan} />;
  if (loader.shown) return <LiveLoading leaving={loader.leaving} />;
  // A load still inside its first moments shows the bare stage: most finish before a loader would.
  if (liveLoading) return null;
  if (gameStopped || gameIdle)
    return (
      <StoppedGame
        graph={runGraph}
        project={project}
        idle={gameIdle}
        onWatch={onWatch}
        onPlay={onPlay}
        onResume={onResume}
      />
    );
  if (showEmpty) return <EmptyGame graph={runGraph} project={project} onWatch={onWatch} onPlay={onPlay} />;
  return null;
}

/** What the stage shows over (or instead of) the running game, and why. */
interface StageContentsView {
  stageView: StageView;
  planning: boolean;
  showEmpty: boolean;
  liveLoading: boolean;
  gameStopped: boolean;
  /** The game was opened and waits for Play: Live holds another game's page, or none. */
  gameIdle: boolean;
  /** The loader over a load: drawn, or fading out before the game is uncovered. */
  loader: { shown: boolean; leaving: boolean };
  /** The game's first plan is being written: the Planner writes it (from `since`) until there is a game. */
  firstPlan: { since?: number } | null;
}

/** What the stage views that load when they open show. */
interface StageBoards {
  /** The game's store items, which Shop shows. */
  shop: readonly ListingRecord[];
  /** The game's design board, which Design hangs. */
  design: DesignBoard;
}

/** No stage view kept yet. */
const NO_KEPT_VIEWS: readonly StageView[] = [];

/**
 * The panels this game's stage has shown (`keptViews`): each stays mounted from its first showing,
 * so switching back to it draws at once. Another game starts with none.
 */
function useKeptViews(project: string | null, shown: StageView): readonly StageView[] {
  const [kept, setKept] = useState({ project, views: NO_KEPT_VIEWS });
  const sameGame = kept.project === project;
  const views = keptViews(sameGame ? kept.views : NO_KEPT_VIEWS, shown);
  // Adjusted while rendering, so a panel opened now draws in this same pass.
  if (!sameGame || views !== kept.views) setKept({ project, views });
  return views;
}

/**
 * A kept stage panel: on show, or hidden with its effects stopped (no timers, listeners or
 * keys taken) while another view is up, its drawing and state kept for when it comes back.
 */
function Kept({ shown, children }: { shown: boolean; children: ReactNode }): JSX.Element {
  return (
    <Activity mode={shown ? "visible" : "hidden"}>
      <Suspense fallback={null}>{children}</Suspense>
    </Activity>
  );
}

/** The stage views that load when they open, kept once opened: Design's wall and Shop's tiles. */
function LazyStage({
  view,
  kept,
  project,
  boards,
}: {
  view: StageView;
  kept: readonly StageView[];
  project: string;
  boards: StageBoards;
}): JSX.Element {
  return (
    <>
      {kept.includes(StageView.Design) ? (
        <Kept shown={view === StageView.Design}>
          <DesignStage project={project} board={boards.design} />
        </Kept>
      ) : null}
      {kept.includes(StageView.Shop) ? (
        <Kept shown={view === StageView.Shop}>
          <ShopStage project={project} items={boards.shop} />
        </Kept>
      ) : null}
    </>
  );
}

/** What fills the stage's rectangle over (or instead of) the running game. */
function StageContents({
  project,
  threadId,
  graph,
  runGraph,
  view,
  showSetup,
  beside,
  tabs,
  boards,
  onView,
  onNotice,
  onPlayBuild,
  onPlayGame,
  onResume,
  onCloseBeside,
}: {
  project: string | null;
  threadId: string | null;
  graph: RunGraphModel | null;
  /** What the views that load when they open show: the game's design board and its store items. */
  boards: StageBoards;
  /** the run Live answers to (`stageRunGraph`) */
  runGraph: RunGraphModel | null;
  view: StageContentsView;
  showSetup: boolean;
  beside: BesideTarget | null;
  /** The chat's builds as the Builds bar's tabs, and the one on show. */
  tabs: BuildTabs;
  onView: (view: StageView) => void;
  onNotice: Notify;
  /** Swap a build of this run into Live, as the user asked. */
  onPlayBuild: (head: string, surface: BuildSurface) => Promise<void>;
  /** A game that plays as its own app: Builds' Play starts it (`game-play.ts`) instead of showing Live. */
  onPlayGame: (() => Promise<void>) | null;
  /** Play the stopped game again, or start one that waits for Play. */
  onResume: () => void;
  onCloseBeside?: () => void;
}): JSX.Element {
  const { stageView, planning } = view;
  // An asset a build's node pointed at, which Assets shows first.
  const [focusedAsset, setFocusedAsset] = useState<string | null>(null);
  const buildsOpen = stageView === StageView.Builds;
  const showLive = useCallback(() => viewVia(onView, StageSwitchVia.OpenBuild, StageView.Live), [onView]);
  const showAsset = useCallback(
    (id: string) => {
      setFocusedAsset(id);
      viewVia(onView, StageSwitchVia.AssetFocus, StageView.Assets);
    },
    [onView],
  );
  const reply = useMemo(() => (graph ? replyFor(threadId, graph) : null), [threadId, graph]);
  const kept = useKeptViews(project, stageView);
  // Builds shows the plan while the run is still planning, and the run's graph after.
  const graphKept = kept.includes(StageView.Builds) && !planning ? graph : null;
  return (
    <>
      {!project ? <NoGame showSetup={showSetup} /> : null}
      <LiveStates
        view={view}
        runGraph={runGraph}
        project={project}
        onWatch={() => viewVia(onView, StageSwitchVia.OpenBuild, StageView.Builds)}
        onPlay={onPlayBuild}
        onResume={onResume}
      />
      {buildsOpen && planning ? <PlanningBuild /> : null}
      {graphKept ? (
        <Kept shown={buildsOpen}>
          <RunGraph
            graph={graphKept}
            project={project}
            onShowLive={showLive}
            onPlayGame={onPlayGame}
            onShowAsset={showAsset}
            onReply={reply}
            onKeepBuilding={
              threadId && keepsBuildingOn(tabs.builds, graphKept.runId)
                ? (notDone) => keepBuilding({ threadId, notDone, surface: BuildSurface.BuildsCard })
                : null
            }
            tabs={tabs}
            onNotice={onNotice}
          />
        </Kept>
      ) : null}
      {kept.includes(StageView.Assets) && project ? (
        <Kept shown={stageView === StageView.Assets}>
          <AssetsCanvas focusJob={focusedAsset} project={project} onNotice={onNotice} />
        </Kept>
      ) : null}
      {project ? <LazyStage view={stageView} kept={kept} project={project} boards={boards} /> : null}
      {stageView === StageView.File && beside ? (
        <FileViewer threadId={threadId} target={beside} onClose={() => onCloseBeside?.()} onNotice={onNotice} />
      ) : null}
    </>
  );
}

/**
 * The Live view chosen for each game whose folder has more than one, as its observer key: kept in
 * memory for this launch (so a choice holds where storage is unavailable) and remembered per game.
 */
function useChosenLiveViews(project: string | null) {
  const [picks, setPicks] = useState<ReadonlyMap<string, string>>(() => new Map());
  const remember = useCallback((game: string, key: string): void => {
    writeText(storageKeyFor.liveView(game), key);
    setPicks((before) => new Map(before).set(game, key));
  }, []);
  const remembered = useMemo(
    () => (project ? (picks.get(project) ?? readText(storageKeyFor.liveView(project))) : null),
    [project, picks],
  );
  return { remembered, remember };
}

/** Live's views of the game, picked by its folder's facts (`live-views.ts`), the one shown, and whether it is the web preview. */
function useLiveView(
  game: GameProject | null,
  plugins: PluginInfo[],
  remembered: string | null,
): { views: LiveView[]; liveView: LiveView; preview: boolean } {
  return useMemo(() => {
    const views = liveViewsFor(game, plugins);
    const liveView = chosenLiveView(views, remembered);
    return { views, liveView, preview: liveView.live === ObserverLive.Preview };
  }, [game, plugins, remembered]);
}

/** A web build put on the stage (`web-build-shown.ts`) brings the game's Web game view forward when its folder has more than one. */
function useWebBuildShown(
  project: string | null,
  views: readonly LiveView[],
  remember: (game: string, key: string) => void,
): void {
  const now = useRef({ project, views });
  now.current = { project, views };
  useEffect(() => {
    const shown = (event: Event): void => {
      const game: unknown = event instanceof CustomEvent ? event.detail?.project : undefined;
      const web = webBuildView(game, now.current.project, now.current.views);
      if (web && typeof game === "string") remember(game, web);
    };
    window.addEventListener(WEB_BUILD_SHOWN_EVENT, shown);
    return () => window.removeEventListener(WEB_BUILD_SHOWN_EVENT, shown);
  }, [remember]);
}

/** Live's views of the game on the stage, the one shown, and a tab press: a Live tab remembers its view for the game, then shows Live. */
function useLiveTabs(
  project: string | null,
  game: GameProject | null,
  plugins: PluginInfo[],
  onView: (view: StageView) => void,
) {
  const { remembered, remember } = useChosenLiveViews(project);
  const { views, liveView, preview } = useLiveView(game, plugins, remembered);
  useWebBuildShown(project, views, remember);
  // Whichever stage tab is open: a play in the Unreal editor is answered from Live's helper meanwhile.
  useEditorPlayAi(project, liveView.live === ObserverLive.UnrealCard);
  const chooseTab = useCallback(
    (key: StageTabKey) => {
      const choice = tabChoice(key, views);
      if (!choice) return;
      if ("live" in choice && choice.live && project) remember(project, choice.live);
      viewVia(onView, StageSwitchVia.Tab, choice.view);
    },
    [views, project, remember, onView],
  );
  return { views, liveView, preview, chooseTab };
}

/** The Unreal card's latest shot, read once the card is on the stage: the observer's newest capture, else the newest save point's still. */
function UnrealCardStage({
  game,
  observer,
  runGraph,
  plugins,
  onNotice,
}: {
  game: GameProject;
  observer: string | null;
  runGraph: RunGraphModel | null;
  plugins: PluginInfo[];
  onNotice: Notify;
}): JSX.Element {
  const shotFile = observer ? latestShot(runGraph, observer) : null;
  const shot = useStill(shotFile ? { run: shotFile } : null);
  return <UnrealStage game={game} plugins={plugins} shot={shot} onNotice={onNotice} />;
}

/** A plugin's card, with its observer's latest shot once the card is on the stage (as the Unreal card reads its own). */
function PluginCardWithShot({
  game,
  observer,
  runGraph,
  plugins,
  onNotice,
}: {
  game: GameProject;
  observer: string | null;
  runGraph: RunGraphModel | null;
  plugins: PluginInfo[];
  onNotice: Notify;
}): JSX.Element {
  const shotFile = observer ? latestShot(runGraph, observer) : null;
  const shot = useStill(shotFile ? { run: shotFile } : null);
  return <PluginCardStage game={game} observer={observer} plugins={plugins} shot={shot} onNotice={onNotice} />;
}

/** Live's view when it is not the web preview: the Unreal card, a plugin's card, or the latest pictures of a folder no observer draws. */
function OwnLiveView({
  game,
  on,
  view,
  run,
  plugins,
  onNotice,
}: {
  game: GameProject | null;
  on: { cardOnStage: boolean; pluginCardOnStage: boolean; stillsOnStage: boolean };
  view: LiveView;
  /** the stage's run, whose pictures (or an earlier run's) Live shows */
  run: Pick<ReturnType<typeof useStageRun>, "runGraph" | "history" | "earlierGraph">;
  plugins: PluginInfo[];
  onNotice: Notify;
}): JSX.Element | null {
  const graph = useLivePictures(run, view, [on.cardOnStage, on.pluginCardOnStage, on.stillsOnStage].some(Boolean));
  if (!game) return null;
  if (on.cardOnStage)
    return (
      <UnrealCardStage game={game} observer={view.observer} runGraph={graph} plugins={plugins} onNotice={onNotice} />
    );
  if (on.pluginCardOnStage)
    return (
      <PluginCardWithShot game={game} observer={view.observer} runGraph={graph} plugins={plugins} onNotice={onNotice} />
    );
  if (on.stillsOnStage) return <StillsStage title={game.title} graph={graph} observer={view.observer} />;
  return null;
}

/**
 * The stage's run and what it shows. The tab answers the click at once (`pressedView`); the stage
 * under it (a large build graph mounts for hundreds of milliseconds) follows in a render React may
 * interrupt.
 */
function useStageSurface({
  view,
  visible,
  stage,
  beside,
  liveView,
  pending,
  live,
}: {
  view: StageView;
  visible: boolean;
  /** The stage's run inputs, and the game on the stage as the studio describes it. */
  stage: Omit<Parameters<typeof useStageRun>[0], "buildsVisible"> & { game: GameKind | null };
  beside: BesideTarget | null;
  liveView: ObserverLive;
  pending: boolean;
  live: ReturnType<typeof useLiveLoad>;
}) {
  const shownView = useDeferredValue(view);
  const { game, ...runStage } = stage;
  const run = useStageRun({ ...runStage, buildsVisible: visible && shownView === StageView.Builds });
  const { graph, planning } = run;
  const { project } = stage;
  const shop = useShopItems(project);
  const sells = shop.length > 0;
  const flags = stageFlags({ view: shownView, beside, graph, planning, project, liveView, pending, live, shop: sells });
  useWebGamePage({ project, game, onWebGame: visible && flags.previewOnStage }, live);
  const has = stageHas({ beside, graph, planning, project, shop: sells });
  const design = useDesignBoard(project, visible && flags.designOpen);
  return { run, flags, pressedView: resolveStageView(view, has), shop, design };
}

/** A game that plays as its own app (an Unreal game): its Play, in Builds and on Live, starts that app. */
function appPlay(project: string | null, loaded: GameProject | null, onNotice: Notify): (() => Promise<void>) | null {
  return project && unrealProjectOf(loaded) ? () => playGame(project, onNotice) : null;
}

export function PreviewPanel({
  games,
  project,
  engines,
  view,
  onView,
  onNotice,
  threadId,
  runsRoot,
  status,
  plugins,
  visible,
  sidebarOverlay,
  beside = null,
  onCloseBeside,
}: Props): JSX.Element {
  /** The game on the stage, as the studio describes it — its title, its folder, its shape. */
  const loaded = useMemo(() => games.find((game) => game.name === project) ?? null, [games, project]);
  const { views, liveView, preview, chooseTab } = useLiveTabs(project, loaded, plugins, onView);
  const slot = useRef<HTMLDivElement>(null);
  const holds = useThreads((s) => project !== null && s.liveProject === project);
  const live = useLiveLoad(project, holds);
  const pending = useLoadOnceStarted({ project, game: loaded, noPage: !preview }, live.loadLive);
  const { run, flags, pressedView, shop, design } = useStageSurface({
    view,
    visible,
    stage: { project, threadId, runsRoot, status, onView, game: loaded },
    beside,
    liveView: liveView.live,
    pending,
    live,
  });
  const { selectedRun, history, graph, runGraph, planning } = run;
  const { stageView, showEmpty, liveLoading, previewOnStage } = flags;
  /** A plugin's toolbar button has its panel up over the stage. */
  const [toolbarOpen, setToolbarOpen] = useState(false);
  // Only the web preview is a game to watch or a page to probe; beside any other view, what waits goes in.
  const watch: StageWatch = { view: stageView, visible, showEmpty, preview };
  const firstPlan = useFirstPlan(project, status, runGraph);
  const shown = { onLive: previewOnStage && visible, loading: liveLoading, empty: showEmpty, pending };
  const controls = useStageControls(project, live, { ...shown, firstPlan: Boolean(firstPlan) }, onNotice);
  const cover = { ...flags, liveLoading: controls.loader.covering, project, visible, sidebarOverlay, toolbarOpen };
  useNativeViewBounds(slot, cover);
  const trouble = useBuildProblem(project, live.loadLive, onNotice);
  const about = useLiveAbout(loaded, run.firstSaid);
  useLiveProbe({ project: preview ? project : null, stageView, live, buildProblemRef: trouble.buildProblemRef, about });
  const { shownBuild, behind, showBuild, reload } = useLiveBehind({
    project,
    threadId,
    graph: runGraph,
    selectedRun,
    ...watch,
    stopped: flags.stopped,
    loadLive: live.loadLive,
    onView,
    onNotice,
  });
  const playsApp = appPlay(project, loaded, onNotice);

  return (
    <div
      data-stage-view={stageView}
      data-shown-build={shownBuild?.head ?? ""}
      data-selected-run={selectedRun ?? graph?.runId ?? history.at(-1)?.runId ?? ""}
      className="column flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <StageStrip
        loaded={loaded}
        project={project}
        hasBuilds={Boolean(graph || planning)}
        buildsLive={Boolean(graph?.active || planning)}
        hasShop={shop.length > 0}
        designNew={design.isNew}
        beside={beside}
        stageView={pressedView}
        live={{ views, shown: liveView }}
        onTab={chooseTab}
        behind={behind}
        onReload={live.idle ? controls.run.toggle : reload}
        controls={{ ...controls, playGame: playsApp }}
        emptyGame={flags.emptyScene}
        livePreview={Boolean(project) && preview}
        plugins={plugins}
        onNotice={onNotice}
        onToolbarOpen={setToolbarOpen}
      />

      {previewOnStage ? <StageBanners trouble={trouble} /> : null}
      <StageAiBar project={project} on={flags} />
      <div className="relative min-h-0 flex-1 overflow-hidden bg-base">
        <div ref={slot} data-preview-slot className="absolute inset-0" />
        <StageContents
          project={project}
          threadId={threadId}
          graph={graph}
          runGraph={runGraph}
          view={{ ...flags, planning, loader: controls.loader, firstPlan }}
          showSetup={!project && !engines.some(canBuildWith)}
          beside={beside}
          tabs={run.tabs}
          boards={{ shop, design: design.board }}
          onView={onView}
          onNotice={onNotice}
          onPlayBuild={showBuild}
          onPlayGame={playsApp}
          onResume={controls.run.toggle}
          onCloseBeside={onCloseBeside}
        />
        <OwnLiveView game={loaded} on={flags} view={liveView} run={run} plugins={plugins} onNotice={onNotice} />
      </div>
    </div>
  );
}
