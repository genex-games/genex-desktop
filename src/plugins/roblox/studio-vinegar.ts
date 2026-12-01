/**
 * Roblox Studio on Linux runs under Wine through Vinegar (vinegarhq.org), the launcher that
 * downloads Studio and keeps its Wine prefix. This is what Genex knows of Vinegar's layout and how
 * it starts programs there; `studio-locate.ts` reads the disk with it.
 *
 * - Vinegar's data folder is `~/.var/app/org.vinegarhq.Vinegar/data/vinegar` for the Flatpak and
 *   `$XDG_DATA_HOME/vinegar` (`~/.local/share/vinegar`) for one installed on the system. In it:
 *   `versions/version-<hash>` holds `RobloxStudioBeta.exe` and `StudioMCP.exe`, `prefixes/studio` is
 *   Studio's Wine prefix and `kombucha/bin/wine` is the Wine that Vinegar downloads.
 * - Studio's Local AppData is `<data>/appdata` for a prefix Vinegar 1.9.2 or later made, and
 *   `drive_c/users/<name>/AppData/Local` inside the prefix for an older one.
 * - Studio itself starts through Vinegar (`vinegar run <Studio's arguments>`), which updates it and
 *   prepares the prefix. A Windows program beside it (StudioMCP.exe, Wine's taskkill) runs with
 *   Vinegar's Wine in Studio's prefix: on the system directly, in the Flatpak inside the running
 *   sandbox (`flatpak enter`), because a second sandbox would start a second Wine server on the
 *   same prefix.
 * - The Flatpak sees only Documents and Pictures, so a place elsewhere is shown to it with
 *   `--filesystem` when Genex starts it.
 *
 * Everything here is a pure builder of an argument list, never a shell string.
 */
import path from "node:path";

/** Vinegar's Flatpak, as Flathub names it. */
export const VINEGAR_FLATPAK_ID = "org.vinegarhq.Vinegar";
/** Studio's Windows program, in each version folder; Wine runs the same one on Linux. */
export const STUDIO_WINDOWS_EXE = "RobloxStudioBeta.exe";
/** Studio's MCP server beside it in Vinegar's version folder. */
export const VINEGAR_MCP_EXE = "StudioMCP.exe";
/** Where the Flatpak program is, in the order looked. */
export const FLATPAK_PROGRAMS = ["/usr/bin/flatpak", "/usr/local/bin/flatpak"] as const;
/** Where a Vinegar installed on the system is, before the person's own `~/.local/bin`. */
export const VINEGAR_PROGRAMS = ["/usr/bin/vinegar", "/usr/local/bin/vinegar"] as const;
const ENV_PROGRAM = "/usr/bin/env";
/** Wine's own program that asks a program's windows to close. */
const WINE_TASKKILL = "taskkill";
/** The drive Wine shows the whole Linux disk as. */
const WINE_ROOT_DRIVE = "Z:";
/** Vinegar's own word before Studio's arguments. */
const VINEGAR_RUN = "run";
/** What a Flatpak `--filesystem` path can't hold: `:` starts its options. */
const FLATPAK_PATH_UNSAFE = /[:\u0000-\u001f\u007f]/;
/**
 * Wine's environment for a program with no window of its own: no debug lines (they would mix into
 * an MCP stream), no Mono or Gecko install question, and no display to open a window on.
 */
const WINE_QUIET = ["WINEDEBUG=-all", "WINEDLLOVERRIDES=mscoree,mshtml=", "DISPLAY="] as const;

/** A Vinegar on this computer that holds Roblox Studio. */
export interface Vinegar {
  /** Vinegar's data folder. */
  data: string;
  /** Whether this Vinegar is the Flatpak, which runs everything in its own sandbox. */
  flatpak: boolean;
  /** The program that starts it: `flatpak` for the Flatpak, else `vinegar`; missing when it isn't found. */
  program?: string;
  /** Studio's Wine prefix. */
  prefix: string;
  /** Vinegar's Wine; missing when Vinegar uses another one. */
  wine?: string;
  /** Roblox's folder in Studio's Local AppData, as Linux spells it; missing until Studio has run once. */
  roblox?: string;
}

/** A program and its arguments, started without a shell. */
interface ProgramLaunch {
  file: string;
  args: string[];
}

/** Where Vinegar keeps its data, by the home folder and, for the system one, XDG_DATA_HOME. */
export function vinegarDataFolders(home: string, xdgData?: string): Array<{ data: string; flatpak: boolean }> {
  const flatpak = path.posix.join(home, ".var", "app", VINEGAR_FLATPAK_ID, "data", "vinegar");
  const system = [xdgData, path.posix.join(home, ".local", "share")]
    .filter((folder): folder is string => Boolean(folder))
    .map((folder) => path.posix.join(folder, "vinegar"));
  return [{ data: flatpak, flatpak: true }, ...[...new Set(system)].map((data) => ({ data, flatpak: false }))];
}

/** Vinegar's folders inside its data folder. */
export const vinegarFolders = (data: string) => ({
  versions: path.posix.join(data, "versions"),
  prefix: path.posix.join(data, "prefixes", "studio"),
  wine: path.posix.join(data, "kombucha", "bin", "wine"),
  /** Local AppData of a prefix Vinegar 1.9.2 or later made. */
  appData: path.posix.join(data, "appdata"),
  /** The users folder of the prefix, where an older prefix keeps each user's AppData. */
  users: path.posix.join(data, "prefixes", "studio", "drive_c", "users"),
});

/** A Linux path as a program under Wine names it: on drive Z:, with backslashes. */
export function winePath(file: string): string {
  return WINE_ROOT_DRIVE + file.replaceAll("/", "\\");
}

/**
 * A Windows program run with Vinegar's Wine in Studio's prefix, or undefined when Vinegar's Wine
 * isn't found. The Flatpak's runs inside its running sandbox, so it needs Studio (or Vinegar) open,
 * and never outside it: with no `flatpak` program found there is nothing to run.
 */
export function wineLaunch(vinegar: Vinegar, program: string, args: readonly string[]): ProgramLaunch | undefined {
  if (!vinegar.wine) return undefined;
  const line = [`WINEPREFIX=${vinegar.prefix}`, ...WINE_QUIET, vinegar.wine, program, ...args];
  if (!vinegar.flatpak) return { file: ENV_PROGRAM, args: line };
  if (!vinegar.program) return undefined;
  return { file: vinegar.program, args: ["enter", VINEGAR_FLATPAK_ID, ENV_PROGRAM, ...line] };
}

/** Wine's normal quit for every Studio window: taskkill without /F, as on Windows. */
export function vinegarQuitLaunch(vinegar: Vinegar): ProgramLaunch | undefined {
  return wineLaunch(vinegar, WINE_TASKKILL, ["/IM", STUDIO_WINDOWS_EXE]);
}

/**
 * Studio started through Vinegar with Studio's own arguments, or undefined when no Vinegar program
 * is found. `shown` is a folder the Flatpak must see (the place's): it reaches a Vinegar that isn't
 * running yet; one already running keeps the folders it started with.
 */
export function vinegarStudioLaunch(
  vinegar: Vinegar,
  args: readonly string[],
  shown?: string,
): ProgramLaunch | undefined {
  if (!vinegar.program) return undefined;
  if (!vinegar.flatpak) return { file: vinegar.program, args: [VINEGAR_RUN, ...args] };
  const show = shown && !FLATPAK_PATH_UNSAFE.test(shown) ? [`--filesystem=${shown}`] : [];
  return { file: vinegar.program, args: ["run", ...show, VINEGAR_FLATPAK_ID, VINEGAR_RUN, ...args] };
}
