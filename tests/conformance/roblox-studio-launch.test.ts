/**
 * Opening a place in Roblox Studio and quitting Studio, as argument lists on a Mac and on Windows:
 * a local place with `--task EditFile --localPlaceFile`, a published place with
 * `--task EditPlace --placeId --universeId` (ids of digits only), never a shell string, and a quit
 * that is always the normal one, never forced. A Starting note in the plugin's storage lets the
 * button say Starting while Studio comes up.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  focusLaunch,
  type LaunchDeps,
  openLaunch,
  LaunchRefusal,
  markStarting,
  openPlaceLaunch,
  quitLaunch,
  QUIT_RAISE_MS,
  quitStudio,
  raiseLaunches,
  STARTING_MAX_MS,
  StudioLaunchError,
  startingNow,
  systemOpener,
} from "../../src/plugins/roblox/studio-launch.ts";
import type { PluginContext } from "../../src/plugin-sdk/index.d.ts";
import { openStudio, type PlaceActionDeps } from "../../src/plugins/roblox/place-actions.ts";
import type { StudioInstall } from "../../src/plugins/roblox/studio-locate.ts";
import { type Vinegar, vinegarQuitLaunch, wineLaunch, winePath } from "../../src/plugins/roblox/studio-vinegar.ts";
import { tmpDir } from "../helpers/tmp.ts";

const MAC: StudioInstall = {
  app: "/Applications/RobloxStudio.app",
  studio: "/Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio",
  plugins: "/Users/maker/Documents/Roblox/Plugins",
};
const WINDOWS_EXE = "C:\\Users\\maker\\AppData\\Local\\Roblox\\Versions\\version-abc123\\RobloxStudioBeta.exe";
const WINDOWS: StudioInstall = { app: WINDOWS_EXE, studio: WINDOWS_EXE, plugins: "C:\\Users\\maker\\Plugins" };
const MAC_PLACE = "/Users/maker/AI Games/sky-race/sky-race.rbxlx";
const WINDOWS_PLACE = "C:\\Users\\maker\\AI Games\\sky-race\\sky-race.rbxlx";

const FLATPAK_DATA = "/home/maker/.var/app/org.vinegarhq.Vinegar/data/vinegar";
const LINUX_EXE = `${FLATPAK_DATA}/versions/version-4e0d6381db804162/RobloxStudioBeta.exe`;
const FLATPAK_VINEGAR: Vinegar = {
  data: FLATPAK_DATA,
  flatpak: true,
  program: "/usr/bin/flatpak",
  prefix: `${FLATPAK_DATA}/prefixes/studio`,
  wine: `${FLATPAK_DATA}/kombucha/bin/wine`,
};
const SYSTEM_DATA = "/home/maker/.local/share/vinegar";
const SYSTEM_VINEGAR: Vinegar = {
  data: SYSTEM_DATA,
  flatpak: false,
  program: "/usr/bin/vinegar",
  prefix: `${SYSTEM_DATA}/prefixes/studio`,
  wine: `${SYSTEM_DATA}/kombucha/bin/wine`,
};
const linuxInstall = (vinegar?: Vinegar): StudioInstall => ({
  app: LINUX_EXE,
  studio: LINUX_EXE,
  plugins: `${FLATPAK_DATA}/appdata/Roblox/Plugins`,
  ...(vinegar ? { vinegar } : {}),
});
const LINUX_PLACE = "/home/maker/AI Games/sky-race/sky-race.rbxlx";
const WINE_QUIET = ["WINEDEBUG=-all", "WINEDLLOVERRIDES=mscoree,mshtml=", "DISPLAY="];

describe("Roblox Studio on Linux, through Vinegar", () => {
  it("opens a local place through Vinegar, named as Wine sees it, and shows the Flatpak the place's folder", () => {
    const place = "Z:\\home\\maker\\AI Games\\sky-race\\sky-race.rbxlx";
    assert.equal(winePath(LINUX_PLACE), place);
    assert.deepEqual(openPlaceLaunch("linux", linuxInstall(FLATPAK_VINEGAR), { file: LINUX_PLACE }), {
      file: "/usr/bin/flatpak",
      args: [
        "run",
        "--filesystem=/home/maker/AI Games/sky-race",
        "org.vinegarhq.Vinegar",
        "run",
        "--task",
        "EditFile",
        "--localPlaceFile",
        place,
      ],
    });
    assert.deepEqual(openPlaceLaunch("linux", linuxInstall(SYSTEM_VINEGAR), { file: LINUX_PLACE }), {
      file: "/usr/bin/vinegar",
      args: ["run", "--task", "EditFile", "--localPlaceFile", place],
    });
  });

  it("opens a published place and Studio alone through Vinegar", () => {
    const ids = { placeId: "1818", universeId: "2929" };
    const args = ["--task", "EditPlace", "--placeId", "1818", "--universeId", "2929"];
    assert.deepEqual(openPlaceLaunch("linux", linuxInstall(FLATPAK_VINEGAR), ids), {
      file: "/usr/bin/flatpak",
      args: ["run", "org.vinegarhq.Vinegar", "run", ...args],
    });
    assert.deepEqual(openLaunch("linux", linuxInstall(SYSTEM_VINEGAR)), { file: "/usr/bin/vinegar", args: ["run"] });
    assert.equal(focusLaunch("linux", linuxInstall(SYSTEM_VINEGAR)), undefined);
  });

  it("never hands Flatpak a folder whose name would read as an option", () => {
    const odd = "/home/maker/games:ro/sky-race.rbxlx";
    const launch = openPlaceLaunch("linux", linuxInstall(FLATPAK_VINEGAR), { file: odd });
    assert.ok(!launch.args.some((arg) => arg.startsWith("--filesystem")), "left to the person's own Flatpak setting");
  });

  it("refuses to open with no Vinegar program, and a place path that isn't Linux's", () => {
    const lost: Vinegar = { data: SYSTEM_DATA, flatpak: false, prefix: `${SYSTEM_DATA}/prefixes/studio` };
    for (const install of [linuxInstall(lost), linuxInstall()])
      assert.throws(
        () => openLaunch("linux", install),
        (error: unknown) => error instanceof StudioLaunchError && error.code === LaunchRefusal.NoVinegar,
      );
    for (const file of [WINDOWS_PLACE, "sky-race.rbxlx", "/home/maker/../x.rbxlx", "/home/maker/a\\b.rbxlx"])
      assert.throws(
        () => openPlaceLaunch("linux", linuxInstall(SYSTEM_VINEGAR), { file }),
        (error: unknown) => error instanceof StudioLaunchError && error.code === LaunchRefusal.BadFile,
        file,
      );
  });

  it("runs a Windows program with Vinegar's Wine in Studio's prefix: directly, or inside the Flatpak's running sandbox", () => {
    const mcp = `${SYSTEM_DATA}/versions/version-4e0d6381db804162/StudioMCP.exe`;
    assert.deepEqual(wineLaunch(SYSTEM_VINEGAR, mcp, []), {
      file: "/usr/bin/env",
      args: [`WINEPREFIX=${SYSTEM_VINEGAR.prefix}`, ...WINE_QUIET, SYSTEM_VINEGAR.wine, mcp],
    });
    assert.deepEqual(wineLaunch(FLATPAK_VINEGAR, mcp, []), {
      file: "/usr/bin/flatpak",
      args: [
        "enter",
        "org.vinegarhq.Vinegar",
        "/usr/bin/env",
        `WINEPREFIX=${FLATPAK_VINEGAR.prefix}`,
        ...WINE_QUIET,
        FLATPAK_VINEGAR.wine,
        mcp,
      ],
    });
    assert.equal(
      wineLaunch({ data: SYSTEM_DATA, flatpak: false, prefix: SYSTEM_VINEGAR.prefix }, mcp, []),
      undefined,
      "no Wine",
    );
    const { program: _lost, ...noFlatpak } = FLATPAK_VINEGAR;
    assert.equal(wineLaunch(noFlatpak, mcp, []), undefined, "the Flatpak's Wine never runs outside its sandbox");
  });

  it("quits with Wine's own taskkill, never forced", () => {
    const quit = vinegarQuitLaunch(SYSTEM_VINEGAR);
    assert.deepEqual(quit?.args.slice(-3), ["taskkill", "/IM", "RobloxStudioBeta.exe"]);
    assert.ok(!quit?.args.some((arg) => /^\/[FT]$/i.test(arg)), "never /F or /T");
  });

  it("says in words that Studio can't open when Vinegar's program isn't found, and starts nothing", async () => {
    const version = `${SYSTEM_DATA}/versions/version-4e0d6381db804162`;
    const folders = new Set([SYSTEM_DATA, `${SYSTEM_DATA}/versions`, version]);
    const opened: string[] = [];
    const deps: PlaceActionDeps = {
      platform: "linux",
      env: {},
      home: "/home/maker",
      fs: {
        lstat: async (file) => {
          if (folders.has(file)) return { file: false, directory: true, link: false, mtimeMs: 0 };
          const studio = file === `${version}/RobloxStudioBeta.exe`;
          return studio ? { file: true, directory: false, link: false, mtimeMs: 1 } : undefined;
        },
        realpath: async (file) => file,
        readdir: async (dir) => (dir === `${SYSTEM_DATA}/versions` ? ["version-4e0d6381db804162"] : []),
      },
      run: async () => ({ code: 1, stdout: "" }),
      open: async (launch) => {
        opened.push(launch.file);
      },
      sleep: async () => undefined,
      now: () => 0,
    };
    const answer = await openStudio(deps, { host: async () => undefined } as unknown as PluginContext);
    assert.equal(answer.opened, false);
    assert.match(answer.message, /Vinegar/);
    assert.deepEqual(opened, []);
  });

  it("asks the Studio found on this computer to quit, and waits until it has closed", async () => {
    let now = 0;
    let asked = false;
    const ran: Array<{ file: string; args: readonly string[] }> = [];
    const version = `${SYSTEM_DATA}/versions/version-4e0d6381db804162`;
    const folders = new Set([SYSTEM_DATA, `${SYSTEM_DATA}/versions`, version]);
    const files = new Set([`${version}/RobloxStudioBeta.exe`, `${SYSTEM_DATA}/kombucha/bin/wine`, "/usr/bin/vinegar"]);
    const deps: LaunchDeps = {
      platform: "linux",
      env: {},
      home: "/home/maker",
      fs: {
        lstat: async (file) => {
          if (folders.has(file)) return { file: false, directory: true, link: false, mtimeMs: 0 };
          return files.has(file) ? { file: true, directory: false, link: false, mtimeMs: 1 } : undefined;
        },
        realpath: async (file) => file,
        readdir: async (dir) => (dir === `${SYSTEM_DATA}/versions` ? ["version-4e0d6381db804162"] : []),
      },
      run: async (file, args) => {
        ran.push({ file, args });
        if (file === "/usr/bin/pgrep") return asked ? { code: 1, stdout: "" } : { code: 0, stdout: "20114\n" };
        if (args.includes("taskkill")) asked = true;
        return { code: 0, stdout: "" };
      },
      open: async () => undefined,
      sleep: async (ms) => {
        now += ms;
      },
      now: () => now,
    };
    assert.equal(await quitStudio(deps, 10_000), true);
    const quit = ran.find((launch) => launch.args.includes("taskkill"));
    assert.equal(quit?.file, "/usr/bin/env");
    assert.ok(quit?.args.includes(`WINEPREFIX=${SYSTEM_DATA}/prefixes/studio`));
  });
});

describe("opening a place in Roblox Studio", () => {
  it("opens a local place with EditFile and its full path as one argument, on both systems", () => {
    assert.deepEqual(openPlaceLaunch("darwin", MAC, { file: MAC_PLACE }), {
      file: MAC.studio,
      args: ["--task", "EditFile", "--localPlaceFile", MAC_PLACE],
    });
    assert.deepEqual(openPlaceLaunch("win32", WINDOWS, { file: WINDOWS_PLACE }), {
      file: WINDOWS_EXE,
      args: ["--task", "EditFile", "--localPlaceFile", WINDOWS_PLACE],
    });
  });

  it("opens a published place with EditPlace and both of its ids, on both systems", () => {
    const ids = { placeId: "4483381587", universeId: "1611231458" };
    const args = ["--task", "EditPlace", "--placeId", "4483381587", "--universeId", "1611231458"];
    assert.deepEqual(openPlaceLaunch("darwin", MAC, ids), { file: MAC.studio, args });
    assert.deepEqual(openPlaceLaunch("win32", WINDOWS, ids), { file: WINDOWS_EXE, args });
  });

  /** Ids that are not a published place's: each is refused before anything is started. */
  const BAD_IDS: Array<[string, { placeId: string; universeId: string }]> = [
    ["a letter", { placeId: "12a", universeId: "1" }],
    ["a flag", { placeId: "--task", universeId: "1" }],
    ["a minus", { placeId: "-1", universeId: "1" }],
    ["zero", { placeId: "0", universeId: "1" }],
    ["a leading zero", { placeId: "0123", universeId: "1" }],
    ["empty", { placeId: "", universeId: "1" }],
    ["a space", { placeId: "1 2", universeId: "1" }],
    ["too long", { placeId: "1".repeat(21), universeId: "1" }],
    ["a bad universe", { placeId: "1", universeId: "1;open -a Calculator" }],
    ["a decimal", { placeId: "1.5", universeId: "1" }],
  ];
  for (const [name, ids] of BAD_IDS)
    it(`refuses EditPlace with ${name}`, () => {
      for (const platform of ["darwin", "win32"] as const)
        assert.throws(
          () => openPlaceLaunch(platform, platform === "darwin" ? MAC : WINDOWS, ids),
          (error: unknown) => error instanceof StudioLaunchError && error.code === LaunchRefusal.BadIds,
        );
    });

  /** Place files that are not a full path of the system Studio runs on. */
  const BAD_FILES: Array<[NodeJS.Platform, string]> = [
    ["darwin", "sky-race.rbxlx"],
    ["darwin", "--task"],
    ["darwin", WINDOWS_PLACE],
    ["darwin", "/Users/maker/../other/sky-race.rbxlx"],
    ["darwin", "/Users/maker/sky\u0000race.rbxlx"],
    ["win32", MAC_PLACE],
    ["win32", "\\\\server\\share\\sky-race.rbxlx"],
    ["win32", "C:\\Users\\..\\sky-race.rbxlx"],
  ];
  for (const [platform, file] of BAD_FILES)
    it(`refuses ${JSON.stringify(file)} on ${platform}`, () => {
      assert.throws(
        () => openPlaceLaunch(platform, platform === "darwin" ? MAC : WINDOWS, { file }),
        (error: unknown) => error instanceof StudioLaunchError && error.code === LaunchRefusal.BadFile,
      );
    });

  it("brings an open Studio forward on a Mac without starting anything new, and has nothing to do on Windows", () => {
    assert.deepEqual(focusLaunch("darwin", MAC), { file: "/usr/bin/open", args: ["-a", MAC.app] });
    assert.equal(focusLaunch("win32", WINDOWS), undefined);
  });
});

describe("quitting Roblox Studio", () => {
  it("is the normal quit on both systems: a quit asked of Studio on a Mac, taskkill without /F on Windows", () => {
    const mac = quitLaunch("darwin", {}, 4530);
    assert.equal(mac.file, "/usr/bin/osascript");
    assert.ok(!mac.args.join(" ").match(/kill|-9|force/i), "never a kill");
    const windows = quitLaunch("win32", { SystemRoot: "C:\\Windows" });
    assert.equal(windows.file, "C:\\Windows\\System32\\taskkill.exe");
    assert.deepEqual(windows.args, ["/IM", "RobloxStudioBeta.exe"]);
    assert.ok(!windows.args.some((arg) => /^\/[FT]$/i.test(arg)), "never /F or /T");
  });

  /**
   * A Mac with several Studio processes (each place Genex opens starts one of its own). A quit
   * that names a process reaches that one; a quit addressed to Studio's app alone reaches only one
   * of them, as an Apple event by bundle id does.
   */
  function studiosOnAMac(pids: number[]) {
    const open = new Set(pids);
    const asked: number[] = [];
    let now = 0;
    const run = async (file: string, args: readonly string[]) => {
      if (file === "/usr/bin/pgrep")
        return open.size ? { code: 0, stdout: `${[...open].join("\n")}\n` } : { code: 1, stdout: "" };
      if (file !== "/usr/bin/osascript") throw new Error(`spawn ${file} ENOENT`);
      const named = Number(args.at(-1));
      const reached = open.has(named) ? named : [...open][0];
      if (reached !== undefined) {
        asked.push(reached);
        open.delete(reached);
      }
      return { code: 0, stdout: "" };
    };
    const deps: LaunchDeps = {
      platform: "darwin",
      env: {},
      home: "/Users/maker",
      fs: { lstat: async () => undefined, realpath: async (file) => file, readdir: async () => [] },
      run,
      open: async () => undefined,
      sleep: async (ms) => {
        now += ms;
      },
      now: () => now,
    };
    return { deps, open, asked };
  }

  it("asks every open Studio on a Mac to quit, each by its own process", async () => {
    const mac = studiosOnAMac([4530, 8620, 9114]);
    assert.equal(await quitStudio(mac.deps, 10_000), true, "every Studio closed");
    assert.deepEqual([...mac.asked].sort(), [4530, 8620, 9114]);
  });

  /**
   * A PC whose Studio waits on its save question for `closesAfterMs` once asked to close, its window
   * minimized behind Genex: what ran, and when.
   */
  function studioOnAPc(closesAfterMs: number) {
    let now = 0;
    let askedAt: number | null = null;
    const ran: Array<{ file: string; args: readonly string[]; at: number }> = [];
    const running = () => askedAt === null || now - askedAt < closesAfterMs;
    const deps: LaunchDeps = {
      platform: "win32",
      env: { SystemRoot: "C:\\Windows" },
      home: "C:\\Users\\maker",
      fs: { lstat: async () => undefined, realpath: async (file) => file, readdir: async () => [] },
      run: async (file, args) => {
        ran.push({ file, args, at: now });
        if (file.endsWith("tasklist.exe"))
          return { code: 0, stdout: running() ? '"RobloxStudioBeta.exe","5020","Console","1","1,056,380 K"\r\n' : "" };
        if (file.endsWith("taskkill.exe")) askedAt ??= now;
        return { code: 0, stdout: "" };
      },
      open: async () => undefined,
      sleep: async (ms) => {
        now += ms;
      },
      now: () => now,
    };
    const raised = () => ran.filter((launch) => launch.file.toLowerCase().endsWith("powershell.exe"));
    return { deps, ran, raised };
  }

  it("brings a Studio still open after it was asked to close to the front, once, so its save question shows", async () => {
    const pc = studioOnAPc(20_000);
    assert.equal(await quitStudio(pc.deps, 60_000), true, "the person answered, and Studio closed");
    const raised = pc.raised();
    assert.equal(raised.length, 1, "brought forward once");
    assert.ok((raised[0]?.at ?? 0) >= QUIT_RAISE_MS, "after Studio had a moment to close by itself");
    assert.ok(!pc.ran.some((launch) => launch.args.some((arg) => /^\/F$/i.test(arg))), "never forced");
  });

  it("brings nothing forward when Studio closes by itself, and nothing on a Mac with no Studio left", async () => {
    const pc = studioOnAPc(1_000);
    assert.equal(await quitStudio(pc.deps, 60_000), true);
    assert.deepEqual(pc.raised(), []);
    assert.deepEqual(
      await raiseLaunches({ ...pc.deps, platform: "darwin", run: async () => ({ code: 1, stdout: "" }) }),
      [],
    );
  });

  it("restores Studio's own windows only, with no shell string, by an encoded Windows PowerShell command", async () => {
    const [launch] = await raiseLaunches(studioOnAPc(0).deps);
    assert.equal(launch?.file, "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    const encoded = launch?.args.at(-1) ?? "";
    assert.deepEqual(launch?.args.slice(0, -1), ["-NoProfile", "-NonInteractive", "-EncodedCommand"]);
    const script = Buffer.from(encoded, "base64").toString("utf16le");
    assert.match(script, /Get-Process -Name 'RobloxStudioBeta'/);
    assert.match(script, /ShowWindow/);
    assert.doesNotMatch(script, /Stop-Process|CloseMainWindow|kill/i, "it only shows a window");
  });

  it("names the process as its own argument and never a kill", () => {
    const mac = quitLaunch("darwin", {}, 4530);
    assert.equal(mac.file, "/usr/bin/osascript");
    assert.equal(mac.args.at(-1), "4530", "the process, as one argument after the script");
    assert.ok(!mac.args.join(" ").match(/kill|-9|force/i), "never a kill");
  });
});

describe("the Mac's quit script", () => {
  it("compiles and runs, and asks nothing of a process that isn't Studio", {
    skip: process.platform !== "darwin" && "osascript and AppKit exist only on a Mac",
  }, async () => {
    // The test's own process isn't Studio, and pid 0 is no app: neither run can quit anything.
    for (const pid of [process.pid, 0]) {
      const launch = quitLaunch("darwin", {}, pid);
      const { stdout } = await promisify(execFile)(launch.file, launch.args, { timeout: 30_000 });
      assert.equal(stdout.trim(), "not-studio", `pid ${pid}`);
    }
  });
});

describe("the PC's raise", () => {
  it("runs under Windows PowerShell and, with no Studio open, does nothing", {
    skip: process.platform !== "win32" && "Windows PowerShell exists only on Windows",
  }, async () => {
    const [launch] = await raiseLaunches({
      platform: "win32",
      env: process.env,
      home: "",
      fs: { lstat: async () => undefined, realpath: async (file) => file, readdir: async () => [] },
      run: async () => ({ code: 0, stdout: "" }),
      open: async () => undefined,
      sleep: async () => undefined,
      now: () => 0,
    });
    assert.ok(launch);
    // A script that fails to parse or run exits non-zero, which execFile throws; PowerShell's
    // progress records on stderr are no failure.
    const { stdout } = await promisify(execFile)(launch.file, [...launch.args], { timeout: 60_000 });
    assert.equal(stdout.trim(), "", "it says nothing: it only shows windows");
  });
});

describe("starting a program", () => {
  it("never hides Studio's window: a detached app that stays opens its own", async () => {
    const seen: Array<{ windowsHide?: boolean; detached?: boolean }> = [];
    const spawner = (
      _file: string,
      _args: readonly string[],
      options: { windowsHide?: boolean; detached?: boolean },
    ) => {
      seen.push(options);
      return {
        once: (event: string, listener: () => void) => (event === "spawn" ? listener() : undefined),
        unref() {},
      };
    };
    await systemOpener({ file: "C:\\Roblox\\RobloxStudioBeta.exe", args: [] }, spawner);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.detached, true);
    assert.equal(seen[0]?.windowsHide, undefined, "Windows would open Studio's main window hidden");
  });

  it("passes every argument as it is, through no shell", async () => {
    const dir = await tmpDir("roblox-launch-");
    // A shell would run these in the test's working folder; the name holds no folder of its own.
    const marker = path.join(process.cwd(), "pwned-by-a-shell");
    // Windows file names can't hold | > < or ", so its line keeps cmd's own: & ^ and %VAR%.
    const name =
      process.platform === "win32"
        ? "a b & echo %PATH% ^ ;$(x)"
        : 'a b;$(touch pwned-by-a-shell) `touch pwned-by-a-shell` | & > "q"';
    const odd = path.join(dir, name);
    const script = "require('node:fs').writeFileSync(process.argv[1], 'ok')";
    await systemOpener({ file: process.execPath, args: ["-e", script, odd] });
    for (let tries = 0; tries < 100 && !existsSync(odd); tries++) await wait(50);
    assert.ok(existsSync(odd), "the argument reached the program as one string");
    assert.equal(existsSync(marker), false, "nothing in it ran as a command");
  });
});

describe("the Starting note", () => {
  it("holds for a while after Genex opens Studio, then lapses", async () => {
    const storage = await tmpDir("roblox-launch-");
    assert.equal(await startingNow(storage, 1_000), false, "nothing opened yet");
    await markStarting(storage, 1_000);
    assert.equal(await startingNow(storage, 1_000 + STARTING_MAX_MS - 1), true);
    assert.equal(await startingNow(storage, 1_000 + STARTING_MAX_MS), false);
    assert.equal(await startingNow(storage, 0), false, "a note from the future is no note");
  });
});
