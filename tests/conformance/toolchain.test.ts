/**
 * The toolchain on Windows: no login shell, a `;`-separated PATH compared case-insensitively,
 * the registry's PATH for tools installed after Explorer started, and PATHEXT names. Every case
 * passes the platform, so it runs on any host; the last one reads the real registry on Windows.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  candidateDirs,
  envPath,
  executableNames,
  expandWindowsVariables,
  linuxPackageManagers,
  mergePathsFor,
  missingBuildTool,
  parseRegistryPath,
  parseRegistryValue,
  readLoginPath,
  readLoginVariable,
  readRegistryPath,
  resetToolchain,
  resolveToolchain,
  toolchain,
  toolsFor,
  setBuiltInTools,
  withEnvPath,
} from "../../src/substrate/toolchain.ts";
import { PackageManager } from "../../src/shared/boot.ts";

const WINDOWS_ENV = {
  APPDATA: "C:\\Users\\Ada\\AppData\\Roaming",
  LOCALAPPDATA: "C:\\Users\\Ada\\AppData\\Local",
  ProgramFiles: "C:\\Program Files",
  PATHEXT: ".COM;.EXE;.BAT;.CMD",
  Path: "C:\\Windows\\system32;C:\\Windows",
};

describe("a variable of the login shell", () => {
  it("is never asked for on Windows, nor by anything but a plain name", async () => {
    assert.equal(await readLoginVariable("HOME", "win32"), null);
    const marker = path.join(os.tmpdir(), `genex-login-variable-${process.pid}`);
    for (const name of ["", "1A", "A B", "A;touch x", `A$(touch ${marker})`, "A`id`", "A\nB", "A-B"])
      assert.equal(await readLoginVariable(name, "darwin"), null, JSON.stringify(name));
    assert.equal(existsSync(marker), false, "nothing ran in the shell");
  });

  it("reads what the shell has, and null for one it doesn't set", { skip: process.platform === "win32" }, async () => {
    const name = `GENEX_TEST_LOGIN_${process.pid}`;
    process.env[name] = "/opt/emsdk folder";
    try {
      assert.equal(await readLoginVariable(name), "/opt/emsdk folder");
      assert.equal(await readLoginVariable(`${name}_UNSET`), null);
    } finally {
      delete process.env[name];
    }
  });
});

describe("the toolchain on Windows", () => {
  it("never starts a login shell", async () => {
    assert.equal(await readLoginPath(1000, undefined, "win32"), null);
  });

  it("merges `;` PATHs case-insensitively, keeping drive roots and dropping trailing separators", () => {
    const merged = mergePathsFor("win32", "C:\\Tools\\;C:\\Windows", "c:\\tools;D:\\;C:\\Windows\\System32", "");
    assert.equal(merged, "C:\\Tools;C:\\Windows;D:\\;C:\\Windows\\System32");
    assert.equal(mergePathsFor("darwin", "/a/:/b", "/a"), "/a:/b");
  });

  it("names each tool by PATHEXT, and only by its own name elsewhere", () => {
    assert.deepEqual(executableNames("npm", "win32", { PATHEXT: ".EXE;.CMD" }), ["npm.exe", "npm.cmd"]);
    assert.deepEqual(executableNames("npm", "win32", {}), ["npm.com", "npm.exe", "npm.bat", "npm.cmd"]);
    assert.deepEqual(executableNames("npm", "darwin", { PATHEXT: ".EXE" }), ["npm"]);
  });

  it("reads PATH under any case and writes it back under one key", () => {
    assert.equal(envPath({ Path: "C:\\a" }), "C:\\a");
    assert.equal(envPath({ PATH: "/usr/bin" }), "/usr/bin");
    assert.deepEqual(withEnvPath({ Path: "C:\\a", HOME: "h" }, "C:\\b"), { HOME: "h", PATH: "C:\\b" });
  });

  it("looks where the Node installer, npm, pnpm, Volta, Bun and Scoop put themselves", () => {
    assert.deepEqual(candidateDirs("C:\\Users\\Ada", "win32", WINDOWS_ENV), [
      "C:\\Program Files\\nodejs",
      "C:\\Users\\Ada\\AppData\\Roaming\\npm",
      "C:\\Users\\Ada\\AppData\\Local\\pnpm",
      "C:\\Users\\Ada\\AppData\\Local\\Volta\\bin",
      "C:\\Users\\Ada\\.bun\\bin",
      "C:\\Users\\Ada\\scoop\\shims",
    ]);
  });

  it("reads one named value out of a registry key, and nothing for a name it only contains", () => {
    const output = [
      "",
      "HKEY_CURRENT_USER\\Environment",
      "    OLD_LINUX_MULTIARCH_ROOT    REG_SZ    C:\\Old\\",
      "    LINUX_MULTIARCH_ROOT    REG_SZ    C:\\UnrealToolchains\\v26_clang-20.1.8-rockylinux8\\",
      "",
    ].join("\r\n");
    assert.equal(
      parseRegistryValue(output, "LINUX_MULTIARCH_ROOT"),
      "C:\\UnrealToolchains\\v26_clang-20.1.8-rockylinux8\\",
    );
    assert.equal(parseRegistryValue(output, "MULTIARCH_ROOT"), null);
    assert.equal(
      parseRegistryValue("ERROR: The system was unable to find the specified registry key or value.", "X"),
      null,
    );
  });

  it("reads the registry's PATH value and expands its variables", () => {
    const output = [
      "",
      "HKEY_CURRENT_USER\\Environment",
      "    Path    REG_EXPAND_SZ    %USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps;%APPDATA%\\npm",
      "",
    ].join("\r\n");
    const value = parseRegistryPath(output);
    assert.equal(value, "%USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps;%APPDATA%\\npm");
    assert.equal(parseRegistryPath("ERROR: The system was unable to find the specified registry key or value."), null);
    assert.equal(
      expandWindowsVariables(value ?? "", { userprofile: "C:\\Users\\Ada", APPDATA: "C:\\R" }),
      "C:\\Users\\Ada\\AppData\\Local\\Microsoft\\WindowsApps;C:\\R\\npm",
    );
    assert.equal(expandWindowsVariables("%NOT_SET%\\bin", {}), "%NOT_SET%\\bin");
  });

  it("finds node.exe and npm.cmd along the process PATH, then the registry's, without asking a login shell", async () => {
    let askedLogin = false;
    const nodeDir = "C:\\Program Files\\nodejs";
    const tools = await resolveToolchain({
      platform: "win32",
      home: "C:\\Users\\Ada",
      env: WINDOWS_ENV,
      loginPath: async () => {
        askedLogin = true;
        return "/bin";
      },
      registryPath: async () => `C:\\Windows;${nodeDir};C:\\Users\\Ada\\AppData\\Roaming\\npm`,
      executable: async (file) => [`${nodeDir}\\node.exe`, `${nodeDir}\\npm.cmd`].includes(file),
    });
    assert.equal(askedLogin, false);
    assert.equal(tools.fromLoginShell, false);
    assert.equal(tools.found.node, `${nodeDir}\\node.exe`);
    assert.equal(tools.found.npm, `${nodeDir}\\npm.cmd`);
    assert.equal(tools.found.pnpm, undefined);
    assert.equal(
      tools.path,
      `C:\\Windows\\system32;C:\\Windows;${nodeDir};C:\\Users\\Ada\\AppData\\Roaming\\npm`,
      "the process PATH first, the registry's new entries after it, each once",
    );
  });

  it("reads the machine and user PATH from the real registry", {
    skip: process.platform !== "win32" && "Windows registry only",
  }, async () => {
    const value = await readRegistryPath();
    assert.ok(value, "the registry holds a PATH");
    assert.match(value, /\\system32/i);
    assert.doesNotMatch(value, /%SystemRoot%/i, "variables are expanded");
  });
});

describe("Genex's own Node and npm on the toolchain", () => {
  const builtIn = "/Users/ada/Library/Application Support/Genex/tools/bin";
  const mac = {
    platform: "darwin" as const,
    home: "/Users/ada",
    env: {},
    envPath: "/usr/bin:/bin",
    developerDir: async () => "/Library/Developer/CommandLineTools",
  };

  it("are found on a computer with none, their folder the last on PATH", async () => {
    const tools = await resolveToolchain({
      ...mac,
      builtIn,
      loginPath: async () => "/usr/bin:/bin",
      executable: async (file) => [`${builtIn}/node`, `${builtIn}/npm`].includes(file),
    });
    assert.equal(tools.path.split(":").at(-1), builtIn);
    assert.equal(tools.found.node, `${builtIn}/node`);
    assert.equal(tools.found.npm, `${builtIn}/npm`);
  });

  it("never stand before the person's own, wherever theirs is found", async () => {
    const own = ["/opt/homebrew/bin/node", "/usr/sbin/npm"];
    const tools = await resolveToolchain({
      ...mac,
      builtIn,
      // A login shell that already lists the folder still gets it last.
      loginPath: async () => `${builtIn}:/usr/bin`,
      executable: async (file) => ["/opt/homebrew/bin", ...own, `${builtIn}/node`, `${builtIn}/npm`].includes(file),
    });
    assert.equal(tools.path.split(":").at(-1), builtIn);
    assert.equal(tools.path.split(":").filter((dir) => dir === builtIn).length, 1);
    assert.deepEqual([tools.found.node, tools.found.npm], own);
  });

  it("go last on Windows too, found by their .cmd names", async () => {
    const dir = "C:\\Users\\Ada\\AppData\\Roaming\\Genex\\tools\\bin";
    const tools = await resolveToolchain({
      platform: "win32",
      home: "C:\\Users\\Ada",
      env: WINDOWS_ENV,
      builtIn: dir,
      registryPath: async () => "C:\\Windows",
      executable: async (file) => [`${dir}\\node.cmd`, `${dir}\\npm.cmd`].includes(file),
    });
    assert.equal(tools.path.split(";").at(-1), dir);
    assert.equal(tools.found.node, `${dir}\\node.cmd`);
    assert.equal(tools.found.npm, `${dir}\\npm.cmd`);
  });

  it("join every later answer once the app has written them, and leave when it has none", async () => {
    const deps = { ...mac, loginPath: async () => "/usr/bin", executable: async () => false };
    try {
      setBuiltInTools(builtIn);
      assert.equal((await toolchain(deps)).path.split(":").at(-1), builtIn);
      assert.equal((await resolveToolchain({ ...deps, builtIn: null })).path.includes(builtIn), false);
      setBuiltInTools(null);
      assert.equal((await toolchain(deps)).path.includes(builtIn), false);
    } finally {
      setBuiltInTools(null);
      resetToolchain();
    }
  });
});

describe("the toolchain's git on a Mac", () => {
  const OWN = "/Applications/Genex.app/Contents/Resources/app.asar.unpacked/dist/resources/git/bin";
  const resolveWith = (loginPath: string, files: readonly string[]) =>
    resolveToolchain({
      platform: "darwin",
      home: "/Users/nobody",
      envPath: `${OWN}:/usr/bin:/bin`,
      loginPath: async () => loginPath,
      executable: async (file) => files.includes(file),
      developerDir: async () => null,
    });

  it("runs the app's own git where the login shell's is Apple's stand-in", async () => {
    const tools = await resolveWith("/usr/bin:/bin:/Users/nobody/.nvm/bin", ["/usr/bin/git", `${OWN}/git`]);
    assert.equal(tools.path, `${OWN}:/usr/bin:/bin:/Users/nobody/.nvm/bin:/usr/sbin:/sbin`);
  });

  it("keeps the login shell's own git, and its order, where it runs", async () => {
    const files = ["/opt/homebrew/bin/git", "/usr/bin/git", `${OWN}/git`];
    const tools = await resolveWith("/opt/homebrew/bin:/usr/bin:/bin", files);
    assert.equal(tools.path, `/opt/homebrew/bin:/usr/bin:/bin:${OWN}:/usr/sbin:/sbin`);
  });
});

describe("a program a game's build lacks", () => {
  it("reads the tools a command runs on: its package manager, and Node under all but Bun", () => {
    assert.deepEqual(toolsFor("npm run build"), ["node", "npm"]);
    assert.deepEqual(toolsFor("  pnpm install"), ["node", "pnpm"]);
    assert.deepEqual(toolsFor("yarn build"), ["node", "yarn"]);
    assert.deepEqual(toolsFor("bun run build"), ["bun"]);
    assert.deepEqual(toolsFor("node build.mjs"), ["node"]);
    for (const other of ["vite build", "make", "", null, undefined, "npmx run build"])
      assert.deepEqual(toolsFor(other), [], String(other));
  });

  it("on Arch with Node but no npm, names npm and the one pacman command that installs it", () => {
    const missing = missingBuildTool(["node", "npm"], { node: "/usr/bin/node" }, "linux", [PackageManager.Pacman]);
    assert.deepEqual(missing, {
      tool: "npm",
      installCommands: [{ manager: PackageManager.Pacman, command: "sudo pacman -S npm" }],
      page: null,
    });
  });

  it("on Linux with no Node at all, installs npm, which brings Node, for every manager when none was found", () => {
    const missing = missingBuildTool(["node", "npm"], {}, "linux");
    assert.equal(missing?.tool, "node");
    assert.deepEqual(
      missing?.installCommands.map((install) => install.command),
      ["sudo apt install npm", "sudo dnf install npm", "sudo pacman -S npm"],
    );
  });

  it("on macOS and Windows, and for a tool no distribution packages, points to its download page", () => {
    assert.deepEqual(missingBuildTool(["node", "npm"], {}, "darwin"), {
      tool: "node",
      installCommands: [],
      page: "https://nodejs.org/en/download",
    });
    assert.equal(
      missingBuildTool(["node", "npm"], { node: "C:\\node\\node.exe" }, "win32")?.page,
      "https://nodejs.org/en/download",
    );
    assert.deepEqual(missingBuildTool(["node", "pnpm"], { node: "/usr/bin/node" }, "linux", [PackageManager.Apt]), {
      tool: "pnpm",
      installCommands: [],
      page: "https://pnpm.io/installation",
    });
  });

  it("names nothing when every tool is there", () => {
    assert.equal(missingBuildTool(["node", "npm"], { node: "/usr/bin/node", npm: "/usr/bin/npm" }, "linux"), null);
    assert.equal(missingBuildTool([], {}, "linux"), null);
  });

  it("offers the command only for the package managers this system has", () => {
    assert.deepEqual(
      linuxPackageManagers((command) => command === "pacman"),
      [PackageManager.Pacman],
    );
    assert.deepEqual(
      linuxPackageManagers(() => false),
      [],
    );
  });
});
