/**
 * Where startup stands, for the window. Normally the core starts and the gate stays Ready; a
 * Windows launch opens its window first and shows the step the core is on (`starting`). When
 * the process sandbox cannot start, main holds the gate on the setup screen with the problem and
 * the step that re-runs core startup; Retry runs that step once (presses while it runs share it)
 * and the gate opens, or shows the problem the new attempt found. Any other failure is the
 * caller's: it rejects and leaves the setup state as it was. A studio that would not start holds
 * the gate on that failure (`fail`), whose Try again shows the next failure's words instead. Once
 * the studio is open, a harness that would not start leaves the gate Ready with the failure's
 * words (`agentsFailed`): the studio stays, and its Try again works the same way.
 *
 * On Windows the missing piece is a one-time install behind an administrator prompt, which Set up
 * runs (`installSandbox`); once installed it retries, and a dismissed prompt changes nothing. A
 * hold put over an open studio names its way back (`leave`): a Set up that was dismissed or failed
 * takes it, so the studio returns instead of the setup screen staying.
 */
import {
  AgentsStartStage,
  BootFailure,
  type BootFailureCode,
  BootPhase,
  type BootState,
  type SandboxProblem,
  SandboxProblemCode,
  SandboxSetupOutcome,
  type SandboxSetupResult,
  type StartFacts,
  StartPassage,
  StartStep,
} from "../shared/boot.ts";
import type { DataMoveProgress } from "../shared/data-folder.ts";
import { errorMessage } from "../shared/errors.ts";
import { t } from "../shared/i18n.ts";
import { HarnessBootStep } from "../substrate/harness-host.ts";
import { SandboxUnavailableError, sandboxStartFailureCode } from "../substrate/sandbox-unavailable.ts";

/** What installing the sandbox answered: `cancelled` when the administrator prompt was dismissed. */
export interface SandboxInstall {
  cancelled: boolean;
}

/** The way off a setup screen whose Set up did nothing: `error` is why it failed, null when it was dismissed. */
export type SetupLeave = (error: unknown) => void;

export interface BootGateOptions {
  /** Set up what `problem` needs (an administrator prompt per step); throws when a step fails. */
  installSandbox?: (problem: SandboxProblem) => Promise<SandboxInstall>;
  /** Told why a Set up failed (the install, or the startup after it), for the log. */
  setUpFailed?: (error: unknown) => void;
}

/** The boot state main answers `studio:boot` with, and the Retry behind `studio:boot.retry`. */
export interface BootGate {
  state(): BootState;
  /** The window opened before the core: it shows `step` until the gate is ready or held. */
  starting(step: StartStep): void;
  /** The starting core moved on to `step`; nothing once the gate is past starting. */
  progress(step: StartStep): void;
  /** The core started: the studio itself, with nothing left to retry. */
  ready(): void;
  /**
   * Show the setup screen for `problem`; `attempt` re-runs startup and throws while the sandbox is
   * still unavailable. With `leave`, a Set up that was dismissed (`null`) or failed (its error) calls
   * it and answers with the state it left, instead of staying on the setup screen.
   */
  hold(problem: SandboxProblem, attempt: () => Promise<void>, leave?: SetupLeave): void;
  /** Show that the studio would not start, with `error`; Try again runs `attempt`, and a failure there shows its own words. */
  fail(error: string, attempt: () => Promise<void>): void;
  /**
   * The studio is open but its agents would not start: it stays, saying so with `error` and `code`
   * (the sandbox's own when it is what stopped them); Try again runs `attempt`, and a failure there
   * shows its own words.
   */
  agentsFailed(error: string, attempt: () => Promise<void>, code?: BootFailureCode): void;
  /** Genex is moving its data before it starts again: the window shows how far. */
  moving(progress: DataMoveProgress): void;
  /**
   * A move that stopped part-way and could not be put back: the window says so with `error`, Try
   * again (which runs `attempt`, starting Genex again to carry the move on) and Quit.
   */
  moveStopped(to: string, error: string, attempt: () => Promise<void>): void;
  /**
   * The folder Genex keeps its data in is not there: the window names it, with Try again (which
   * runs `attempt`, throwing while it is still missing) and Quit.
   */
  dataMissing(dir: string, attempt: () => Promise<void>): void;
  /** A start still running at its limit shows as failed, as {@link fail}; nothing once the gate is past starting. */
  overdue(error: string, attempt: () => Promise<void>): boolean;
  /** Windows: the agents run without the sandbox's network fence from now on in this launch. */
  fenceOff(): void;
  /** Run the held attempt; the state after it. */
  retry(): Promise<BootState>;
  /** Install the sandbox, then retry; throws when there is nothing to set up or the install fails. */
  setUp(): Promise<SandboxSetupResult>;
  /** How this launch's start went until the studio first opened: the steps, the last failure, the tries. */
  started(): StartFacts;
}

/** What the setup screen shows when Set up has nothing to do. */
const MESSAGE = {
  nothingToSetUp: () => t("There is nothing to set up: the protected workspace is not waiting on an install."),
} as const;

/** The step a starting core is on once it passes each of its boot marks (`StudioCore.init`). */
const STEP_AFTER_MARK: Readonly<Record<string, StartStep>> = {
  "core:seed": StartStep.Games,
  "core:games": StartStep.Workspace,
  "core:sandbox": StartStep.Studio,
};

/** The step a starting core moved on to at boot mark `mark`, or null when that mark starts none. */
export function startStepAfter(mark: string): StartStep | null {
  return STEP_AFTER_MARK[mark] ?? null;
}

/** The stage an agents' start moves on to once it passes each of the core's boot marks (`StudioCore.start`). */
const AGENTS_STAGE_AFTER_MARK: Readonly<Record<string, AgentsStartStage>> = {
  "core:start-journal": AgentsStartStage.Sandbox,
  "core:start-sandbox": AgentsStartStage.HarnessCode,
  "core:start-code": AgentsStartStage.HarnessSpawn,
  [`core:harness-${HarnessBootStep.Spawned}`]: AgentsStartStage.HarnessReady,
  [`core:harness-${HarnessBootStep.Ready}`]: AgentsStartStage.Settle,
};

/** How far the agents' start has got, as the core's boot marks pass. */
export interface AgentsStartTracker {
  /** A boot mark the core passed; one that starts no stage leaves it. */
  mark(mark: string): void;
  /** A new start (the first, or a Try again): back to the beginning. */
  begin(): void;
  /** The stage the start is on, which is where it was when it failed. */
  readonly stage: AgentsStartStage;
}

/** Follows the core's boot marks so a start that fails can say where it was (`agents_start_failed`). */
export function agentsStartTracker(): AgentsStartTracker {
  let stage: AgentsStartStage = AgentsStartStage.Prepare;
  return {
    mark: (mark) => {
      stage = AGENTS_STAGE_AFTER_MARK[mark] ?? stage;
    },
    begin: () => {
      stage = AgentsStartStage.Prepare;
    },
    get stage() {
      return stage;
    },
  };
}

/** What a Set up runs instead of the install once one has gone through this launch. */
const ALREADY_INSTALLED = async (): Promise<SandboxInstall> => ({ cancelled: false });

/** Showing a failure whose Try again shows the next one's words: the studio's, its agents', or a missing data folder's. */
function showsFailure(state: BootState): boolean {
  return state.phase === BootPhase.Failed || state.phase === BootPhase.DataMissing || state.failure !== undefined;
}

/** Held on the problem Set up fixes: a sandbox that has not been provisioned yet. */
function waitsOnInstall(state: BootState): state is BootState & { sandbox: SandboxProblem } {
  return state.phase === BootPhase.SandboxSetup && state.sandbox?.code === SandboxProblemCode.NotProvisioned;
}

/** What a failure screen shows besides its platform and code. */
type FailureScreen = Pick<BootState, "phase" | "failure" | "move" | "dataFolder">;

/** A move to `to` that stopped part-way, for `error`. */
const stoppedMove = (to: string, error: string): FailureScreen => ({
  phase: BootPhase.Moving,
  move: { to, done: 0, total: 0 },
  failure: error,
});

/**
 * How a start goes until the studio opens: the screens a Retry or Try again left, the last failure
 * shown, and the tries. An open studio's agents (`agentsFailed`, Try again from Ready) are not its start.
 */
function startLog() {
  const passed = new Set<StartPassage>();
  let failure: BootFailureCode | null = null;
  let retries = 0;
  return {
    failed(code: BootFailureCode): void {
      failure = code;
    },
    /** An attempt runs from the screen `from` shows. */
    retried(from: BootState): void {
      if (from.phase === BootPhase.Ready) return;
      retries++;
      if (from.phase === BootPhase.SandboxSetup) passed.add(StartPassage.SandboxSetup);
      else if (showsFailure(from)) passed.add(StartPassage.FailureRetried);
    },
    facts: (): StartFacts => ({ passed: [...passed], failure, retries }),
  };
}

/**
 * What Set up reads of its gate: the state now, the retry, the held screen's way back to an open
 * studio, and where it says why it failed, when the sandbox knows (`SandboxSetupError`).
 */
interface SetUpGate {
  state(): BootState;
  retry(): Promise<BootState>;
  leave(): SetupLeave | null;
  failed(code: BootFailureCode): void;
}

/** A gate's Set up: the install behind the administrator prompt, then the gate's retry. */
function setUpRunner(options: BootGateOptions, gate: SetUpGate) {
  let installing: Promise<SandboxSetupResult> | null = null;
  // The install for this problem went through but the startup after it failed: the sandbox is
  // there, so the next Set up only starts again, without another administrator prompt. A screen
  // held later on another problem is installed for.
  let installedFor: SandboxProblem | null = null;
  // Set once Set up first runs: a window that loads again does not run it by itself again.
  let tried = false;
  // Nothing was set up: the screen's way back taken when it has one, and the state after.
  const notSetUp = (left: SetupLeave | null, error: unknown): SandboxSetupResult => {
    left?.(error);
    return { outcome: SandboxSetupOutcome.Cancelled, state: gate.state() };
  };
  const install = async (
    problem: SandboxProblem,
    run: () => Promise<SandboxInstall>,
    left: SetupLeave | null,
  ): Promise<SandboxSetupResult> => {
    const { cancelled } = await (installedFor === problem ? ALREADY_INSTALLED : run)();
    if (cancelled) return notSetUp(left, null);
    installedFor = problem;
    const after = await gate.retry();
    // Still waiting on its install after one: the next Set up installs again.
    if (waitsOnInstall(after)) installedFor = null;
    return { outcome: SandboxSetupOutcome.Installed, state: after };
  };
  const run = (): Promise<SandboxSetupResult> => {
    if (installing) return installing;
    const state = gate.state();
    const installSandbox = options.installSandbox;
    if (!installSandbox || !waitsOnInstall(state)) return Promise.reject(new Error(MESSAGE.nothingToSetUp()));
    tried = true;
    const problem = state.sandbox;
    const left = gate.leave();
    installing = install(problem, () => installSandbox(problem), left)
      .catch((error: unknown) => {
        options.setUpFailed?.(error);
        // The start's facts carry it, so analytics hears why Set up failed once the studio opens.
        const code = sandboxStartFailureCode(error);
        if (code) gate.failed(code);
        if (!left) throw error;
        return notSetUp(left, error);
      })
      .finally(() => {
        installing = null;
      });
    return installing;
  };
  return { run, tried: () => tried };
}

/** A gate for this launch's `platform`, starting Ready. */
export function createBootGate(platform: string, options: BootGateOptions = {}): BootGate {
  const ready: BootState = { platform, phase: BootPhase.Ready, sandbox: null };
  let state: BootState = ready;
  let attempt: (() => Promise<void>) | null = null;
  // Bumped by every hold: an attempt that ends on a hold of its own (a harness that would not
  // start after the sandbox did) keeps it, rather than opening the studio over it.
  let holds = 0;
  let running: Promise<BootState> | null = null;
  // The held setup screen's way back to an open studio, when it has one.
  let leave: SetupLeave | null = null;
  // Windows: the agents run without the sandbox's network fence (`fenceOff`).
  let fenceOff = false;
  const start = startLog();

  // Every screen with a Try again: its state, and the attempt the Try again runs.
  const holdOn = (next: BootState, run: () => Promise<void>, way: SetupLeave | null = null): void => {
    holds++;
    state = next;
    attempt = run;
    leave = way;
  };
  // A screen that shows a failure: its code beside what it shows, and the attempt its Try again runs.
  const failOn = (failureCode: BootFailureCode, shown: FailureScreen, run: () => Promise<void>): void => {
    start.failed(failureCode);
    holdOn({ platform, sandbox: null, ...shown, failureCode }, run);
  };

  const settle = async (run: () => Promise<void>): Promise<BootState> => {
    const held = holds;
    try {
      await run();
      if (holds === held) {
        attempt = null;
        state = ready;
      }
    } catch (error) {
      if (error instanceof SandboxUnavailableError) {
        state = { platform, phase: BootPhase.SandboxSetup, sandbox: error.problem };
      } else if (showsFailure(state)) {
        state = { ...state, failure: errorMessage(error) };
      } else {
        throw error;
      }
    }
    return state;
  };

  const retry = (): Promise<BootState> => {
    if (!attempt) return Promise.resolve(state);
    if (!running) start.retried(state);
    running ??= settle(attempt).finally(() => {
      running = null;
    });
    return running;
  };

  const setUp = setUpRunner(options, { state: () => state, retry, leave: () => leave, failed: start.failed });
  return {
    state: () => {
      const tried: Partial<BootState> = setUp.tried() ? { setupTried: true } : {};
      const fence: Partial<BootState> = fenceOff ? { networkFenceOff: true } : {};
      return { ...state, ...tried, ...fence };
    },
    fenceOff() {
      fenceOff = true;
    },
    starting(step) {
      state = { platform, phase: BootPhase.Starting, sandbox: null, step };
    },
    progress(step) {
      if (state.phase === BootPhase.Starting) state = { ...state, step };
    },
    ready() {
      attempt = null;
      state = ready;
    },
    hold: (problem, next, way) => holdOn({ platform, phase: BootPhase.SandboxSetup, sandbox: problem }, next, way),
    fail: (error, next) => failOn(BootFailure.CoreFailed, { phase: BootPhase.Failed, failure: error }, next),
    agentsFailed: (error, next, code = BootFailure.HarnessFailed) =>
      holdOn({ ...ready, failure: error, failureCode: code }, next),
    moving(progress) {
      state = { platform, phase: BootPhase.Moving, sandbox: null, move: progress };
    },
    moveStopped: (to, error, next) => failOn(BootFailure.MoveStopped, stoppedMove(to, error), next),
    dataMissing: (dir, next) =>
      failOn(BootFailure.DataMissing, { phase: BootPhase.DataMissing, dataFolder: dir }, next),
    overdue(error, next) {
      if (state.phase !== BootPhase.Starting) return false;
      failOn(BootFailure.StartOverdue, { phase: BootPhase.Failed, failure: error }, next);
      return true;
    },
    retry,
    setUp: setUp.run,
    started: () => start.facts(),
  };
}
