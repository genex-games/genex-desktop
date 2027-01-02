/**
 * Genex's own Node and npm (`src/substrate/built-in-node.ts`): what the stand-ins say on each
 * system, that they are written once and only for a build that carries npm, and that they really
 * run: this test's own Node stands in for the app's program, which runs as Node the same way.
 * Then which Node a start picks: the app itself on Linux and Windows, a downloaded Node.js on a Mac.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import {
  appRuntime,
  DOWNLOAD_WAIT_MS,
  ensureBuiltInTools,
  type NodeRuntime,
  npmEntry,
  standIns,
  startBuiltInTools,
} from "../../src/substrate/built-in-node.ts";
import { toolchain, setBuiltInTools } from "../../src/substrate/toolchain.ts";
import { coreLite } from "../helpers/core-lite.ts";
import { makeResources } from "../helpers/resources.ts";
import { tmpDir } from "../helpers/tmp.ts";

const run = promisify(execFile);
const windows = process.platform === "win32";
/** The npm this test's Node came with: beside the program on Windows, under `lib` elsewhere. */
const ownNpm = [
  path.join(path.dirname(process.execPath), "node_modules", "npm"),
  path.join(path.dirname(process.execPath), "..", "lib", "node_modules", "npm"),
].find((dir) => existsSync(path.join(dir, "bin", "npm-cli.js")));

/** A fake npm that prints what it was started with and exits as asked. */
const ECHO_NPM = `
const out = {
  argv: process.argv.slice(2),
  runAsNode: process.env.ELECTRON_RUN_AS_NODE,
  prefix: process.env.npm_config_prefix ?? null,
  updateNotifier: process.env.npm_config_update_notifier ?? null,
};
console.log(JSON.stringify(out));
process.exit(Number(process.env.GENEX_TEST_EXIT ?? 0));
`;

/** A resources folder whose npm is `script`, an empty tools folder beside it, and this Node as the app's. */
async function fixture(script: string | null): Promise<{ resources: string; tools: string; runtime: NodeRuntime }> {
  const dir = await tmpDir("built-in-node-");
  // A space and a quote in the path, as a person's account name can put there.
  const resources = path.join(dir, "Genex's app", "resources");
  const tools = path.join(dir, "Genex's data", "tools");
  await mkdir(path.join(resources, "npm", "bin"), { recursive: true });
  if (script !== null) {
    await writeFile(npmEntry(path.join(resources, "npm")), script);
    await writeFile(path.join(resources, "npm", "bin", "npx-cli.js"), script);
  }
  return { resources, tools, runtime: appRuntime(resources) };
}

/** Run a stand-in the way a shell on this system finds it, with `env` over this process's own. */
async function start(bin: string, tool: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const merged: NodeJS.ProcessEnv = { ...process.env, ...env };
  for (const [key, value] of Object.entries(env)) if (value === undefined) delete merged[key];
  if (windows) return run(path.join(bin, `${tool}.cmd`), args, { env: merged, shell: true });
  return run(path.join(bin, tool), args, { env: merged });
}

const CLEAN_ENV = { npm_config_prefix: undefined, NPM_CONFIG_PREFIX: undefined, PREFIX: undefined };

describe("the stand-ins for node, npm and npx", () => {
  it("run the app's program as Node in a POSIX shell, npm's script first for npm and npx", () => {
    const files = standIns({
      runtime: appRuntime(
        "/Applications/Genex.app/Contents/Resources/app.asar.unpacked/dist/resources",
        "/Applications/Genex.app/Contents/MacOS/Genex",
      ),
      tools: "/Users/ada/Library/Application Support/Genex/tools",
      platform: "darwin",
    });
    assert.deepEqual(
      files.map((file) => file.name),
      ["node", "npm", "npx"],
    );
    assert.equal(
      files[0]?.content,
      "#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '/Applications/Genex.app/Contents/MacOS/Genex' \"$@\"\n",
    );
    const npm = files[1]?.content ?? "";
    assert.ok(
      npm.endsWith(
        "ELECTRON_RUN_AS_NODE=1 exec '/Applications/Genex.app/Contents/MacOS/Genex' " +
          "'/Applications/Genex.app/Contents/Resources/app.asar.unpacked/dist/resources/npm/bin/npm-cli.js' \"$@\"\n",
      ),
      npm,
    );
    assert.match(npm, /export npm_config_prefix='\/Users\/ada\/Library\/Application Support\/Genex\/tools\/global'/);
    assert.match(files[2]?.content ?? "", /npm\/bin\/npx-cli\.js' "\$@"\n$/);
  });

  it("quote a path a shell would otherwise read as code", () => {
    const [node] = standIns({ runtime: appRuntime("/r", "/opt/it's $(here)/genex"), tools: "/t", platform: "linux" });
    assert.equal(node?.content, "#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '/opt/it'\\''s $(here)/genex' \"$@\"\n");
  });

  it("come as a shell file and a .cmd file on Windows, each in its own path style", () => {
    const files = standIns({
      runtime: {
        program: "C:\\Users\\Ada 100%\\AppData\\Local\\genex\\app-0.2.18\\genex.exe",
        npm: "C:\\Users\\Ada 100%\\AppData\\Local\\genex\\app-0.2.18\\resources\\app.asar.unpacked\\dist\\resources\\npm",
        appAsNode: true,
      },
      tools: "C:\\Users\\Ada 100%\\AppData\\Roaming\\Genex\\tools",
      platform: "win32",
    });
    assert.deepEqual(
      files.map((file) => file.name),
      ["node", "npm", "npx", "node.cmd", "npm.cmd", "npx.cmd"],
    );
    // Git Bash: forward slashes, since a backslash would escape the next character.
    assert.equal(
      files[0]?.content,
      "#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec 'C:/Users/Ada 100%/AppData/Local/genex/app-0.2.18/genex.exe' \"$@\"\n",
    );
    // A command prompt: paths from the file's own folder, so no account name is spelled in it.
    assert.equal(
      files[3]?.content,
      [
        "@echo off",
        "goto start",
        ":find_dp0",
        'set "dp0=%~dp0"',
        "exit /b",
        ":start",
        "setlocal",
        "call :find_dp0",
        "set ELECTRON_RUN_AS_NODE=1",
        '"%dp0%..\\..\\..\\..\\Local\\genex\\app-0.2.18\\genex.exe" %*',
        "exit /b %ERRORLEVEL%",
        "",
      ].join("\r\n"),
    );
    const npm = files[4]?.content ?? "";
    assert.ok(
      npm.includes(
        '"%dp0%..\\..\\..\\..\\Local\\genex\\app-0.2.18\\genex.exe" ' +
          '"%dp0%..\\..\\..\\..\\Local\\genex\\app-0.2.18\\resources\\app.asar.unpacked\\dist\\resources\\npm\\bin\\npm-cli.js" %*\r\n',
      ),
      npm,
    );
    assert.ok(
      npm.includes(
        'if not defined npm_config_prefix if not defined PREFIX set "npm_config_prefix=%dp0%..\\global"\r\n',
      ),
      npm,
    );
  });

  it("spell no account name in a command prompt's file, which reads it in another code page", () => {
    const files = standIns({
      runtime: {
        program: "C:\\Users\\Симеон\\AppData\\Local\\genex\\app-0.2.18\\genex.exe",
        npm: "C:\\Users\\Симеон\\AppData\\Local\\genex\\app-0.2.18\\resources\\app.asar.unpacked\\dist\\resources\\npm",
        appAsNode: true,
      },
      tools: "C:\\Users\\Симеон\\AppData\\Roaming\\Genex\\tools",
      platform: "win32",
    });
    const batch = files.filter((entry) => entry.name.endsWith(".cmd"));
    assert.equal(batch.length, 3);
    for (const file of batch)
      assert.equal(
        [...file.content].every((letter) => letter.charCodeAt(0) < 128),
        true,
        file.name,
      );
  });

  it("name a program on another drive in full, and double a percent sign", () => {
    const files = standIns({
      runtime: { program: "D:\\Apps 100%\\genex.exe", npm: "D:\\Apps 100%\\npm", appAsNode: true },
      tools: "C:\\Users\\Ada\\AppData\\Roaming\\Genex\\tools",
      platform: "win32",
    });
    const node = files[3]?.content ?? "";
    assert.ok(node.includes('\r\n"D:\\Apps 100%%\\genex.exe" %*\r\n'), node);
  });
});

describe("the stand-ins for a Node that is not the app", () => {
  const runtime: NodeRuntime = {
    program: "/Users/ada/Library/Application Support/Genex/tools/node-v24.24.0/bin/node",
    npm: "/Users/ada/Library/Application Support/Genex/tools/node-v24.24.0/lib/node_modules/npm",
    appAsNode: false,
  };

  it("run that program as it is, with its own npm", () => {
    const files = standIns({
      runtime,
      tools: "/Users/ada/Library/Application Support/Genex/tools",
      platform: "darwin",
    });
    assert.equal(files[0]?.content, `#!/bin/sh\nexec '${runtime.program}' "$@"\n`);
    const npm = files[1]?.content ?? "";
    assert.ok(npm.endsWith(`\nexec '${runtime.program}' '${runtime.npm}/bin/npm-cli.js' "$@"\n`), npm);
    assert.match(npm, /export npm_config_prefix='\/Users\/ada\/Library\/Application Support\/Genex\/tools\/global'/);
  });

  it("set nothing that only the app reads, in a command prompt's file too", () => {
    const files = standIns({ runtime: { ...runtime, program: "C:\\n\\node.exe" }, tools: "C:\\t", platform: "win32" });
    const node = files[3]?.content ?? "";
    assert.equal(node.includes("ELECTRON_RUN_AS_NODE"), false);
    assert.ok(node.includes('\r\n"%dp0%..\\..\\n\\node.exe" %*\r\n'), node);
  });
});

describe("writing the stand-ins", () => {
  it("writes none for a build that carries no npm", async () => {
    const { tools, runtime } = await fixture(null);
    assert.equal(await ensureBuiltInTools({ tools, runtime }), null);
    await assert.rejects(stat(path.join(tools, "bin")));
  });

  it("writes them once, runnable, and leaves a file that already says the same alone", async () => {
    const { resources, tools, runtime } = await fixture(ECHO_NPM);
    const bin = await ensureBuiltInTools({ tools, runtime });
    assert.equal(bin, path.join(tools, "bin"));
    const node = path.join(tools, "bin", "node");
    const first = await stat(node);
    if (!windows) assert.equal(first.mode & 0o777, 0o755);
    assert.equal(await ensureBuiltInTools({ tools, runtime }), bin);
    assert.equal((await stat(node)).ino, first.ino, "the same file, not a rewritten one");
    // A new version of the app lives elsewhere: the stand-ins follow it.
    await ensureBuiltInTools({ tools, runtime: appRuntime(resources, "/somewhere/else/genex") });
    assert.match(await readFile(node, "utf8"), /somewhere\/else\/genex/);
  });
});

describe("a stand-in that is run", () => {
  it("starts npm's script as Node with the arguments as given, and ends with its exit code", async () => {
    const { tools, runtime } = await fixture(ECHO_NPM);
    const bin = (await ensureBuiltInTools({ tools, runtime })) ?? "";
    const { stdout } = await start(bin, "npm", ["run", "build", "--", "two words"], CLEAN_ENV);
    assert.deepEqual(JSON.parse(stdout), {
      argv: ["run", "build", "--", "two words"],
      runAsNode: "1",
      prefix: path.join(tools, "global"),
      updateNotifier: "false",
    });
    await assert.rejects(start(bin, "npx", ["x"], { ...CLEAN_ENV, GENEX_TEST_EXIT: "7" }), { code: 7 });
  });

  it("keeps the global folder the person's environment names", async () => {
    const { tools, runtime } = await fixture(ECHO_NPM);
    const bin = (await ensureBuiltInTools({ tools, runtime })) ?? "";
    const named = await start(bin, "npm", [], { ...CLEAN_ENV, npm_config_prefix: "/their/own" });
    assert.equal(JSON.parse(named.stdout).prefix, "/their/own");
    const older = await start(bin, "npm", [], { ...CLEAN_ENV, PREFIX: "/their/older" });
    assert.equal(JSON.parse(older.stdout).prefix, null, "npm reads PREFIX itself");
  });

  it("runs Node itself, and a real npm from a build's resources", {
    skip: !ownNpm && "this Node has no npm",
  }, async () => {
    const { tools, runtime } = await fixture(null);
    // The npm this Node came with stands in for the one a build vendors (scripts/vendor-npm.ts).
    await writeFile(
      npmEntry(runtime.npm),
      `require(${JSON.stringify(path.join(ownNpm ?? "", "bin", "npm-cli.js"))});\n`,
    );
    const bin = (await ensureBuiltInTools({ tools, runtime })) ?? "";
    assert.equal((await start(bin, "node", ["-p", "6*7"])).stdout.trim(), "42");
    const wanted = JSON.parse(await readFile(path.join(ownNpm ?? "", "package.json"), "utf8")).version;
    assert.equal((await start(bin, "npm", ["--version"], CLEAN_ENV)).stdout.trim(), wanted);
  });
});

describe("which Node a start picks", () => {
  /** A downloaded Node under `tools`: this test's Node as its program and a fake npm. */
  async function downloaded(tools: string, version = "0.0.0"): Promise<NodeRuntime> {
    const npm = path.join(tools, `node-v${version}`, "lib", "node_modules", "npm");
    await mkdir(path.join(npm, "bin"), { recursive: true });
    await writeFile(npmEntry(npm), ECHO_NPM);
    return { program: process.execPath, npm, appAsNode: false };
  }
  const never = () => new Promise<void>(() => {});

  it("is the app itself on Linux and Windows, ready when the start returns", async () => {
    for (const platform of ["linux", "win32"] as const) {
      const { resources, tools } = await fixture(ECHO_NPM);
      const refused = async () => assert.fail("only a Mac downloads");
      const built = await startBuiltInTools({ tools, resources, platform, download: refused, installed: refused });
      assert.equal(built.bin, path.join(tools, "bin"));
      await built.settled();
    }
  });

  it("is the pinned Node.js already downloaded on a Mac, never the app", async () => {
    const { resources, tools } = await fixture(ECHO_NPM);
    const runtime = await downloaded(tools);
    const built = await startBuiltInTools({
      tools,
      resources,
      platform: "darwin",
      installed: async () => ({ runtime, pinned: true }),
      download: async () => assert.fail("nothing to download"),
    });
    assert.equal(built.bin, path.join(tools, "bin"));
    if (!windows) {
      const { stdout } = await start(built.bin ?? "", "npm", ["ci"], CLEAN_ENV);
      assert.equal(JSON.parse(stdout).runAsNode, undefined, "a real Node is not told to be one");
    }
  });

  it("downloads on a Mac without Node of its own, behind the start, into a folder PATH names from the start", async () => {
    const { resources, tools } = await fixture(ECHO_NPM);
    const ready: string[] = [];
    let arrive = (): void => {};
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const built = await startBuiltInTools({
      tools,
      resources,
      platform: "darwin",
      installed: async () => null,
      hasOwn: async () => false,
      download: async () => {
        await arrived;
        return await downloaded(tools);
      },
      onReady: (bin) => ready.push(bin),
      wait: never,
    });
    // Whatever starts now, and the sandbox that remembers its PATH, already look in the folder.
    assert.equal(built.bin, path.join(tools, "bin"));
    await assert.rejects(stat(path.join(tools, "bin", "node")), "no stand-in before there is a Node");
    let waited = false;
    const build = built.settled().then(() => {
      waited = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(waited, false, "a build waits for the download");
    arrive();
    await build;
    assert.deepEqual(ready, [path.join(tools, "bin")]);
    assert.ok((await stat(path.join(tools, "bin", "node"))).isFile());
  });

  it("lets a build go on without a download that takes too long", async () => {
    const { resources, tools } = await fixture(ECHO_NPM);
    const waits: number[] = [];
    const built = await startBuiltInTools({
      tools,
      resources,
      platform: "darwin",
      installed: async () => null,
      hasOwn: async () => false,
      download: () => new Promise<null>(() => {}),
      wait: async (ms) => {
        waits.push(ms);
      },
    });
    await built.settled();
    assert.deepEqual(waits, [DOWNLOAD_WAIT_MS]);
  });

  it("downloads nothing on a Mac that has Node and npm, or in a launch that may not", async () => {
    const { resources, tools } = await fixture(ECHO_NPM);
    const base = { tools, resources, platform: "darwin" as const, installed: async () => null };
    const has = await startBuiltInTools({
      ...base,
      hasOwn: async () => true,
      download: async () => assert.fail("this Mac has its own"),
      onReady: () => assert.fail("nothing became ready"),
      wait: never,
    });
    await has.settled();
    const offline = await startBuiltInTools({ ...base, hasOwn: async () => false });
    await offline.settled();
    assert.equal(offline.bin, null);
    await assert.rejects(stat(path.join(tools, "bin")));
  });

  it("keeps an older downloaded Node running while the pinned one replaces it, whatever else the Mac has", async () => {
    const { resources, tools } = await fixture(ECHO_NPM);
    const older = await downloaded(tools, "0.0.1");
    let replaced = (_bin: string): void => {};
    const ready = new Promise<string>((resolve) => {
      replaced = resolve;
    });
    const built = await startBuiltInTools({
      tools,
      resources,
      platform: "darwin",
      installed: async () => ({ runtime: older, pinned: false }),
      // Found on PATH: the stand-ins of the older one.
      hasOwn: async () => true,
      download: () => downloaded(tools, "0.0.2"),
      onReady: (bin) => replaced(bin),
      wait: async () => assert.fail("no build waits while an older Node runs"),
    });
    assert.equal(built.bin, path.join(tools, "bin"));
    assert.match(await readFile(path.join(tools, "bin", "npm"), "utf8"), /node-v0\.0\.1/);
    await built.settled();
    assert.equal(await ready, path.join(tools, "bin"));
    assert.match(await readFile(path.join(tools, "bin", "npm"), "utf8"), /node-v0\.0\.2/);
  });

  it("logs a download that failed and tries again when asked, once", async () => {
    const { resources, tools } = await fixture(ECHO_NPM);
    const lines: string[] = [];
    const ready: string[] = [];
    let tries = 0;
    const built = await startBuiltInTools({
      tools,
      resources,
      platform: "darwin",
      installed: async () => null,
      hasOwn: async () => false,
      download: async () => {
        tries++;
        if (tries === 1) throw new Error("no network");
        return await downloaded(tools);
      },
      onReady: (bin) => ready.push(bin),
      onLog: (line) => lines.push(line),
      wait: never,
    });
    await built.settled();
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? "", /no network/);
    assert.deepEqual(ready, []);
    built.retry();
    built.retry();
    await built.settled();
    assert.deepEqual(ready, [path.join(tools, "bin")]);
    built.retry();
    await built.settled();
    assert.equal(tries, 2, "a Node that is there is not downloaded again");
  });
});

describe("the app at start", () => {
  it("puts its own Node and npm last on the PATH of what it runs, only in a build that carries npm", {
    skip: process.platform === "darwin" && "a Mac's own Node is downloaded, which a test's core never does",
  }, async () => {
    const without = await coreLite();
    assert.equal((await toolchain()).path.includes(without.core.layout.tools), false);
    await without.close();

    const resources = await makeResources();
    await mkdir(path.join(resources, "npm", "bin"), { recursive: true });
    await writeFile(npmEntry(path.join(resources, "npm")), ECHO_NPM);
    const lite = await coreLite({ resources });
    try {
      const bin = path.join(lite.core.layout.tools, "bin");
      assert.equal((await toolchain()).path.split(path.delimiter).at(-1), bin);
      const { stdout } = await start(bin, "npm", ["install"], CLEAN_ENV);
      assert.deepEqual(JSON.parse(stdout).argv, ["install"]);
    } finally {
      await lite.close();
      setBuiltInTools(null);
    }
  });
});
