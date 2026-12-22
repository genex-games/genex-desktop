/**
 * Genex's own Node and npm (`src/substrate/built-in-node.ts`): what the stand-ins say on each
 * system, that they are written once and only for a build that carries npm, and that they really
 * run: this test's own Node stands in for the app's program, which runs as Node the same way.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { ensureBuiltInTools, npmEntry, standIns } from "../../src/substrate/built-in-node.ts";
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

/** A resources folder whose npm is `script`, and an empty tools folder beside it. */
async function fixture(script: string | null): Promise<{ resources: string; tools: string }> {
  const dir = await tmpDir("built-in-node-");
  // A space and a quote in the path, as a person's account name can put there.
  const resources = path.join(dir, "Genex's app", "resources");
  const tools = path.join(dir, "Genex's data", "tools");
  await mkdir(path.join(resources, "npm", "bin"), { recursive: true });
  if (script !== null) {
    await writeFile(npmEntry(resources), script);
    await writeFile(path.join(resources, "npm", "bin", "npx-cli.js"), script);
  }
  return { resources, tools };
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
  it("run the app's program as Node on macOS and Linux, npm's script first for npm and npx", () => {
    const files = standIns({
      execPath: "/Applications/Genex.app/Contents/MacOS/Genex",
      resources: "/Applications/Genex.app/Contents/Resources/app.asar.unpacked/dist/resources",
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
    const [node] = standIns({ execPath: "/opt/it's $(here)/genex", resources: "/r", tools: "/t", platform: "linux" });
    assert.equal(node?.content, "#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '/opt/it'\\''s $(here)/genex' \"$@\"\n");
  });

  it("come as a shell file and a .cmd file on Windows, each in its own path style", () => {
    const files = standIns({
      execPath: "C:\\Users\\Ada 100%\\AppData\\Local\\genex\\app-0.2.18\\genex.exe",
      resources:
        "C:\\Users\\Ada 100%\\AppData\\Local\\genex\\app-0.2.18\\resources\\app.asar.unpacked\\dist\\resources",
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
    assert.equal(
      files[3]?.content,
      [
        "@echo off",
        "setlocal",
        "set ELECTRON_RUN_AS_NODE=1",
        '"C:\\Users\\Ada 100%%\\AppData\\Local\\genex\\app-0.2.18\\genex.exe" %*',
        "exit /b %ERRORLEVEL%",
        "",
      ].join("\r\n"),
    );
    const npm = files[4]?.content ?? "";
    assert.ok(
      npm.includes(
        '"C:\\Users\\Ada 100%%\\AppData\\Local\\genex\\app-0.2.18\\genex.exe" ' +
          '"C:\\Users\\Ada 100%%\\AppData\\Local\\genex\\app-0.2.18\\resources\\app.asar.unpacked\\dist\\resources\\npm\\bin\\npm-cli.js" %*\r\n',
      ),
      npm,
    );
    assert.ok(
      npm.includes(
        'if not defined npm_config_prefix if not defined PREFIX set "npm_config_prefix=C:\\Users\\Ada 100%%\\AppData\\Roaming\\Genex\\tools\\global"\r\n',
      ),
      npm,
    );
  });
});

describe("writing the stand-ins", () => {
  it("writes none for a build that carries no npm", async () => {
    const { resources, tools } = await fixture(null);
    assert.equal(await ensureBuiltInTools({ tools, resources }), null);
    await assert.rejects(stat(path.join(tools, "bin")));
  });

  it("writes them once, runnable, and leaves a file that already says the same alone", async () => {
    const { resources, tools } = await fixture(ECHO_NPM);
    const bin = await ensureBuiltInTools({ tools, resources });
    assert.equal(bin, path.join(tools, "bin"));
    const node = path.join(tools, "bin", "node");
    const first = await stat(node);
    if (!windows) assert.equal(first.mode & 0o777, 0o755);
    assert.equal(await ensureBuiltInTools({ tools, resources }), bin);
    assert.equal((await stat(node)).ino, first.ino, "the same file, not a rewritten one");
    // A new version of the app lives elsewhere: the stand-ins follow it.
    await ensureBuiltInTools({ tools, resources, execPath: "/somewhere/else/genex" });
    assert.match(await readFile(node, "utf8"), /somewhere\/else\/genex/);
  });
});

describe("a stand-in that is run", () => {
  it("starts npm's script as Node with the arguments as given, and ends with its exit code", async () => {
    const { resources, tools } = await fixture(ECHO_NPM);
    const bin = (await ensureBuiltInTools({ tools, resources })) ?? "";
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
    const { resources, tools } = await fixture(ECHO_NPM);
    const bin = (await ensureBuiltInTools({ tools, resources })) ?? "";
    const named = await start(bin, "npm", [], { ...CLEAN_ENV, npm_config_prefix: "/their/own" });
    assert.equal(JSON.parse(named.stdout).prefix, "/their/own");
    const older = await start(bin, "npm", [], { ...CLEAN_ENV, PREFIX: "/their/older" });
    assert.equal(JSON.parse(older.stdout).prefix, null, "npm reads PREFIX itself");
  });

  it("runs Node itself, and a real npm from a build's resources", {
    skip: !ownNpm && "this Node has no npm",
  }, async () => {
    const { resources, tools } = await fixture(null);
    // The npm this Node came with stands in for the one a build vendors (scripts/vendor-npm.ts).
    await writeFile(npmEntry(resources), `require(${JSON.stringify(path.join(ownNpm ?? "", "bin", "npm-cli.js"))});\n`);
    const bin = (await ensureBuiltInTools({ tools, resources })) ?? "";
    assert.equal((await start(bin, "node", ["-p", "6*7"])).stdout.trim(), "42");
    const wanted = JSON.parse(await readFile(path.join(ownNpm ?? "", "package.json"), "utf8")).version;
    assert.equal((await start(bin, "npm", ["--version"], CLEAN_ENV)).stdout.trim(), wanted);
  });
});

describe("the app at start", () => {
  it("puts its own Node and npm last on the PATH of what it runs, only in a build that carries npm", async () => {
    const without = await coreLite();
    assert.equal((await toolchain()).path.includes(without.core.layout.tools), false);
    await without.close();

    const resources = await makeResources();
    await mkdir(path.join(resources, "npm", "bin"), { recursive: true });
    await writeFile(npmEntry(resources), ECHO_NPM);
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
