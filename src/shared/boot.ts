/**
 * How the window starts: which operating system it runs on (the renderer lays out its window
 * chrome by it) and whether startup is complete or waiting on the protected workspace, the
 * process sandbox every agent runs in. Browser-safe: main answers `StudioApi.bootState` with it.
 */
import type { DataMoveProgress } from "./data-folder.ts";

/** The operating systems Studio builds for, in Node's `process.platform` spelling. */
export const StudioPlatform = {
  Mac: "darwin",
  Windows: "win32",
  Linux: "linux",
} as const;
export type StudioPlatform = (typeof StudioPlatform)[keyof typeof StudioPlatform];

/** Where startup stands, as the window shows it. */
export const BootPhase = {
  /** The core started: the studio itself is on screen. */
  Ready: "ready",
  /** The sandbox cannot start: the window shows how to set it up, and Retry. */
  SandboxSetup: "sandbox-setup",
  /** Windows: the core is starting, and the window says which step it is on. */
  Starting: "starting",
  /** The studio's harness would not start: the window says so, with Try again, a report and Quit. */
  Failed: "failed",
  /** Genex is moving its data to the folder chosen in Settings → Storage, then starts again. */
  Moving: "moving",
  /** The folder Genex keeps its data in is not there (its drive is unplugged): Try again or Quit. */
  DataMissing: "data-missing",
} as const;
export type BootPhase = (typeof BootPhase)[keyof typeof BootPhase];

/** What a starting core is doing, as the window's status line says it. */
export const StartStep = {
  /** Reading the settings and preparing the agents' own workspace (a first start commits it). */
  Agents: "agents",
  /** Reading the event log and the games. */
  Games: "games",
  /** Starting the protected workspace: on Windows the slow step, with its network check. */
  Workspace: "workspace",
  /** Plugins, jobs and the engines, then the window opens on the studio. */
  Studio: "studio",
} as const;
export type StartStep = (typeof StartStep)[keyof typeof StartStep];

/**
 * Where an open studio's agents' start was when it failed (`agents_start_failed`'s `stage`), read
 * from the core's boot marks (`main/boot-gate.ts`, `agentsStartTracker`).
 */
export const AgentsStartStage = {
  /** Snapshots, repairs of interrupted work and the update journal, before the sandbox. */
  Prepare: "prepare",
  /** The sandbox's start: on Windows the sandbox user's grants and its network check. */
  Sandbox: "sandbox",
  /** The harness's code: its layout moved, or the self about to boot read. */
  HarnessCode: "harness_code",
  /** Starting the harness's process. */
  HarnessSpawn: "harness_spawn",
  /** The harness's process is running, and Genex waits for it to report ready. */
  HarnessReady: "harness_ready",
  /** The harness came up; the self-updates the last session left are being closed. */
  Settle: "settle",
} as const;
export type AgentsStartStage = (typeof AgentsStartStage)[keyof typeof AgentsStartStage];

/** Why the sandbox cannot start. */
export const SandboxProblemCode = {
  /** Linux: bubblewrap, socat or ripgrep is not installed. */
  MissingTools: "missing-tools",
  /** An operating system (or WSL 1) sandbox-runtime cannot contain processes on. */
  UnsupportedPlatform: "unsupported-platform",
  /** Windows: the sandbox user and its network filter have not been installed yet. */
  NotProvisioned: "not-provisioned",
  /** Windows: Git for Windows is not installed, so there is no Git Bash to run commands in. */
  GitMissing: "git-missing",
  /**
   * Linux: the tools are installed but the sandbox cannot start a process, most often because the
   * system lets only programs an AppArmor profile allows create user namespaces (Ubuntu 24.04 and
   * the distributions built on it).
   */
  IsolationBlocked: "isolation-blocked",
} as const;
export type SandboxProblemCode = (typeof SandboxProblemCode)[keyof typeof SandboxProblemCode];

/** Why a sandboxed command could not start, when the sandbox itself is set up (`SandboxLaunchError`). */
export const SandboxLaunchCode = {
  /** Windows: the command line would pass CreateProcess's 32,767-character limit. */
  ArgvTooLong: "argv-too-long",
  /** Windows: srt-win did not answer in time (its ACL calls block for up to a minute). */
  SrtWinTimeout: "srt-win-timeout",
  /** Windows: the working folder is on a mapped or network drive, which the sandbox user cannot see. */
  NetworkDrive: "network-drive",
  /** Windows: a run asked to write or read a folder outside the session's grants. */
  NotGranted: "not-granted",
  /**
   * Windows: a run works in or writes to a folder Windows refused the sandbox's write grant on
   * (the person may not change its permissions), which the session left out to start the rest.
   */
  WriteRefused: "write-refused",
  /**
   * Windows: Windows refused, as ERROR_ACCESS_DENIED, an entry Genex must set for the sandbox user
   * on a folder of its own or a deny that keeps it out of one in Genex's data (the person may not
   * change that folder's permissions: another account owns it, as one of Genex's data moved onto
   * another drive). A deny on the person's own private data is {@link DenyRefused}.
   */
  OwnEntryRefused: "own-entry-refused",
  /**
   * Windows: Windows refused, as ERROR_ACCESS_DENIED, a deny that keeps the sandbox user out of the
   * person's own private data outside Genex's (a browser's profile, a sign-in store), and the
   * sandbox user could still open something there. A security program that guards browser data
   * can do this; taking the folder over is never the way out.
   */
  DenyRefused: "deny-refused",
  /** Windows: every port of srt-win's proxy range is reserved by Windows or held by another program. */
  ProxyPortsRefused: "proxy-ports-refused",
  /** Windows: Windows kept refusing to start srt-win as the sandbox user, after Genex tried again. */
  SandboxUserRefused: "sandbox-user-refused",
  /**
   * Windows: a policy still refuses the sandbox user's sign-in ("Allow log on locally") after Set
   * up gave it that right, so only the PC's administrator or its security program can lift it.
   */
  LogonRightRefused: "logon-right-refused",
} as const;
export type SandboxLaunchCode = (typeof SandboxLaunchCode)[keyof typeof SandboxLaunchCode];

/** Why Set up of the protected workspace failed, where Genex knows (`SandboxSetupError`). */
export const SandboxSetupFailure = {
  /**
   * Windows: Windows refused to create the local account sandboxed commands run as (srt-win's
   * `NetUserAdd` failed): a security program, a device-management policy or a password policy.
   */
  UserNotCreated: "sandbox-user-not-created",
  /**
   * Windows: the account was made, but Windows refused to hide it from the sign-in screen (srt-win's
   * write of Winlogon's `SpecialAccounts\UserList` failed): a security program guarding that key.
   */
  UserNotHidden: "sandbox-user-not-hidden",
  /**
   * Windows: srt-win could not finish making that account and named no Windows error Genex can
   * explain (a field PC's srt-win exited 14 with nothing after "failed:"): the advice is general,
   * and the log says what the account is after it.
   */
  UserNotProvisioned: "sandbox-user-not-provisioned",
} as const;
export type SandboxSetupFailure = (typeof SandboxSetupFailure)[keyof typeof SandboxSetupFailure];

/** What a folder the Windows sandbox left out is to Genex (`UiEvent.SandboxFolderLeftOut`). */
export const SandboxFolderKind = {
  /** A game's folder, or a folder inside the games folder. */
  Game: "game",
  /** The folder new games are made in. */
  GamesRoot: "games_root",
  /** A folder in Genex's own data: its workspaces, runs, exports or native work. */
  GenexData: "genex_data",
  /** Anything else: a linked project, a coding CLI's own folder. */
  Other: "other",
} as const;
export type SandboxFolderKind = (typeof SandboxFolderKind)[keyof typeof SandboxFolderKind];

/** Why startup is held on a failure (`BootState.failureCode`), beside the words the window shows. */
export const BootFailure = {
  /** A watched start still running at its limit (Windows). */
  StartOverdue: "start_overdue",
  /** The studio's core would not start, for a reason other than the sandbox. */
  CoreFailed: "core_failed",
  /** A move of Genex's data stopped part-way and could not be put back. */
  MoveStopped: "move_stopped",
  /** The folder Genex keeps its data in is not there. */
  DataMissing: "data_missing",
  /** The studio opened, but its harness would not start. */
  HarnessFailed: "harness_failed",
} as const;
export type BootFailure = (typeof BootFailure)[keyof typeof BootFailure];

/**
 * A held start's code: the boot's own, or the sandbox's when the sandbox is what stopped it (a setup
 * problem, a Set up that failed, or a start its commands could not make, such as Windows' reserved
 * proxy ports).
 */
export type BootFailureCode = BootFailure | SandboxProblemCode | SandboxLaunchCode | SandboxSetupFailure;

/** A step a launch's start passed through before the studio opened (`StartFacts.passed`). */
export const StartPassage = {
  /** It waited on "Set up the protected workspace". */
  SandboxSetup: "sandbox_setup",
  /** It showed a failure, and Try again went on from there. */
  FailureRetried: "failure_retried",
  /** The launch before it moved Genex's data, then started Genex again. */
  DataMoved: "data_moved",
  /** The launch before it waited for a missing data folder, then started Genex again. */
  DataMissing: "data_missing",
  /** The data folder could not be used, so Electron kept its default one. */
  DataFallback: "data_fallback",
} as const;
export type StartPassage = (typeof StartPassage)[keyof typeof StartPassage];

/** How one launch started, computed once by main (`BootGate.started`) and sent with the first screen. */
export interface StartFacts {
  /** Each step it passed through, once, in the order first seen. */
  passed: StartPassage[];
  /** The last failure it showed before the studio opened; null when it showed none. */
  failure: BootFailureCode | null;
  /** How many times Retry or Try again ran an attempt. */
  retries: number;
}

/** Windows, not provisioned: what Set up does about it. */
export const WindowsSetupNeed = {
  /** Install the `srt-sandbox` user, its credential and its network filters (srt-win's install). */
  Sandbox: "sandbox",
  /**
   * Turn the Secondary Logon service (`seclogon`) back on: every sandboxed command starts as the
   * sandbox user through it, so with it disabled Windows refuses each one.
   */
  LogonService: "logon-service",
  /**
   * Run srt-win's install again: an earlier Genex set the sandbox up for another release of it, and
   * this one starts nothing on that install until it is upgraded in place; or the install's network
   * filters stopped holding the sandbox user, which the same install puts back.
   */
  Reinstall: "reinstall",
  /**
   * Give the sandbox user the right to sign in on this PC ("Allow log on locally"): a policy or a
   * security program took it, so Windows refuses each start as that user.
   */
  LogonRight: "logon-right",
} as const;
export type WindowsSetupNeed = (typeof WindowsSetupNeed)[keyof typeof WindowsSetupNeed];

/** The programs the Linux sandbox needs, by the command it runs. */
export const SandboxTool = {
  Bubblewrap: "bwrap",
  Socat: "socat",
  Ripgrep: "rg",
} as const;
export type SandboxTool = (typeof SandboxTool)[keyof typeof SandboxTool];

/** The Linux package managers the setup screen gives an install command for. */
export const PackageManager = {
  /** Debian and Ubuntu. */
  Apt: "apt",
  /** Fedora and RHEL. */
  Dnf: "dnf",
  /** Arch and the systems built on it (Omarchy, Manjaro, EndeavourOS). */
  Pacman: "pacman",
} as const;
export type PackageManager = (typeof PackageManager)[keyof typeof PackageManager];

/** One command that installs what is missing, and the package manager it is for. */
export interface InstallCommand {
  manager: PackageManager;
  command: string;
}

/** Every tool the Linux sandbox needs, in install order. */
export const LINUX_SANDBOX_TOOLS: readonly SandboxTool[] = Object.values(SandboxTool);

/** The package that installs each tool; apt, dnf and pacman share the names. */
const TOOL_PACKAGE = {
  [SandboxTool.Bubblewrap]: "bubblewrap",
  [SandboxTool.Socat]: "socat",
  [SandboxTool.Ripgrep]: "ripgrep",
} as const satisfies Record<SandboxTool, string>;

/** What stops the sandbox, and what the person can do about it. */
export interface SandboxProblem {
  code: SandboxProblemCode;
  /** The platform the problem was found on, in `process.platform` spelling. */
  platform: string;
  /** Linux tools that are not on the PATH; empty for other problems. */
  missingTools: SandboxTool[];
  /** Commands that install what is missing, one per package manager; empty when there is none. */
  installCommands: InstallCommand[];
  /** sandbox-runtime's own findings, for Details. */
  details: string[];
  /** Isolation blocked by AppArmor: the command that installs a profile allowing it for this app. */
  allowCommand?: string;
  /** Windows, not provisioned: what Set up does; absent means the sandbox install alone. */
  windowsNeeds?: WindowsSetupNeed[];
}

/** Main's answer to `bootState`: the platform, and the setup problem while the phase is SandboxSetup. */
export interface BootState {
  platform: string;
  phase: BootPhase;
  sandbox: SandboxProblem | null;
  /**
   * A Set up has already run this launch, so a window that loads again (after a renderer crash)
   * does not raise Windows' approval prompt again unasked. Absent until then.
   */
  setupTried?: true;
  /** What the core is doing while the phase is Starting. */
  step?: StartStep;
  /**
   * Why the studio would not start, while the phase is Failed; why its agents would not, while it
   * is Ready; why a move of Genex's data stopped, while the phase is Moving.
   */
  failure?: string;
  /** What `failure` (or the missing data folder) is, as a code: never its words. */
  failureCode?: BootFailureCode;
  /** How far the move is, while the phase is Moving. */
  move?: DataMoveProgress;
  /** The folder that is not there, while the phase is DataMissing. */
  dataFolder?: string;
}

/** How Set up (Windows) ended when it did not fail. */
export const SandboxSetupOutcome = {
  /** Installed; startup ran again, and `state` says where it stands now. */
  Installed: "installed",
  /** The person dismissed the administrator prompt: nothing changed. */
  Cancelled: "cancelled",
} as const;
export type SandboxSetupOutcome = (typeof SandboxSetupOutcome)[keyof typeof SandboxSetupOutcome];

/** Main's answer to `setUpSandbox`. */
export interface SandboxSetupResult {
  outcome: SandboxSetupOutcome;
  state: BootState;
}

/** The package that installs `tool`. */
export function toolPackage(tool: SandboxTool): string {
  return TOOL_PACKAGE[tool];
}

/** What each package manager is told to install packages. */
const INSTALL_VERB = {
  [PackageManager.Apt]: "install",
  [PackageManager.Dnf]: "install",
  [PackageManager.Pacman]: "-S",
} as const satisfies Record<PackageManager, string>;

/**
 * Each package manager's command that installs `tools` (all of them when none is named), with
 * `extra` packages in the same command: npm, which a game's build needs and some systems leave out.
 */
export function linuxInstallCommands(tools: readonly SandboxTool[], extra: readonly string[] = []): InstallCommand[] {
  return linuxPackageCommands([...(tools.length ? tools : LINUX_SANDBOX_TOOLS).map(toolPackage), ...extra]);
}

/** The command that installs `packages`, for each of `managers` (every one Genex knows by default). */
export function linuxPackageCommands(
  packages: readonly string[],
  managers: readonly PackageManager[] = Object.values(PackageManager),
): InstallCommand[] {
  return managers.map((manager) => ({
    manager,
    command: `sudo ${manager} ${INSTALL_VERB[manager]} ${packages.join(" ")}`,
  }));
}
