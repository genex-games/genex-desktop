/**
 * Genex's own Node.js and npm, for a computer that has none.
 *
 * A web game builds with `npm run build`, and a new Mac or PC has no Node, as Arch and Omarchy have
 * no npm: the build exited 127 and the person was sent to install a developer tool before their
 * first game could show. The app is already a Node: its program run with `ELECTRON_RUN_AS_NODE`
 * is what the harness, the plugins and the Genex CLI run on. So a build carries npm in its
 * resources (`scripts/vendor-npm.ts`), and at start the app writes stand-ins named `node`, `npm`
 * and `npx` that run them. Their folder goes last on the toolchain's PATH
 * (`toolchain.ts`), so a Node the person installed is always found first and nothing changes for
 * them.
 *
 * Layout:
 *
 *   <resources>/npm/bin/npm-cli.js   npm as the registry publishes it, without its manual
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
 * What this Node is not: a program that loads native add-ons built for stock Node's ABI (the
 * app's differs), or one that reads `NODE_OPTIONS` in a release build (its fuse is off). A game
 * that needs either still wants a real Node, which wins once installed.
 */
import { chmod, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { StudioPlatform } from "../shared/boot.ts";
import { BuildTool } from "../shared/build-problem.ts";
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

/** Where the vendored npm's entry script for `tool` is, as `platform` writes paths. */
export function npmEntry(
  resources: string,
  tool: keyof typeof NPM_ENTRY = BuiltInTool.Npm,
  platform: NodeJS.Platform = process.platform,
): string {
  return pathFor(platform).join(resources, NPM_DIR, "bin", NPM_ENTRY[tool]);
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
  /** The program that runs as Node: the app's own. */
  execPath: string;
  /** The app's resources, where a build vendors npm. */
  resources: string;
  /** The folder the stand-ins and this npm's global packages live in. */
  tools: string;
  platform?: NodeJS.Platform;
}

/** A path as a POSIX shell takes it, also Git Bash on Windows, where a backslash would be an escape. */
const shellPath = (file: string, platform: NodeJS.Platform): string =>
  shellQuote(platform === StudioPlatform.Windows ? file.replaceAll("\\", "/") : file);

/** A path inside a batch file's double quotes: a `%` there would start a variable. */
const batchPath = (file: string): string => file.replaceAll("%", "%%");

/** The POSIX stand-in: the app's program as Node, with npm's script (`entry`) before the arguments. */
function shellStandIn(options: StandInOptions, entry: string | null, platform: NodeJS.Platform): string {
  const program = shellPath(options.execPath, platform);
  const run = `${RUN_AS_NODE}=1 exec ${program}`;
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

/** The Windows stand-in a command prompt runs; `setlocal` keeps the variables out of the caller's own. */
function batchStandIn(options: StandInOptions, entry: string | null): string {
  const program = `"${batchPath(options.execPath)}"`;
  const npm = entry
    ? [
        `if not defined ${NPM_PREFIX} if not defined PREFIX set "${NPM_PREFIX}=${batchPath(path.win32.join(options.tools, GLOBAL_DIR))}"`,
        `set ${NPM_QUIET_UPDATES}`,
        `${program} "${batchPath(entry)}" %*`,
      ]
    : [`${program} %*`];
  return ["@echo off", "setlocal", `set ${RUN_AS_NODE}=1`, ...npm, "exit /b %ERRORLEVEL%", ""].join("\r\n");
}

/**
 * The stand-ins: `node`, `npm` and `npx` for a POSIX shell, and on Windows their `.cmd` twins as
 * well.
 */
export function standIns(options: StandInOptions): StandIn[] {
  const platform = options.platform ?? process.platform;
  const entries: Array<[BuiltInTool, string | null]> = [
    [BuiltInTool.Node, null],
    [BuiltInTool.Npm, npmEntry(options.resources, BuiltInTool.Npm, platform)],
    [BuiltInTool.Npx, npmEntry(options.resources, BuiltInTool.Npx, platform)],
  ];
  const shell = entries.map(([name, entry]) => ({ name, content: shellStandIn(options, entry, platform) }));
  if (platform !== StudioPlatform.Windows) return shell;
  const batch = entries.map(([name, entry]) => ({ name: `${name}.cmd`, content: batchStandIn(options, entry) }));
  return [...shell, ...batch];
}

export interface BuiltInToolsOptions {
  /** The folder the stand-ins' `bin` is made in: one no agent process may write. */
  tools: string;
  /** The app's resources, where a build vendors npm. */
  resources: string;
  /** The app's own program; the running one by default. */
  execPath?: string;
  platform?: NodeJS.Platform;
}

/**
 * Write the stand-ins and answer the folder to put on PATH; null for a build without npm in its
 * resources (a test's, or one made before this), which gets none rather than a `node` with no npm
 * beside it. A file already saying the same is left alone, so a second window writes nothing.
 */
export async function ensureBuiltInTools(options: BuiltInToolsOptions): Promise<string | null> {
  if (!(await pathExists(npmEntry(options.resources)))) return null;
  const bin = builtInBin(options.tools);
  await mkdir(bin, { recursive: true });
  const files = standIns({ ...options, execPath: options.execPath ?? process.execPath });
  for (const { name, content } of files) {
    const file = path.join(bin, name);
    await writeFileAtomicIfChanged(file, content);
    await chmod(file, STAND_IN_MODE);
  }
  return bin;
}
