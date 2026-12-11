/**
 * Which Linux desktop Genex runs on, told as one word of a fixed list, and whether it is Omarchy:
 * usage analytics carries both so the team can see which Linux setups people use. Read from the
 * session's environment, which the person (or their distribution) sets: anything outside the list
 * is `other`, so no free text a person typed ever leaves.
 */
import { StudioPlatform } from "./boot.ts";

/** The desktops Genex tells apart. Sent in analytics as `linux_desktop`: never rename a value. */
export const LinuxDesktop = {
  Hyprland: "hyprland",
  Gnome: "gnome",
  Kde: "kde",
  Xfce: "xfce",
  Cinnamon: "cinnamon",
  Mate: "mate",
  Lxqt: "lxqt",
  Lxde: "lxde",
  Budgie: "budgie",
  Pantheon: "pantheon",
  Cosmic: "cosmic",
  Unity: "unity",
  Deepin: "deepin",
  Sway: "sway",
  Niri: "niri",
  I3: "i3",
  /** A desktop name outside this list. */
  Other: "other",
  /** No desktop named: `XDG_CURRENT_DESKTOP` and `DESKTOP_SESSION` unset or empty. */
  None: "none",
} as const;
export type LinuxDesktop = (typeof LinuxDesktop)[keyof typeof LinuxDesktop];

/** A desktop name as sessions spell it, lowercased, to its word. A Map: `__proto__` is no name. */
const DESKTOP_NAMES: ReadonlyMap<string, LinuxDesktop> = new Map(
  Object.entries({
    hyprland: LinuxDesktop.Hyprland,
    gnome: LinuxDesktop.Gnome,
    "gnome-classic": LinuxDesktop.Gnome,
    "gnome-flashback": LinuxDesktop.Gnome,
    kde: LinuxDesktop.Kde,
    plasma: LinuxDesktop.Kde,
    "kde-plasma": LinuxDesktop.Kde,
    xfce: LinuxDesktop.Xfce,
    "x-cinnamon": LinuxDesktop.Cinnamon,
    cinnamon: LinuxDesktop.Cinnamon,
    mate: LinuxDesktop.Mate,
    lxqt: LinuxDesktop.Lxqt,
    lxde: LinuxDesktop.Lxde,
    budgie: LinuxDesktop.Budgie,
    "budgie-desktop": LinuxDesktop.Budgie,
    pantheon: LinuxDesktop.Pantheon,
    cosmic: LinuxDesktop.Cosmic,
    unity: LinuxDesktop.Unity,
    deepin: LinuxDesktop.Deepin,
    sway: LinuxDesktop.Sway,
    niri: LinuxDesktop.Niri,
    i3: LinuxDesktop.I3,
  }),
);

type SessionEnv = Readonly<Record<string, string | undefined>>;

/** The parts of a colon-separated desktop list (`ubuntu:GNOME`), trimmed and lowercased. */
function desktopParts(value: string | undefined): string[] {
  return (value ?? "")
    .split(":")
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part !== "");
}

/**
 * The desktop of this session: the first known name in `XDG_CURRENT_DESKTOP` (a distribution's
 * own name such as `ubuntu` comes before the desktop's), else `DESKTOP_SESSION`.
 */
export function linuxDesktop(env: SessionEnv): LinuxDesktop {
  const names = [...desktopParts(env.XDG_CURRENT_DESKTOP), ...desktopParts(env.DESKTOP_SESSION)];
  if (names.length === 0) return LinuxDesktop.None;
  const known = names.map((name) => DESKTOP_NAMES.get(name)).find((desktop) => desktop !== undefined);
  return known ?? LinuxDesktop.Other;
}

/** Omarchy sets `OMARCHY_PATH` for its whole session (its uwsm `env`), so every app it starts sees it. */
export function isOmarchy(env: SessionEnv): boolean {
  return (env.OMARCHY_PATH ?? "").trim() !== "";
}

/** The Linux facts analytics sends (through `AppAbout`); off Linux both are null. */
export function linuxSession(
  platform: string,
  env: SessionEnv,
): { linuxDesktop: LinuxDesktop | null; omarchy: boolean | null } {
  if (platform !== StudioPlatform.Linux) return { linuxDesktop: null, omarchy: null };
  return { linuxDesktop: linuxDesktop(env), omarchy: isOmarchy(env) };
}
