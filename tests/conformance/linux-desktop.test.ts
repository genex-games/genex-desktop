/**
 * Which Linux desktop analytics names, and Omarchy: a word of a fixed list from the session's
 * environment, never the text a person set, and nothing off Linux.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { aboutProperties } from "../../src/renderer/analytics/start.ts";
import { isOmarchy, LinuxDesktop, linuxDesktop, linuxSession } from "../../src/shared/linux-desktop.ts";

describe("Linux desktop for analytics", () => {
  const cases: [string, Record<string, string | undefined>, LinuxDesktop][] = [
    ["Hyprland", { XDG_CURRENT_DESKTOP: "Hyprland" }, LinuxDesktop.Hyprland],
    ["Ubuntu's GNOME", { XDG_CURRENT_DESKTOP: "ubuntu:GNOME" }, LinuxDesktop.Gnome],
    ["KDE Plasma", { XDG_CURRENT_DESKTOP: "KDE" }, LinuxDesktop.Kde],
    ["Cinnamon", { XDG_CURRENT_DESKTOP: "X-Cinnamon" }, LinuxDesktop.Cinnamon],
    ["only DESKTOP_SESSION", { DESKTOP_SESSION: "sway" }, LinuxDesktop.Sway],
    ["nothing set", {}, LinuxDesktop.None],
    ["empty and spaces", { XDG_CURRENT_DESKTOP: " : ", DESKTOP_SESSION: "" }, LinuxDesktop.None],
    ["an unknown name", { XDG_CURRENT_DESKTOP: "MyOwnWM" }, LinuxDesktop.Other],
    ["free text a person typed", { XDG_CURRENT_DESKTOP: "/home/ann/secret project" }, LinuxDesktop.Other],
    ["a prototype key", { XDG_CURRENT_DESKTOP: "__proto__:constructor" }, LinuxDesktop.Other],
  ];
  for (const [name, env, expected] of cases) {
    it(`${name} → ${expected}`, () => assert.equal(linuxDesktop(env), expected));
  }

  it("Omarchy is its session's OMARCHY_PATH, set and not blank", () => {
    assert.equal(isOmarchy({ OMARCHY_PATH: "/home/ann/.local/share/omarchy" }), true);
    assert.equal(isOmarchy({ OMARCHY_PATH: "  " }), false);
    assert.equal(isOmarchy({}), false);
  });

  it("off Linux there is neither, whatever the environment says", () => {
    const env = { XDG_CURRENT_DESKTOP: "Hyprland", OMARCHY_PATH: "/x" };
    assert.deepEqual(linuxSession("darwin", env), { linuxDesktop: null, omarchy: null });
    assert.deepEqual(linuxSession("win32", env), { linuxDesktop: null, omarchy: null });
    assert.deepEqual(linuxSession("linux", env), { linuxDesktop: LinuxDesktop.Hyprland, omarchy: true });
  });

  it("every event carries them on Linux, and no such keys elsewhere", () => {
    const linux = aboutProperties({
      version: "0.2.14",
      platform: "linux",
      arch: "x64",
      linuxDesktop: LinuxDesktop.Hyprland,
      omarchy: true,
    });
    assert.deepEqual(linux, { os: "linux", arch: "x64", linux_desktop: "hyprland", omarchy: true });
    const mac = aboutProperties({
      version: "0.2.14",
      platform: "darwin",
      arch: "arm64",
      linuxDesktop: null,
      omarchy: null,
    });
    assert.deepEqual(mac, { os: "darwin", arch: "arm64" });
  });
});
