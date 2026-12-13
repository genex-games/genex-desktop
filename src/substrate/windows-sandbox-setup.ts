/**
 * The Windows sandbox's one-time install, which the setup screen's Set up runs (main/boot-gate.ts).
 *
 * sandbox-runtime's `installWindowsSandboxAsync` starts its vendored srt-win elevated: one
 * administrator (UAC) prompt, then the `srt-sandbox` user and its network filters. A dismissed
 * prompt is not an error (srt-win exits 10 and nothing changes); any other failure throws.
 * In a packaged app srt-win.exe is unpacked beside the archive, because Windows cannot run a file
 * from inside app.asar. sandbox-runtime is loaded on first use: imported eagerly, it cost every
 * launch on every platform about a third of a second before the first window.
 *
 * Where the Secondary Logon service is disabled, Set up first turns it back on, behind a prompt of
 * its own (`windows-logon-service.ts`): srt-win elevates itself, so the two cannot share one.
 * An account Windows refuses to create is a typed failure with advice (`windowsSetupError`), and a
 * provisioning failure srt-win does not explain carries what the account is after it, for the log.
 * A PC an earlier Genex set up for another srt-win release runs the same install again, which
 * upgrades it in place. Where Windows will not sign the sandbox user in, Set up gives it that right
 * (`windows-logon-right.ts`), behind a prompt of its own too.
 */
import path from "node:path";
import { type SandboxProblem, WindowsSetupNeed } from "../shared/boot.ts";
import { MINUTE_MS } from "../shared/duration.ts";
import {
  isProvisioningFailure,
  type SandboxUserAfter,
  sandboxUserAfter,
  windowsSetupError,
} from "./sandbox-unavailable.ts";
import { allowSandboxLogon } from "./windows-logon-right.ts";
import { enableLogonService, logonServiceStartType, ServiceStartType } from "./windows-logon-service.ts";

/** Past the ~2 minutes after which Windows dismisses an unanswered UAC prompt on its own. */
const INSTALL_TIMEOUT_MS = 3 * MINUTE_MS;

/** A path inside the app archive, as the unpacked copy a process can run; any other path unchanged. */
export function unpackedPath(file: string, sep: string = path.sep): string {
  const archive = `${sep}app.asar${sep}`;
  return file.includes(archive) ? file.replace(archive, `${sep}app.asar.unpacked${sep}`) : file;
}

/** The srt-win.exe this build ships, where it can run. */
export async function srtWinPath(): Promise<string> {
  const { VENDORED_SRT_WIN_EXE } = await import("@anthropic-ai/sandbox-runtime");
  return unpackedPath(VENDORED_SRT_WIN_EXE);
}

/** The setup versions srt-win's `user status` reports: the install's, and the one it needs. */
export interface SetupVersions {
  markerVersion?: number;
  setupVersion?: number;
}

/**
 * How Genex runs srt-win's install. It never makes the person's profile readable to sandboxed
 * commands: Genex grants its own folders, and the sandbox account is one per PC, so on a shared PC
 * every sandboxed session of every user could read this person's profile. It replaces only an
 * install another release made (srt-win refuses that without `--force`): an older Genex's
 * (setup version 2) opened loopback, which this one leaves closed, so Update would otherwise fail
 * with `install_config_conflict`. A different configuration of this same release is never
 * replaced, since it may be another program's.
 */
export function srtInstallOptions(status: SetupVersions): { skipProfileGrant: true; force: boolean } {
  const { markerVersion, setupVersion } = status;
  const otherRelease = markerVersion !== undefined && setupVersion !== undefined && markerVersion !== setupVersion;
  return { skipProfileGrant: true, force: otherRelease };
}

/**
 * Run srt-win's `install`; `cancelled` when its prompt was dismissed. A failure it explains is typed
 * (`windowsSetupError`); a failed provisioning also carries what `status` says the sandbox user is
 * after it, since srt-win's words can be empty.
 */
export async function runSrtInstall(
  install: () => Promise<{ cancelled?: boolean }>,
  status: () => Promise<SandboxUserAfter>,
): Promise<{ cancelled: boolean }> {
  try {
    const result = await install();
    return { cancelled: result.cancelled === true };
  } catch (error) {
    if (!isProvisioningFailure(error)) throw error;
    const after = await status().then(sandboxUserAfter, () => null);
    throw windowsSetupError(error, after) ?? error;
  }
}

/** srt-win's install: the sandbox user and its network filters; `cancelled` when the prompt was dismissed. */
async function installSrtSandbox(): Promise<{ cancelled: boolean }> {
  const srt = await import("@anthropic-ai/sandbox-runtime");
  const srtWin = srt.resolveSrtWin({ path: await srtWinPath() });
  const status: SetupVersions = await srt.getWindowsSandboxUserStatusAsync({ srtWin }).catch(() => ({}));
  const options = srtInstallOptions(status);
  return runSrtInstall(
    () => srt.installWindowsSandboxAsync({ srtWin, timeoutMs: INSTALL_TIMEOUT_MS, ...options }),
    () => srt.getWindowsSandboxUserStatusAsync({ srtWin }),
  );
}

/** What Set up runs; each default is the real step. */
export interface WindowsSetupSteps {
  logonServiceStartType: () => Promise<ServiceStartType | null>;
  enableLogonService: () => Promise<{ cancelled: boolean }>;
  /** Give the sandbox user its right to sign in on this PC (`windows-logon-right.ts`). */
  allowSandboxLogon: () => Promise<{ cancelled: boolean }>;
  installSandbox: () => Promise<{ cancelled: boolean }>;
}

const SETUP_STEPS: WindowsSetupSteps = {
  logonServiceStartType: () => logonServiceStartType(),
  enableLogonService: () => enableLogonService(),
  allowSandboxLogon: () => allowSandboxLogon(),
  installSandbox: installSrtSandbox,
};

/**
 * Whether Set up still has to turn the service on: the held problem asked for it and `sc` does not
 * say it is on now (an earlier Set up's approval, or the person, may have turned it on since).
 */
async function logonServiceStillOff(needs: readonly WindowsSetupNeed[], steps: WindowsSetupSteps): Promise<boolean> {
  if (!needs.includes(WindowsSetupNeed.LogonService)) return false;
  const startType = await steps.logonServiceStartType();
  return startType === null || startType === ServiceStartType.Disabled;
}

/**
 * Set up what `problem` needs (the sandbox install when it does not say): the Secondary Logon
 * service first, then srt-win's install, for a first install or again over another release's, then
 * the sandbox user's right to sign in; `cancelled` when an approval prompt was dismissed, which
 * leaves the rest undone.
 */
export async function installWindowsSandbox(
  problem: SandboxProblem,
  steps: WindowsSetupSteps = SETUP_STEPS,
): Promise<{ cancelled: boolean }> {
  const needs = problem.windowsNeeds ?? [WindowsSetupNeed.Sandbox];
  if (await logonServiceStillOff(needs, steps)) {
    const { cancelled } = await steps.enableLogonService();
    if (cancelled) return { cancelled };
  }
  const installs = needs.includes(WindowsSetupNeed.Sandbox) || needs.includes(WindowsSetupNeed.Reinstall);
  if (installs) {
    const { cancelled } = await steps.installSandbox();
    if (cancelled) return { cancelled };
  }
  // After the install: the right is the account's, which a first install has yet to make.
  return needs.includes(WindowsSetupNeed.LogonRight) ? steps.allowSandboxLogon() : { cancelled: false };
}
