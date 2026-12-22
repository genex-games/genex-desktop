/**
 * Genex's own Node.js and npm, for a computer that has none.
 *
 * A web game builds with `npm run build`, and a new Mac or PC has no Node, as Arch and Omarchy have
 * no npm: the build exited 127 and the person was sent to install a developer tool before their
 * first game could show. So the app writes stand-ins named `node`, `npm` and `npx` that run a
 * Node of its own ({@link NodeRuntime}), and their folder goes last on the toolchain's PATH
 * (`toolchain.ts`): a Node the person installed is always found first and nothing changes for
 * them.
 *
 * Which Node that is depends on the system:
 *
 * - Linux and Windows: the app itself. Its program run with `ELECTRON_RUN_AS_NODE` is already
 *   what the harness, the plugins and the Genex CLI run on, and a build carries npm in its
 *   resources (`scripts/vendor-npm.ts`), so the stand-ins are written at start
 *   ({@link appRuntime}).
 * - macOS: the official Node.js, downloaded once (`node-download.ts`). A release is signed with
 *   the hardened runtime and no library-validation exemption (`build/entitlements.mac.plist`), so
 *   the app run as Node refuses every native add-on its own team did not sign, and Vite's bundler
 *   is one. The stand-ins are written once that Node is on disk ({@link startBuiltInTools}); their
 *   folder is on PATH from the start, since the sandbox remembers its PATH for as long as it lives.
 *
 * Layout:
 *
 *   <resources>/npm/bin/npm-cli.js   npm as the registry publishes it, without its manual
 *   <tools>/node-v<version>           macOS: the downloaded Node.js with its own npm
 *   <tools>/bin/node, npm, npx        the stand-ins (and `.cmd` twins on Windows, where a
 *                                     command prompt finds a tool by its PATHEXT name and Git Bash
 *                                     by its bare one)
 *   <tools>/global                    where this npm's `install -g` goes
 *
 * The stand-ins are written outside every folder an agent process may write, so no game's build can
 * change what `node` means for the next one. npm's own default for `install -g` is beside the
 * program it runs on, which here is the app itself (inside the signed bundle on a Mac): the
 * stand-ins name a folder of ours instead, unless the person's environment already names one. They
 * also keep npm from advising an upgrade of itself, which nobody can act on.
 *
 * What the app as Node is not: a program that loads native add-ons built for stock Node's ABI (the
 * app's differs), or one that reads `NODE_OPTIONS` in a release build (its fuse is off). A game
 * that needs either still wants a real Node, which wins once installed.
 */
import { chmod, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { StudioPlatform } from "../shared/boot.ts";
import { BuildTool } from "../shared/build-problem.ts";
import { SECOND_MS } from "../shared/duration.ts";
import { errorMessage } from "../shared/errors.ts";
import { pathExists, writeFileAtomicIfChanged } from "./fsx.ts";
import { shellQuote } from "./spawn.ts";
import { pathFor } from "./toolchain.ts";

/** The folder under the app's resources that holds the vendored npm. */
export const NPM_DIR = "npm";
/** The folder under the tools folder that goes on PATH. */
const BIN_DIR = "bin";
/** The folder under the tools folder that this npm installs global packages into. */
const GLOBAL_DIR = "global";
/** A stand-in anyone may run and only the person may change. */
const STAND_IN_MODE = 0o755;
/** The variable that makes the app's program run as Node. */
const RUN_AS_NODE = "ELECTRON_RUN_AS_NODE";
/** npm's setting for where `install -g` goes, as an environment variable. */
const NPM_PREFIX = "npm_config_prefix";
/** npm's setting that stops its "new version of npm" notice. */
const NPM_QUIET_UPDATES = "npm_config_update_notifier=false";

/** The commands the app stands in for. */
export const BuiltInTool = {
  Node: BuildTool.Node,
  Npm: BuildTool.Npm,
  Npx: "npx",
} as const;
export type BuiltInTool = (typeof BuiltInTool)[keyof typeof BuiltInTool];

/** npm's own entry scripts, by the command each stands behind; Node itself has none. */
const NPM_ENTRY = {
  [BuiltInTool.Npm]: "npm-cli.js",
  [BuiltInTool.Npx]: "npx-cli.js",
} as const;

/** The Node the stand-ins run. */
export interface NodeRuntime {
  /** The program that is Node. */
  program: string;
  /** The folder of the npm it runs: the one that holds `bin/npm-cli.js`. */
  npm: string;
  /** The program is the app's own, which is Node only while `ELECTRON_RUN_AS_NODE` is set. */
  appAsNode: boolean;
}

/** The app itself as the Node, with the npm a build vendors into `resources`. */
export const appRuntime = (resources: string, execPath: string = process.execPath): NodeRuntime => ({
  program: execPath,
  npm: path.join(resources, NPM_DIR),
  appAsNode: true,
});

/** Where the entry script for `tool` is in the npm folder `npm`, as `platform` writes paths. */
export function npmEntry(
  npm: string,
  tool: keyof typeof NPM_ENTRY = BuiltInTool.Npm,
  platform: NodeJS.Platform = process.platform,
): string {
  return pathFor(platform).join(npm, "bin", NPM_ENTRY[tool]);
}

/** The folder of the stand-ins under the `tools` folder: the one that goes on PATH. */
export const builtInBin = (tools: string): string => path.join(tools, BIN_DIR);

/** The version of the npm in `resources`, or null for a build that carries none. */
export async function vendoredNpmVersion(resources: string): Promise<string | null> {
  try {
    const manifest = JSON.parse(await readFile(path.join(resources, NPM_DIR, "package.json"), "utf8"));
    return typeof manifest.version === "string" ? manifest.version : null;
  } catch {
    return null;
  }
}

/** One stand-in file: its name in the bin folder and what it holds. */
export interface StandIn {
  name: string;
  content: string;
}

export interface StandInOptions {
  /** The Node the stand-ins run. */
  runtime: NodeRuntime;
  /** The folder the stand-ins and this npm's global packages live in. */
  tools: string;
  platform?: NodeJS.Platform;
}

/** A path as a POSIX shell takes it, also Git Bash on Windows, where a backslash would be an escape. */
const shellPath = (file: string, platform: NodeJS.Platform): string =>
  shellQuote(platform === StudioPlatform.Windows ? file.replaceAll("\\", "/") : file);

/** A path inside a batch file's double quotes: a `%` there would start a variable. */
const batchPath = (file: string): string => file.replaceAll("%", "%%");

/** The POSIX stand-in: the runtime's program as Node, with npm's script (`entry`) before the arguments. */
function shellStandIn(options: StandInOptions, entry: string | null, platform: NodeJS.Platform): string {
  const program = shellPath(options.runtime.program, platform);
  const run = options.runtime.appAsNode ? `${RUN_AS_NODE}=1 exec ${program}` : `exec ${program}`;
  if (!entry) return `#!/bin/sh\n${run} "$@"\n`;
  const global = shellPath(pathFor(platform).join(options.tools, GLOBAL_DIR), platform);
  return [
    "#!/bin/sh",
    // PREFIX is npm's own older name for the same folder.
    `[ -n "\${${NPM_PREFIX}:-}\${NPM_CONFIG_PREFIX:-}\${PREFIX:-}" ] || export ${NPM_PREFIX}=${global}`,
    `export ${NPM_QUIET_UPDATES}`,
    `${run} ${shellPath(entry, platform)} "$@"`,
    "",
  ].join("\n");
}

/** The batch variable that holds the stand-in's own folder, with its trailing backslash. */
const OWN_DIR = "dp0";

/**
 * A path as a batch file names it inside double quotes: from the stand-in's own folder where one
 * drive holds both, so the file spells out no account name. A command prompt reads a batch file
 * in the console's code page, where the UTF-8 bytes of a name like "Симеон" are other letters and
 * the path is not found; the folder's own path arrives as text the prompt already holds.
 */
function batchRef(file: string, bin: string): string {
  const relative = path.win32.relative(bin, file);
  return path.win32.isAbsolute(relative) ? batchPath(file) : `%${OWN_DIR}%${batchPath(relative)}`;
}

/**
 * The Windows stand-in a command prompt runs; `setlocal` keeps the variables out of the caller's
 * own. Its folder is read inside a called label, as npm's own shims do: read at the top level,
 * `%~dp0` is wrong when the prompt found the file through PATH by a quoted name.
 */
function batchStandIn(options: StandInOptions, entry: string | null): string {
  const bin = path.win32.join(options.tools, BIN_DIR);
  const program = `"${batchRef(options.runtime.program, bin)}"`;
  const npm = entry
    ? [
        `if not defined ${NPM_PREFIX} if not defined PREFIX set "${NPM_PREFIX}=${batchRef(path.win32.join(options.tools, GLOBAL_DIR), bin)}"`,
        `set ${NPM_QUIET_UPDATES}`,
        `${program} "${batchRef(entry, bin)}" %*`,
      ]
    : [`${program} %*`];
  const asNode = options.runtime.appAsNode ? [`set ${RUN_AS_NODE}=1`] : [];
  const findOwnDir = ["goto start", ":find_dp0", `set "${OWN_DIR}=%~dp0"`, "exit /b", ":start"];
  const lines = ["@echo off", ...findOwnDir, "setlocal", "call :find_dp0", ...asNode, ...npm, "exit /b %ERRORLEVEL%"];
  return [...lines, ""].join("\r\n");
}

/**
 * The stand-ins: `node`, `npm` and `npx` for a POSIX shell, and on Windows their `.cmd` twins as
 * well.
 */
export function standIns(options: StandInOptions): StandIn[] {
  const platform = options.platform ?? process.platform;
  const entries: Array<[BuiltInTool, string | null]> = [
    [BuiltInTool.Node, null],
    [BuiltInTool.Npm, npmEntry(options.runtime.npm, BuiltInTool.Npm, platform)],
    [BuiltInTool.Npx, npmEntry(options.runtime.npm, BuiltInTool.Npx, platform)],
  ];
  const shell = entries.map(([name, entry]) => ({ name, content: shellStandIn(options, entry, platform) }));
  if (platform !== StudioPlatform.Windows) return shell;
  const batch = entries.map(([name, entry]) => ({ name: `${name}.cmd`, content: batchStandIn(options, entry) }));
  return [...shell, ...batch];
}

export interface BuiltInToolsOptions {
  /** The folder the stand-ins' `bin` is made in: one no agent process may write. */
  tools: string;
  /** The Node they run. */
  runtime: NodeRuntime;
  platform?: NodeJS.Platform;
}

/**
 * Write the stand-ins and answer the folder to put on PATH; null for a runtime without its npm (a
 * test's build, or one made before this), which gets none rather than a `node` with no npm beside
 * it. A file already saying the same is left alone, so a second window writes nothing.
 */
export async function ensureBuiltInTools(options: BuiltInToolsOptions): Promise<string | null> {
  if (!(await pathExists(npmEntry(options.runtime.npm)))) return null;
  const bin = builtInBin(options.tools);
  await mkdir(bin, { recursive: true });
  for (const { name, content } of standIns(options)) {
    const file = path.join(bin, name);
    await writeFileAtomicIfChanged(file, content);
    await chmod(file, STAND_IN_MODE);
  }
  return bin;
}

/** Genex's own Node and npm for one start of the app. */
export interface BuiltInTools {
  /**
   * The folder to put on PATH now, or null when this start has no Node of its own. On a Mac that is
   * downloading, it is named before the stand-ins are in it: a process that starts meanwhile, and
   * the sandbox that remembers its PATH, find them there once they are written.
   */
  bin: string | null;
  /**
   * Ends when a download a build should wait for has ended, either way, or after
   * {@link DOWNLOAD_WAIT_MS}; at once when there is none.
   */
  settled: () => Promise<void>;
  /** Begin the download again when the last one failed; nothing while one runs or the Node is there. */
  retry: () => void;
}

export interface StartBuiltInToolsOptions {
  /** The folder the stand-ins and a downloaded Node live in: one no agent process may write. */
  tools: string;
  /** The app's resources, where a Linux or Windows build vendors npm. */
  resources: string;
  /** The app's own program; the running one by default. */
  execPath?: string;
  platform?: NodeJS.Platform;
  /** macOS: the downloaded Node under `tools` to run now, and whether it is the pinned release; or null. */
  installed?: (tools: string) => Promise<{ runtime: NodeRuntime; pinned: boolean } | null>;
  /** macOS: download the Node; absent in a launch that reaches no network, which then has none. */
  download?: (tools: string) => Promise<NodeRuntime | null>;
  /** macOS: does this computer have Node and npm of its own? A download starts only when it does not. */
  hasOwn?: () => Promise<boolean>;
  /** The stand-ins' folder became ready after the start: put it on the toolchain's PATH. */
  onReady?: (bin: string) => void;
  onLog?: (line: string) => void;
  /** Wait `ms`; a timer by default. */
  wait?: (ms: number) => Promise<unknown>;
}

const MESSAGE = {
  notSetUp: (why: string) => `[core] Genex's own Node and npm not set up: ${why}`,
} as const;

/** How long a build waits for a Mac's Node.js that is still downloading before it runs without it. */
export const DOWNLOAD_WAIT_MS = 90 * SECOND_MS;

/**
 * macOS: download the Node, write the stand-ins and report them. A Mac with Node and npm of its
 * own gets none, unless `replacing` an older download, which that Mac was building on.
 */
async function fetchRuntime(options: StartBuiltInToolsOptions, replacing: boolean): Promise<string | null> {
  if (!options.download) return null;
  if (!replacing && (await options.hasOwn?.())) return null;
  const runtime = await options.download(options.tools);
  if (!runtime) return null;
  const bin = await ensureBuiltInTools({ tools: options.tools, runtime });
  if (bin) options.onReady?.(bin);
  return bin;
}

/** No download: what `settled` and `retry` are then. */
const NO_DOWNLOAD = { settled: async () => {}, retry: () => {} } as const;

/**
 * macOS: the stand-ins run a downloaded Node.js. The pinned one already on disk is ready when
 * this returns. Otherwise the download runs behind the start: on a Mac without Node or npm of its
 * own, which builds wait for, or to replace an older download, which keeps running meanwhile.
 */
async function startDownloadedTools(
  options: StartBuiltInToolsOptions,
  logged: (err: unknown) => null,
): Promise<BuiltInTools> {
  const { tools } = options;
  const have = await (options.installed?.(tools) ?? Promise.resolve(null)).catch(logged);
  const written = have ? await ensureBuiltInTools({ tools, runtime: have.runtime }).catch(logged) : null;
  if (have?.pinned || !options.download) return { bin: written, ...NO_DOWNLOAD };
  const replacing = Boolean(have);
  const wait = options.wait ?? ((ms: number) => delay(ms, undefined, { ref: false }));
  let ready: string | null = null;
  let running: Promise<void> | null = null;
  const begin = (): Promise<void> => {
    running ??= fetchRuntime(options, replacing)
      .catch(logged)
      .then((bin) => {
        ready = bin;
        running = null;
      });
    return running;
  };
  void begin();
  return {
    bin: builtInBin(tools),
    settled: async () => {
      if (running && !replacing) await Promise.race([running, wait(DOWNLOAD_WAIT_MS)]);
    },
    retry: () => {
      if (!ready) void begin();
    },
  };
}

/**
 * Set up Genex's own Node and npm for this start. Linux and Windows: the stand-ins run the app
 * itself and are ready when this returns. macOS: they run a downloaded Node.js
 * ({@link startDownloadedTools}). Nothing here throws: a failure is logged and leaves no stand-ins.
 */
export async function startBuiltInTools(options: StartBuiltInToolsOptions): Promise<BuiltInTools> {
  const logged = (err: unknown): null => {
    options.onLog?.(MESSAGE.notSetUp(errorMessage(err)));
    return null;
  };
  if ((options.platform ?? process.platform) === StudioPlatform.Mac) return await startDownloadedTools(options, logged);
  const runtime = appRuntime(options.resources, options.execPath);
  return { bin: await ensureBuiltInTools({ tools: options.tools, runtime }).catch(logged), ...NO_DOWNLOAD };
}
