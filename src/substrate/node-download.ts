/**
 * The official Node.js for a Mac that has none (`built-in-node.ts` says why a Mac cannot use the
 * app itself as its Node).
 *
 * The archive is nodejs.org's own release, pinned here by size and SHA-256 and fetched by the same
 * resumable downloader the local models use (`bonsai/download.ts`): nothing is unpacked until the
 * digest matches. Only the program, its npm and its licence are unpacked, by macOS's own `tar`,
 * into a staging folder that is renamed into place whole, so a folder that exists is a complete
 * Node. The program keeps the signature Node.js gave it, whose entitlements let it load the
 * native add-ons a web game's tools are made of.
 *
 * Layout under the tools folder:
 *
 *   node-v<version>/bin/node
 *   node-v<version>/lib/node_modules/npm
 *   node-v<version>/LICENSE
 *
 * Bump {@link NODE_RELEASE} by hand: the version, and each archive's bytes and digest from that
 * release's SHASUMS256.txt.
 */
import { execFile } from "node:child_process";
import { mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { MINUTE_MS } from "../shared/duration.ts";
import { download } from "./bonsai/download.ts";
import type { DownloadFile } from "./bonsai/manifest.ts";
import { type NodeRuntime, npmEntry } from "./built-in-node.ts";
import { pathExists, renameFolder } from "./fsx.ts";

const exec = promisify(execFile);

/** macOS's own archive tool; it reads an xz tarball by what the file is. */
const TAR = "/usr/bin/tar";
/** How long unpacking the program and npm may take. */
const UNPACK_TIMEOUT_MS = 2 * MINUTE_MS;
/** What a folder of a downloaded Node is named before its version. */
const HOME_PREFIX = "node-v";
/** Where the archive waits, under the tools folder, until it is unpacked. */
const DOWNLOADS_DIR = "downloads";
/** What the staging folder adds to the home's name. */
const STAGING_SUFFIX = ".staging";
/** The parts of the release that are unpacked, as paths under its root folder. */
const MEMBERS = ["bin/node", "lib/node_modules/npm", "LICENSE"] as const;

/** The processors Node.js publishes a macOS build for, as `process.arch` names them. */
export const NodeArch = {
  Arm64: "arm64",
  X64: "x64",
} as const;
export type NodeArch = (typeof NodeArch)[keyof typeof NodeArch];

const NODE_VERSION = "24.24.0";
const releaseFile = (arch: NodeArch): string => `node-v${NODE_VERSION}-darwin-${arch}.tar.xz`;
const releaseUrl = (arch: NodeArch): string => `https://nodejs.org/dist/v${NODE_VERSION}/${releaseFile(arch)}`;

/** The Node.js release a Mac gets, and its archive for each processor. */
export const NODE_RELEASE = {
  version: NODE_VERSION,
  archives: {
    [NodeArch.Arm64]: {
      name: releaseFile(NodeArch.Arm64),
      url: releaseUrl(NodeArch.Arm64),
      bytes: 27_558_640,
      sha256: "b44dda7ea8b483f634fc68905757ce3f75f20a52467d748a12dfc364eb605960",
    },
    [NodeArch.X64]: {
      name: releaseFile(NodeArch.X64),
      url: releaseUrl(NodeArch.X64),
      bytes: 29_432_404,
      sha256: "9f749d88dc6e897408052afabe47634f9543b3f79a1e019324cbc8adba4c4862",
    },
  },
} as const satisfies { version: string; archives: Record<NodeArch, DownloadFile> };

/** The folder a downloaded Node of `version` lives in, under the tools folder. */
export const nodeHome = (tools: string, version: string = NODE_RELEASE.version): string =>
  path.join(tools, `${HOME_PREFIX}${version}`);

/** The Node in `home`, as the stand-ins run it. */
const runtimeIn = (home: string): NodeRuntime => ({
  program: path.join(home, "bin", "node"),
  npm: path.join(home, "lib", "node_modules", "npm"),
  appAsNode: false,
});

/** The downloaded Node under `tools`, or null while there is none. */
export async function installedNode(
  tools: string,
  version: string = NODE_RELEASE.version,
): Promise<NodeRuntime | null> {
  const runtime = runtimeIn(nodeHome(tools, version));
  const complete = (await pathExists(runtime.program)) && (await pathExists(npmEntry(runtime.npm)));
  return complete ? runtime : null;
}

/** The archive of the pinned release for `arch`, or null for a processor Node.js has no macOS build for. */
export function nodeArchive(arch: string): DownloadFile | null {
  const known = Object.values(NodeArch).find((name) => name === arch);
  return known ? NODE_RELEASE.archives[known] : null;
}

/** Unpack `members` of `archive`, without the release's own root folder, into `stage`. */
async function tarUnpack(archive: string, stage: string, members: string[], signal: AbortSignal): Promise<void> {
  await exec(TAR, ["-xf", archive, "-C", stage, "--strip-components", "1", ...members], {
    signal,
    timeout: UNPACK_TIMEOUT_MS,
  });
}

export interface NodeDownloadOptions {
  /** The folder the Node goes under: one no agent process may write. */
  tools: string;
  signal: AbortSignal;
  /** This Mac's processor; the running one by default. */
  arch?: string;
  /** The archive to get; the pinned release's for `arch` by default. */
  archive?: DownloadFile | null;
  /** The version the archive holds, which names its folder. */
  version?: string;
  /** Get `archive` into `directory`, verified, and answer where it is. */
  fetchArchive?: (archive: DownloadFile, directory: string, signal: AbortSignal) => Promise<string>;
  /** Unpack `members` of `archive` into `stage`. */
  unpack?: (archive: string, stage: string, members: string[], signal: AbortSignal) => Promise<void>;
}

/** Remove the folders of other versions' Nodes and their staging: only the pinned one is kept. */
async function removeOtherNodes(tools: string, keep: string): Promise<void> {
  const names = await readdir(tools).catch(() => []);
  const stale = names.filter((name) => name.startsWith(HOME_PREFIX) && name !== keep);
  for (const name of stale) await rm(path.join(tools, name), { recursive: true, force: true });
}

/**
 * Download the pinned Node.js into the tools folder and answer it; the one already there when it is
 * complete, and null for a processor Node.js publishes no macOS build for. Throws when the archive
 * cannot be had or does not match its digest; what was downloaded so far stays for the next try.
 */
export async function downloadNode(options: NodeDownloadOptions): Promise<NodeRuntime | null> {
  const version = options.version ?? NODE_RELEASE.version;
  const installed = await installedNode(options.tools, version);
  if (installed) return installed;
  const archive = options.archive === undefined ? nodeArchive(options.arch ?? process.arch) : options.archive;
  if (!archive) return null;
  const fetchArchive =
    options.fetchArchive ?? ((file, directory, signal) => download(file, directory, signal, () => {}));
  const home = nodeHome(options.tools, version);
  const stage = `${home}${STAGING_SUFFIX}`;
  const downloads = path.join(options.tools, DOWNLOADS_DIR);
  const file = await fetchArchive(archive, downloads, options.signal);
  await rm(stage, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
  await mkdir(stage, { recursive: true });
  const root = archive.name.replace(/\.tar\.[a-z0-9]+$/, "");
  const members = MEMBERS.map((member) => `${root}/${member}`);
  await (options.unpack ?? tarUnpack)(file, stage, members, options.signal);
  await renameFolder(stage, home);
  await rm(file, { force: true });
  await removeOtherNodes(options.tools, path.basename(home));
  return await installedNode(options.tools, version);
}
