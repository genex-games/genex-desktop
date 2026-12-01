/**
 * Quitting and opening Roblox Studio, the person's own app: argument lists only, never a shell
 * string. Studio is not run in Genex's process sandbox, because its own connection and the
 * person's sign-in must work.
 *
 * - Quit is always a normal quit, so Studio asks to save an unsaved place as it does for the
 *   person: on a Mac each Studio process is asked on its own (an Apple event to Studio's app
 *   reaches only one of them) and nothing is started, on Windows `taskkill` without `/F`, on Linux
 *   Wine's own `taskkill` without `/F` in Studio's prefix. Genex never force-quits Studio.
 * - Open starts Studio on its own: `open -a` on a Mac, the program detached on Windows, through
 *   Vinegar on Linux (`studio-vinegar.ts`), where a place file is named as Wine sees it (`Z:\…`).
 * - A place opens through Studio's own command line: a local file with `--task EditFile
 *   --localPlaceFile`, a published place with `--task EditPlace --placeId --universeId`. Each
 *   starts a Studio of its own beside any already open, so a place that is already open is brought
 *   forward instead of opened twice (`focusLaunch`).
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { MINUTE_MS, SECOND_MS } from "../../shared/duration.ts";
import { t } from "../../shared/i18n.ts";
import { atomicWriteJson, isJsonObject, readRegularFile } from "../../substrate/fsx.ts";
import { envValue } from "../../substrate/toolchain.ts";
import {
  isLinuxPath,
  isMacPath,
  isWindowsPath,
  type LocateDeps,
  locateStudio,
  STUDIO_WINDOWS_EXE,
  type StudioInstall,
  studioPids,
  studioRunning,
} from "./studio-locate.ts";
import { vinegarQuitLaunch, vinegarStudioLaunch, winePath } from "./studio-vinegar.ts";

/** Studio's bundle id on a Mac. */
export const STUDIO_MAC_BUNDLE = "com.Roblox.RobloxStudio";
/** How long a quit waits for Studio to close: long enough for the person to answer its save question. */
export const QUIT_WAIT_MS = 2 * MINUTE_MS;
/** How often a quit looks whether Studio has closed. */
const QUIT_POLL_MS = SECOND_MS;
/**
 * How long a quit lets Studio close by itself before bringing it to the front: still open then, it
 * waits on its save question, which the person can't answer while Studio sits minimized or behind Genex.
 */
export const QUIT_RAISE_MS = 3 * SECOND_MS;
const OSASCRIPT = "/usr/bin/osascript";
const MAC_OPEN = "/usr/bin/open";
const WINDOWS_ROOT = "C:\\Windows";
/** How long after Genex opens Studio the button says Starting, before Studio's process is seen. */
export const STARTING_MAX_MS = 2 * MINUTE_MS;
/** The Starting note in the plugin's storage. */
const STARTING_FILE = "starting.json";
const MAX_STARTING_BYTES = 1024;
/** A published place's id, as Studio's command line takes it: decimal digits, no leading zero. */
const ROBLOX_ID = /^[1-9]\d{0,19}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Studio's command-line tasks Genex uses. Wire values: Studio's own spelling. */
export const StudioTask = {
  EditFile: "EditFile",
  EditPlace: "EditPlace",
} as const;
export type StudioTask = (typeof StudioTask)[keyof typeof StudioTask];

/** Why a place can't be opened. Wire values: never rename. */
export const LaunchRefusal = {
  /** The place file isn't a full path of the system Studio runs on. */
  BadFile: "bad-file",
  /** A published place's ids aren't digits. */
  BadIds: "bad-ids",
  /** Linux: Studio is there, and the Vinegar program that starts it isn't found. */
  NoVinegar: "no-vinegar",
} as const;
export type LaunchRefusal = (typeof LaunchRefusal)[keyof typeof LaunchRefusal];

/** A place that can't be opened, and why. */
export class StudioLaunchError extends Error {
  readonly code: LaunchRefusal;
  constructor(code: LaunchRefusal, message: string) {
    super(message);
    this.name = "StudioLaunchError";
    this.code = code;
  }
}

/** A place to open: a local file, or a published place by its ids. */
export type PlaceTarget = { file: string } | { placeId: string; universeId: string };

/** A program and its arguments, started without a shell. */
export interface Launch {
  file: string;
  args: string[];
}

/** Starts a program on its own, never through a shell; resolves once it has started. */
export type Opener = (launch: Launch) => Promise<void>;

/** What quitting Studio needs: the locator's computer, a starter, and time. */
export interface LaunchDeps extends LocateDeps {
  open: Opener;
  /** Waits `ms`; ends early (and may reject) once `signal` aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<unknown>;
  now(): number;
}

/**
 * The Mac's quit for one Studio process, as JavaScript for Automation: the process is named as
 * the script's own argument, and asked to quit only when it is Studio. An Apple event addressed to
 * Studio's app reaches one of its processes, and each place Genex opens runs a Studio of its own.
 */
const MAC_QUIT_SCRIPT = [
  "function run(argv) {",
  '  ObjC.import("AppKit");',
  "  const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(argv[0]));",
  `  if (app.isNil() || app.bundleIdentifier.js !== "${STUDIO_MAC_BUNDLE}") return "not-studio";`,
  '  return app.terminate ? "asked" : "refused";',
  "}",
].join("\n");

/** Windows' own folder, from SystemRoot when that is a full Windows path. */
function windowsRoot(env: NodeJS.ProcessEnv): string {
  const root = envValue(env, "SystemRoot");
  return root && isWindowsPath(root) ? root : WINDOWS_ROOT;
}

/**
 * The normal quit for this system; never a forced one. On a Mac it is for one Studio process,
 * `pid`; on Windows taskkill without /F asks every Studio window at once.
 */
export function quitLaunch(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, pid?: number): Launch {
  if (platform === "win32")
    return { file: path.win32.join(windowsRoot(env), "System32", "taskkill.exe"), args: ["/IM", STUDIO_WINDOWS_EXE] };
  // Asking a running app to quit never starts one; Studio's save question stays the person's.
  return { file: OSASCRIPT, args: ["-l", "JavaScript", "-e", MAC_QUIT_SCRIPT, String(pid ?? 0)] };
}

/**
 * The Mac's raise for one Studio process: it is brought in front, never started, and only when it
 * is Studio.
 */
const MAC_RAISE_SCRIPT = [
  "function run(argv) {",
  '  ObjC.import("AppKit");',
  "  const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(argv[0]));",
  `  if (app.isNil() || app.bundleIdentifier.js !== "${STUDIO_MAC_BUNDLE}") return "not-studio";`,
  "  app.unhide;",
  '  return app.activateWithOptions($.NSApplicationActivateAllWindows) ? "raised" : "refused";',
  "}",
].join("\n");

/**
 * The PC's raise: every Studio process's main window restored if it is minimized, then brought to
 * the front. It shows windows and nothing else; Studio's own process name is the only one it reads.
 */
const WINDOWS_RAISE_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  "$api = Add-Type -PassThru -Namespace GenexRoblox -Name Windows -MemberDefinition @'",
  '[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);',
  '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int show);',
  '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);',
  "'@",
  `foreach ($studio in Get-Process -Name '${STUDIO_WINDOWS_EXE.replace(/\.exe$/i, "")}') {`,
  "  $window = $studio.MainWindowHandle",
  "  if ($window -eq [IntPtr]::Zero) { continue }",
  "  if ($api::IsIconic($window)) { [void]$api::ShowWindow($window, 9) }",
  "  [void]$api::SetForegroundWindow($window)",
  "}",
  // No Studio is no failure: Get-Process's not-found error must not become the exit code.
  "exit 0",
].join("\n");

/**
 * Brings every open Studio to the front, where its save question shows; none when none runs. On a
 * Mac one per process, on Windows one Windows PowerShell run for all, its script encoded.
 */
export async function raiseLaunches(deps: LaunchDeps): Promise<Launch[]> {
  if (deps.platform === "darwin")
    return (await studioPids(deps)).map((pid) => ({
      file: OSASCRIPT,
      args: ["-l", "JavaScript", "-e", MAC_RAISE_SCRIPT, String(pid)],
    }));
  if (deps.platform !== "win32") return [];
  const encoded = Buffer.from(WINDOWS_RAISE_SCRIPT, "utf16le").toString("base64");
  const powerShell = path.win32.join(windowsRoot(deps.env), "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return [{ file: powerShell, args: ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded] }];
}

/** Linux's quit for every open Studio, through the Vinegar that holds it; none when that isn't found. */
async function linuxQuitLaunches(deps: LaunchDeps): Promise<Launch[]> {
  const location = await locateStudio(deps);
  const vinegar = location.installed ? location.install.vinegar : undefined;
  const quit = vinegar ? vinegarQuitLaunch(vinegar) : undefined;
  return quit ? [quit] : [];
}

/** The quits that reach every open Studio: one per process on a Mac, one for all on Windows and Linux. */
async function quitLaunches(deps: LaunchDeps): Promise<Launch[]> {
  if (deps.platform === "linux") return linuxQuitLaunches(deps);
  if (deps.platform !== "darwin") return [quitLaunch(deps.platform, deps.env)];
  return (await studioPids(deps)).map((pid) => quitLaunch(deps.platform, deps.env, pid));
}

/** Whether `file` is a full place path of `platform`'s own spelling, with no control character. */
function placePathOf(platform: NodeJS.Platform, file: string): boolean {
  if (CONTROL.test(file)) return false;
  if (platform === "win32") return isWindowsPath(file);
  return platform === "linux" ? isLinuxPath(file) : isMacPath(file);
}

/** Studio with `args` on Linux: through Vinegar, which is shown the folder `shown` when it is the Flatpak. */
function vinegarLaunch(install: StudioInstall, args: readonly string[], shown?: string): Launch {
  const launch = install.vinegar ? vinegarStudioLaunch(install.vinegar, args, shown) : undefined;
  if (!launch)
    throw new StudioLaunchError(
      LaunchRefusal.NoVinegar,
      t("Genex can't find Vinegar, which runs Roblox Studio on Linux. Open Roblox Studio from Vinegar yourself."),
    );
  return launch;
}

/** Studio's own command line for a place: its program with the task's arguments, never a shell. */
export function openPlaceLaunch(platform: NodeJS.Platform, install: StudioInstall, target: PlaceTarget): Launch {
  if ("file" in target) {
    if (!placePathOf(platform, target.file))
      throw new StudioLaunchError(
        LaunchRefusal.BadFile,
        t("{file} isn't a full place path on this computer.", { file: target.file }),
      );
    if (platform === "linux") {
      const args = ["--task", StudioTask.EditFile, "--localPlaceFile", winePath(target.file)];
      return vinegarLaunch(install, args, path.posix.dirname(target.file));
    }
    return { file: install.studio, args: ["--task", StudioTask.EditFile, "--localPlaceFile", target.file] };
  }
  if (!ROBLOX_ID.test(target.placeId) || !ROBLOX_ID.test(target.universeId))
    throw new StudioLaunchError(LaunchRefusal.BadIds, t("A published place's ids are whole numbers."));
  const args = ["--task", StudioTask.EditPlace, "--placeId", target.placeId, "--universeId", target.universeId];
  return platform === "linux" ? vinegarLaunch(install, args) : { file: install.studio, args };
}

/** Brings the open Studio forward on a Mac without opening anything; Windows has no such step. */
export function focusLaunch(platform: NodeJS.Platform, install: StudioInstall): Launch | undefined {
  return platform === "darwin" ? { file: MAC_OPEN, args: ["-a", install.app] } : undefined;
}

/** Notes in the plugin's storage that Genex just opened Studio, so the button says Starting. */
export async function markStarting(storage: string, now: number): Promise<void> {
  await atomicWriteJson(path.join(storage, STARTING_FILE), { at: now });
}

/** Whether Genex opened Studio within {@link STARTING_MAX_MS} before `now`. */
export async function startingNow(storage: string, now: number): Promise<boolean> {
  const bytes = await readRegularFile(path.join(storage, STARTING_FILE), MAX_STARTING_BYTES).catch(() => undefined);
  if (!bytes) return false;
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    return false;
  }
  const at = isJsonObject(value) ? value.at : undefined;
  if (typeof at !== "number" || !Number.isSafeInteger(at)) return false;
  return at <= now && now - at < STARTING_MAX_MS;
}

/** How this system opens the installed Studio. */
export function openLaunch(platform: NodeJS.Platform, install: StudioInstall): Launch {
  if (platform === "win32") return { file: install.studio, args: [] };
  if (platform === "linux") return vinegarLaunch(install, []);
  return { file: MAC_OPEN, args: ["-a", install.app] };
}

/**
 * Asks Studio to quit normally and waits until it has closed; false when it is still open at the
 * end of the wait (the person kept it open, or is still answering its save question). Still open
 * after {@link QUIT_RAISE_MS}, Studio is brought to the front once, so its save question shows.
 */
export async function quitStudio(deps: LaunchDeps, waitMs = QUIT_WAIT_MS): Promise<boolean> {
  if (!(await studioRunning(deps))) return true;
  for (const quit of await quitLaunches(deps)) await deps.run(quit.file, quit.args).catch(() => undefined);
  const asked = deps.now();
  const until = asked + waitMs;
  let raised = false;
  while (deps.now() < until) {
    await deps.sleep(QUIT_POLL_MS);
    if (!(await studioRunning(deps))) return true;
    if (raised || deps.now() - asked < QUIT_RAISE_MS) continue;
    raised = true;
    for (const raise of await raiseLaunches(deps)) await deps.run(raise.file, raise.args).catch(() => undefined);
  }
  return false;
}

/** How the opener starts a program: `spawn`'s shape, as far as it uses it. */
export type OpenerSpawn = (
  file: string,
  args: readonly string[],
  options: { detached: boolean; stdio: "ignore" },
) => { once(event: string, listener: (...args: never[]) => void): unknown; unref(): void };

/**
 * Starts a program detached from the backend, through no shell. Never hidden: Studio and the
 * `open` it goes through are apps that stay, and on Windows a hidden start opens the app's own main
 * window hidden too (its save questions and sign-in then can't be answered).
 */
export const systemOpener = (launch: Launch, start: OpenerSpawn = spawn): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = start(launch.file, launch.args, { detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
