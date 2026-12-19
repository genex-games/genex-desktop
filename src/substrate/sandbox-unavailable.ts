/**
 * Why the process sandbox cannot start, as a typed problem the window can show instead of a crash.
 *
 * `ProcessSandbox` raises {@link SandboxUnavailableError} when sandbox-runtime refuses the platform,
 * reports a missing dependency, or (Windows) has not been provisioned. Main catches it and opens
 * the "Set up the protected workspace" screen; any other startup failure keeps its error dialog.
 * The mapping reads typed inputs only: the platform, the runtime's verdicts, a PATH lookup and a
 * Windows error's `code`, never the words of a message.
 */
import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";
import { errorMessage } from "../shared/errors.ts";
import { BuildTool } from "../shared/build-problem.ts";
import {
  type BootFailureCode,
  type InstallCommand,
  LINUX_SANDBOX_TOOLS,
  PackageManager,
  SandboxLaunchCode,
  SandboxProblemCode,
  SandboxSetupFailure,
  StudioPlatform,
  linuxInstallCommands,
  type SandboxProblem,
  type SandboxTool,
  WindowsSetupNeed,
} from "../shared/boot.ts";

/**
 * sandbox-runtime's Windows error codes that mean "not set up yet", not "broken", and what Set up
 * does about each; null is the sandbox install, which the problem then leaves unsaid.
 */
const WINDOWS_SETUP_CODES: ReadonlyMap<string, WindowsSetupNeed | null> = new Map([
  ["not_provisioned", null],
  ["wfp_fence_inactive", WindowsSetupNeed.Reinstall],
  ["reinstall_required", WindowsSetupNeed.Reinstall],
  ["seclogon_disabled", WindowsSetupNeed.LogonService],
]);

/** Why a sandboxed command could not start; its home is `shared/boot.ts`, beside the boot's own codes. */
export { SandboxLaunchCode };

/** sandbox-runtime's Windows error codes that are a launch failure, and what they stand for. */
const WINDOWS_LAUNCH_CODES: ReadonlyMap<string, SandboxLaunchCode> = new Map([
  ["argv_too_long", SandboxLaunchCode.ArgvTooLong],
  ["srt_win_timeout", SandboxLaunchCode.SrtWinTimeout],
  ["mapped_drive_cwd", SandboxLaunchCode.NetworkDrive],
]);

/**
 * The loopback ports srt-win's egress filter lets the sandbox user reach, where its network proxies
 * must listen: sandbox-runtime's default, which Genex's install keeps (lowest and highest, inclusive).
 */
export const SRT_PROXY_PORT_RANGE: readonly [number, number] = [60080, 60089];
const SRT_PROXY_PORTS = SRT_PROXY_PORT_RANGE.join("-");
/** sandbox-runtime's code for an srt-win install that could not make the sandbox user. */
const INSTALL_USER_FAILED = "install_user_failed";
/**
 * srt-win's lines for the Windows calls of provisioning Genex can say what to do about, each with
 * that call's Win32 error: making the account, and hiding it from the sign-in screen.
 */
const PROVISION_REFUSALS: ReadonlyArray<readonly [SandboxSetupFailure, RegExp]> = [
  [SandboxSetupFailure.UserNotCreated, /NetUserAdd\(srt-sandbox\): (\d+)/],
  [
    SandboxSetupFailure.UserNotHidden,
    /RegSetValueExW\([^)]*\\SpecialAccounts\\UserList\\[^)]*\): WIN32_ERROR\((\d+)\)/,
  ],
];

/** What Windows answers a listen on a port it reserved (EACCES) or another program holds. */
const PORT_REFUSED: ReadonlySet<string> = new Set(["EACCES", "EADDRINUSE"]);
const LISTEN_SYSCALL = "listen";

const MESSAGE = {
  Unavailable: (problem: SandboxProblem) =>
    [`sandbox unavailable on ${problem.platform} (${problem.code})`, ...problem.details].join(": "),
  Launch: {
    [SandboxLaunchCode.ArgvTooLong]:
      "The command is too long for Windows to start (over 32,767 characters). Put it in a script file and run that.",
    [SandboxLaunchCode.SrtWinTimeout]:
      "The Windows sandbox did not answer in time. An antivirus that scans every file can slow it this much: add Genex's folders to its exclusions, then try again.",
    [SandboxLaunchCode.NetworkDrive]:
      "Commands cannot run in a folder on a mapped or network drive. Move the game to a local drive.",
    [SandboxLaunchCode.NotGranted]:
      "This folder is not open to sandboxed commands yet. It opens once the running commands finish; try again then.",
    [SandboxLaunchCode.WriteRefused]:
      "Windows did not let Genex open this folder to its agents: your account may not change the folder's permissions (another account owns it, or it is protected). Move the game into a folder of your own, or make your account the folder's owner, then restart Genex.",
    [SandboxLaunchCode.OwnEntryRefused]:
      "Windows did not let Genex set what its agents may open in this folder: your account may not change the folder's permissions (another account owns it, or it is protected). If the folder is in Genex's data, move that to a folder of your own in Settings → Storage; otherwise make your account the folder's owner. Then restart Genex.",
    [SandboxLaunchCode.DenyRefused]:
      "Windows did not let Genex keep its agents out of a folder with your private data, such as a browser's saved sign-ins, and they could still open it. A security program that protects browser data often blocks this change: allow Genex in it, then restart Genex.",
    [SandboxLaunchCode.ProxyPortsRefused]: `Windows did not let Genex's sandbox use its network ports (${SRT_PROXY_PORTS}). Hyper-V, WSL or Docker often reserve them. Restart the PC, or run "net stop winnat" and then "net start winnat" in a terminal opened as administrator, and try again.`,
    [SandboxLaunchCode.SandboxUserRefused]:
      "Windows would not start Genex's sandbox user. Restart the PC, then try again.",
    [SandboxLaunchCode.LogonRightRefused]:
      'A policy on this PC does not let Genex\'s sandbox user sign in, and Set up could not change that. Ask the PC\'s administrator, or check your security program: the account "srt-sandbox" needs "Allow log on locally" and must not be under "Deny log on locally" (Local Security Policy, User Rights Assignment). Then restart Genex.',
  } satisfies Record<SandboxLaunchCode, string>,
  Setup: {
    [SandboxSetupFailure.UserNotCreated]: (windowsError: number | null) =>
      `Windows did not let Genex create the local account its agents run as ("srt-sandbox", Windows error ${windowsError}). A security program, a work or school device policy, or a local password policy can block new accounts. Check your security program, or ask the PC's administrator to allow it, then press Set up again.`,
    [SandboxSetupFailure.UserNotHidden]: (windowsError: number | null) =>
      `Windows did not let Genex hide the local account its agents run as ("srt-sandbox") from the sign-in screen (a Winlogon setting in the registry, Windows error ${windowsError}). A security program usually guards that setting: allow Genex in it, or ask the PC's administrator, then press Set up again.`,
    [SandboxSetupFailure.UserNotProvisioned]: () =>
      `Windows did not let Genex finish setting up the local account its agents run as ("srt-sandbox"). A security program, or a work or school device policy, can block it. Restart the PC and press Set up again; if it fails again, check your security program or ask the PC's administrator.`,
  } satisfies Record<SandboxSetupFailure, (windowsError: number | null) => string>,
  /** The log's line for a failed Set up, and what the sandbox user is after it when that was read. */
  SetupFailed: (message: string) => `sandbox setup failed: ${message}`,
  UserAfter: (after: SandboxUserAfter | null) =>
    after
      ? `the sandbox user now: ${[
          after.provisioned ? "account made" : "no account",
          after.inSandboxGroup ? "in its group" : "not in its group",
          after.hiddenFromLogon ? "hidden from sign-in" : "not hidden from sign-in",
          after.credPresent ? "credential saved" : "no credential",
        ].join(", ")}`
      : "the sandbox user now: not read",
} as const;

/** What srt-win's `user status` says of the sandbox user after a failed provisioning, for the log. */
export interface SandboxUserAfter {
  provisioned: boolean;
  inSandboxGroup: boolean;
  hiddenFromLogon: boolean;
  credPresent: boolean;
}

/** The part of srt-win's `user status` the log keeps after a failed provisioning. */
export function sandboxUserAfter(status: SandboxUserAfter): SandboxUserAfter {
  const { provisioned, inSandboxGroup, hiddenFromLogon, credPresent } = status;
  return { provisioned, inSandboxGroup, hiddenFromLogon, credPresent };
}

/**
 * Set up of the protected workspace failed for a reason Genex knows: `code` says which, the
 * message says what to do, then srt-win's own words; `windowsError` is the Win32 error Windows
 * answered, as srt-win's words name it.
 */
export class SandboxSetupError extends Error {
  readonly code: SandboxSetupFailure;
  /** The Win32 error srt-win's words name; null when they name none. */
  readonly windowsError: number | null;
  /** What the sandbox user is after the failure, when Set up read it; else null. */
  readonly after: SandboxUserAfter | null;

  constructor(
    code: SandboxSetupFailure,
    windowsError: number | null,
    detail: string,
    options?: ErrorOptions & { after?: SandboxUserAfter | null },
  ) {
    super(`${MESSAGE.Setup[code](windowsError)} (${detail})`, options);
    this.code = code;
    this.windowsError = windowsError;
    this.after = options?.after ?? null;
  }
}

/** Whether `error` is sandbox-runtime's failed provisioning of the sandbox user (srt-win's exit 14). */
export function isProvisioningFailure(error: unknown): error is Error {
  return error instanceof Error && "code" in error && error.code === INSTALL_USER_FAILED;
}

/** The log's line for a failed Set up: its message, and what the sandbox user is after a provisioning failure. */
export function setupFailureLine(error: unknown): string {
  const line = MESSAGE.SetupFailed(errorMessage(error));
  return error instanceof SandboxSetupError ? `${line}; ${MESSAGE.UserAfter(error.after)}` : line;
}

/**
 * The Set up failure a sandbox-runtime install error stands for, by its `code`; null for any other
 * error. A sandbox user Windows would not create (`NetUserAdd`, with Windows' error, which a field PC
 * answered with 1783 at every try) or would not hide from the sign-in screen (Winlogon's `UserList`,
 * error 5 on a field PC) is one the person, not Genex, can lift. Any other provisioning failure,
 * srt-win's words empty or naming a step Genex cannot explain, gets general advice; `after` is what
 * the sandbox user is after it, for the log.
 */
export function windowsSetupError(error: unknown, after: SandboxUserAfter | null = null): SandboxSetupError | null {
  if (!isProvisioningFailure(error)) return null;
  const detail = error.message.trim();
  // srt-win's provisioning is more than these calls: only their refusals are ones Genex can explain.
  for (const [failure, refusal] of PROVISION_REFUSALS) {
    const windowsError = refusal.exec(error.message)?.[1];
    if (windowsError !== undefined)
      return new SandboxSetupError(failure, Number(windowsError), detail, { cause: error, after });
  }
  return new SandboxSetupError(SandboxSetupFailure.UserNotProvisioned, null, detail, { cause: error, after });
}

/** A sandboxed command could not start; `code` says why, the message says what to do. */
export class SandboxLaunchError extends Error {
  readonly code: SandboxLaunchCode;

  constructor(code: SandboxLaunchCode, detail?: string, options?: ErrorOptions) {
    super(detail ? `${MESSAGE.Launch[code]} (${detail})` : MESSAGE.Launch[code], options);
    this.code = code;
  }
}

/** The launch failure a sandbox-runtime Windows error stands for, by its `code`; null for any other error. */
export function windowsLaunchError(error: unknown): SandboxLaunchError | null {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  const launch = typeof code === "string" ? WINDOWS_LAUNCH_CODES.get(code) : undefined;
  return launch ? new SandboxLaunchError(launch, undefined, { cause: error }) : null;
}

/**
 * The launch failure for a Windows start whose network proxies found no port they could listen
 * on, by the error's code and call; null for any other error. SRT tries each port of its range
 * and throws the last refusal.
 */
export function windowsProxyPortsError(error: unknown): SandboxLaunchError | null {
  if (!(error instanceof Error) || !("syscall" in error) || error.syscall !== LISTEN_SYSCALL) return null;
  const code = "code" in error ? error.code : undefined;
  if (typeof code !== "string" || !PORT_REFUSED.has(code)) return null;
  return new SandboxLaunchError(SandboxLaunchCode.ProxyPortsRefused, error.message, { cause: error });
}

/** The sandbox cannot start on this computer; `problem` says why and how to fix it. */
export class SandboxUnavailableError extends Error {
  readonly problem: SandboxProblem;

  constructor(problem: SandboxProblem, options?: ErrorOptions) {
    super(MESSAGE.Unavailable(problem), options);
    this.problem = problem;
  }
}

/** How deep {@link sandboxStartFailureCode} follows an error's `cause`. */
const CAUSE_DEPTH_MAX = 4;

/**
 * The sandbox's code for a start that failed because of it: the setup problem, a Set up that failed,
 * or why its commands could not start (Windows' reserved proxy ports), read from the error or the
 * causes it wraps; null for any other failure.
 */
export function sandboxStartFailureCode(error: unknown): BootFailureCode | null {
  let current = error;
  for (let depth = 0; depth < CAUSE_DEPTH_MAX && current instanceof Error; depth++) {
    if (current instanceof SandboxUnavailableError) return current.problem.code;
    if (current instanceof SandboxLaunchError) return current.code;
    if (current instanceof SandboxSetupError) return current.code;
    current = current.cause;
  }
  return null;
}

/** The setup problem a failed start is, read from the error or the causes it wraps; null for any other failure. */
export function sandboxSetupProblem(error: unknown): SandboxProblem | null {
  let current = error;
  for (let depth = 0; depth < CAUSE_DEPTH_MAX && current instanceof Error; depth++) {
    if (current instanceof SandboxUnavailableError) return current.problem;
    current = current.cause;
  }
  return null;
}

/**
 * The needs an open studio's setup screen is shown for: the ones whose Set up waits for its button
 * (an administrator prompt out of nowhere over an open studio is not expected), the install again
 * (a network fence Windows lost) and the sandbox user's sign-in right.
 */
const BEHIND_STUDIO_NEEDS: readonly WindowsSetupNeed[] = [WindowsSetupNeed.Reinstall, WindowsSetupNeed.LogonRight];

/**
 * The setup problem an open studio's failed agents' start shows the setup screen for: one whose
 * Set up waits for its button ({@link BEHIND_STUDIO_NEEDS}), until a Set up already ran this launch
 * (`setUpRan`), after which the same failure is the sidebar's line rather than the screen again;
 * null for any other failure.
 */
export function agentsSetupProblem(error: unknown, setUpRan: boolean): SandboxProblem | null {
  if (setUpRan) return null;
  const problem = sandboxSetupProblem(error);
  const needs = problem?.windowsNeeds ?? [];
  return needs.some((need) => BEHIND_STUDIO_NEEDS.includes(need)) ? problem : null;
}

/** What the sandbox checks found, before `initialize`. */
export interface SandboxCheck {
  platform: string;
  /** sandbox-runtime's `isSupportedPlatform()`. */
  supported: boolean;
  /** sandbox-runtime's `checkDependencies().errors`, shown as details only. */
  dependencyErrors: string[];
  /** Linux tools not found on PATH ({@link missingLinuxTools}). */
  missingTools: SandboxTool[];
  /**
   * Linux packages a game's build needs that are missing too ({@link missingBuildPackages}): put in
   * the pacman command, so one paste sets up both on Arch and Omarchy. Never a reason to stop on its own.
   */
  buildPackages?: string[];
  /** Windows: what Set up does about the dependency errors, when the check says. */
  windowsNeeds?: WindowsSetupNeed[];
}

/** The setup problem the checks describe, or null when the sandbox may initialize. */
export function sandboxProblem(check: SandboxCheck): SandboxProblem | null {
  const base = { platform: check.platform, missingTools: [], installCommands: [], details: check.dependencyErrors };
  if (!check.supported) return { ...base, code: SandboxProblemCode.UnsupportedPlatform };
  if (check.dependencyErrors.length === 0) return null;
  if (check.platform === StudioPlatform.Windows) {
    const needs = check.windowsNeeds ? { windowsNeeds: check.windowsNeeds } : {};
    return { ...base, code: SandboxProblemCode.NotProvisioned, ...needs };
  }
  if (check.platform !== StudioPlatform.Linux) return { ...base, code: SandboxProblemCode.MissingTools };
  return {
    ...base,
    code: SandboxProblemCode.MissingTools,
    missingTools: check.missingTools,
    installCommands: withBuildPackages(linuxInstallCommands(check.missingTools), check.buildPackages ?? []),
  };
}

/**
 * The pacman command with `packages` added. Only pacman's: this check reads the app's own PATH, not
 * the login shell's, so a Node from nvm reads missing, and on Debian or Fedora a NodeSource Node
 * conflicts with the distribution's npm, failing the whole command. On Arch a second npm is harmless.
 */
function withBuildPackages(commands: InstallCommand[], packages: readonly string[]): InstallCommand[] {
  if (!packages.length) return commands;
  return commands.map((install) =>
    install.manager === PackageManager.Pacman
      ? { ...install, command: `${install.command} ${packages.join(" ")}` }
      : install,
  );
}

/** The setup problem a Windows `initialize` error stands for, by its `code`; null for any other error. */
export function windowsSetupProblem(error: unknown, details: string[] = []): SandboxProblem | null {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  if (typeof code !== "string" || !WINDOWS_SETUP_CODES.has(code)) return null;
  const need = WINDOWS_SETUP_CODES.get(code);
  return {
    code: SandboxProblemCode.NotProvisioned,
    platform: StudioPlatform.Windows,
    missingTools: [],
    installCommands: [],
    details,
    ...(need ? { windowsNeeds: [need] } : {}),
  };
}

/** Windows: the sandbox is installed and Set up still has `need` to do, with the words for Details. */
export function windowsNeedProblem(need: WindowsSetupNeed, details: string[] = []): SandboxProblem {
  return {
    code: SandboxProblemCode.NotProvisioned,
    platform: StudioPlatform.Windows,
    missingTools: [],
    installCommands: [],
    details,
    windowsNeeds: [need],
  };
}

/** Windows: no Git for Windows, so no Git Bash for sandboxed commands; Retry finds a new install. */
export function gitMissingProblem(): SandboxProblem {
  return {
    code: SandboxProblemCode.GitMissing,
    platform: StudioPlatform.Windows,
    missingTools: [],
    installCommands: [],
    details: [],
  };
}

/** Is `command` an executable file in one of PATH's directories? */
export function onPath(command: string, searchPath = process.env.PATH ?? ""): boolean {
  return searchPath
    .split(path.delimiter)
    .filter(Boolean)
    .some((dir) => {
      const file = path.join(dir, command);
      try {
        accessSync(file, constants.X_OK);
        return statSync(file).isFile();
      } catch {
        return false;
      }
    });
}

/**
 * The Linux packages a game's build needs that `found` cannot find: npm, which Arch and Omarchy
 * ship apart from Node (and which brings Node with it where Node is missing too).
 */
export function missingBuildPackages(found: (command: string) => boolean = (command) => onPath(command)): string[] {
  return found(BuildTool.Npm) ? [] : [BuildTool.Npm];
}

/** The Linux sandbox tools `found` cannot find, in install order. */
export function missingLinuxTools(found: (command: string) => boolean = (command) => onPath(command)): SandboxTool[] {
  return LINUX_SANDBOX_TOOLS.filter((tool) => !found(tool));
}
