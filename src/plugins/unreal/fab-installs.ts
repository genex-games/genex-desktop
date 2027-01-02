/**
 * What an agent installed into an Unreal project from Fab, kept as a list in the project
 * (`fab-installs.json` beside its `.uproject`). Fab's licence lets a game ship what it installs but
 * not hand the files on, so a remix leaves the project's Fab folders with the game's owner (the
 * Genex plugin's `remix-source.ts`) and this list goes instead: each entry holds the arguments
 * Epic's `InstallFabListing` took, so the remixer's agent installs the same listing on the
 * remixer's own Fab account. The editor connector notes an install once the editor took it
 * (`handed-to-editor`); a refusal, a file still to choose or a download already running notes
 * nothing. The project is the user's: the list is read only as a small plain file, written whole
 * beside itself, never through a link or beside a project that is gone. A file there that is no
 * list Genex can read (a merge's marks, another shape, a newer Genex's list) stays exactly as it
 * is. A note that can't be kept never fails the call: the connector tells the agent instead.
 */
import { lstat } from "node:fs/promises";
import path from "node:path";
import { atomicWriteJson, isJsonObject, readRegularFile } from "../../substrate/fsx.ts";
import { helperAnswer } from "./editor-captures.ts";
import { argumentsOf } from "./graph-write-guard.ts";

/** Epic's Fab toolset, as `list_toolsets` names it (Unreal 5.8.4 and 5.9). */
export const FAB_TOOLSET = "FabToolset.FabToolset";
/** The Fab toolset's tools Genex acts on, by their wire names. */
const FabTool = { Install: "InstallFabListing" } as const;
/** What the install tool answers once the editor has the download, by its wire spelling. */
const FabInstallStatus = { HandedToEditor: "handed-to-editor" } as const;
/** The list's name beside the project's `.uproject`. */
export const FAB_INSTALLS_FILE = "fab-installs.json";
/** The arguments of an install that say what to install again, by their wire names. */
const InstallArgument = {
  ListingId: "listingId",
  AssetFormat: "assetFormat",
  EngineVersion: "engineVersion",
  DistributionMethod: "distributionMethod",
  Title: "title",
  FileId: "fileId",
} as const;
type InstallArgument = (typeof InstallArgument)[keyof typeof InstallArgument];
/** The arguments every install has. */
const REQUIRED = [InstallArgument.ListingId, InstallArgument.AssetFormat] as const;

const LIST_VERSION = 1;
/** The largest list read, and so the largest written: one any larger is not Genex's. */
const MAX_LIST_BYTES = 256 * 1024;
/** The most installs a list holds; the oldest go first. */
const MAX_INSTALLS = 500;
/** How much of a list too big to read back goes at a time, oldest first: one part in this many. */
const TRIM_PARTS = 10;
/** The longest argument kept: a title names the import folder, so one is kept whole or not at all. */
const MAX_ARGUMENT_CHARS = 300;

/** What the list says of itself, for an agent that reads it without Genex's skill (a remix opened elsewhere). */
const LIST_NOTE =
  "What Genex's agents installed into this Unreal project from Fab (fab.com). A remix of the game leaves Fab's files behind (Content/Fab and Plugins/Marketplace): install each listing again in Unreal with FabToolset.FabToolset's InstallFabListing and the arguments listed here, on your own Fab account.";

/** One install: the arguments `InstallFabListing` took. */
export type FabInstall = { listingId: string; assetFormat: string } & Partial<
  Record<Exclude<InstallArgument, (typeof REQUIRED)[number]>, string>
>;

/** A text part of an editor answer, or any other part. */
type AnswerPart = { type: string; text?: unknown };

/** Whether a forwarded call is the Fab install, resolved the way Unreal does: case-insensitively, short or qualified. */
function namesInstall(call: Record<string, unknown>): boolean {
  const toolset = String(call.toolset_name ?? "").toLowerCase();
  const tool = String(call.tool_name ?? "").toLowerCase();
  const short = toolset === FAB_TOOLSET.toLowerCase() && tool === FabTool.Install.toLowerCase();
  return short || tool === `${FAB_TOOLSET}.${FabTool.Install}`.toLowerCase();
}

/** Whether an argument's value is one to keep: a text, not empty, short enough to keep whole. */
const isKept = (argument: unknown): argument is string =>
  typeof argument === "string" && argument !== "" && argument.length <= MAX_ARGUMENT_CHARS;

/**
 * The install `value` holds: its known arguments that are texts short enough to keep whole. One
 * without a listing and a format is none; another argument that can't be kept is left out alone,
 * since the listing still installs again without it.
 */
function installIn(value: unknown): FabInstall | undefined {
  if (!isJsonObject(value)) return undefined;
  const kept: Partial<Record<InstallArgument, string>> = {};
  for (const name of Object.values(InstallArgument)) {
    const argument = Object.hasOwn(value, name) ? value[name] : undefined;
    if (isKept(argument)) kept[name] = argument;
  }
  const { listingId, assetFormat, ...rest } = kept;
  return listingId && assetFormat ? { listingId, assetFormat, ...rest } : undefined;
}

/**
 * The Fab install an agent's `call_tool` was, when the editor's `answer` says it took it: the
 * arguments to install the same again. Undefined for any other call, and for an install the editor
 * refused, answered with files to choose from, or already had running.
 */
export function fabInstallOf(
  call: Record<string, unknown> | undefined,
  answer: readonly AnswerPart[],
): FabInstall | undefined {
  if (!call || !namesInstall(call)) return undefined;
  if (helperAnswer([...answer])?.status !== FabInstallStatus.HandedToEditor) return undefined;
  return installIn(argumentsOf(call.arguments));
}

/**
 * Where the editor connector notes the installs an editor took. `took` answers whether the
 * project's list holds the install now: false where the list can't be read or written, so the
 * agent is told.
 */
export type FabInstallNotes = { took(projectFile: string, install: FabInstall): Promise<boolean> };

/** A connector that keeps no list, and so has nothing to tell of one. */
export const NO_FAB_NOTES: FabInstallNotes = { took: async () => true };

/** Whether two installs bring the same files: one listing, in one format, from one of its files. */
const sameFiles = (a: FabInstall, b: FabInstall): boolean =>
  a.listingId === b.listingId && a.assetFormat === b.assetFormat && a.fileId === b.fileId;

/** A list's text read as JSON, or undefined when it is none. */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A file's content as Genex's list: an object with its installs, of a version this Genex writes or older. */
function isList(value: unknown): value is { installs: unknown[] } {
  if (!isJsonObject(value) || !Array.isArray(value.installs)) return false;
  return value.version === undefined || (typeof value.version === "number" && value.version <= LIST_VERSION);
}

/**
 * The installs the list at `file` holds: none for a missing or empty one, null where the file is
 * not Genex's to write over (a link, a folder, a file too big to be the list, or one that doesn't
 * read as its list: a merge's marks, another shape, a newer Genex's list).
 */
async function listedInstalls(file: string): Promise<FabInstall[] | null> {
  const place = await lstat(file).catch(() => null);
  if (!place) return [];
  if (!place.isFile()) return null;
  const bytes = await readRegularFile(file, MAX_LIST_BYTES).catch(() => null);
  if (!bytes) return null;
  const text = bytes.toString("utf8").trim();
  if (text === "") return [];
  const list = parsed(text);
  if (!isList(list)) return null;
  return list.installs.map(installIn).filter((install): install is FabInstall => install !== undefined);
}

/** The list as it is written. */
const listOf = (installs: readonly FabInstall[]) => ({ note: LIST_NOTE, version: LIST_VERSION, installs });

/** `installs` as many as a list holds and reads back: the newest, the oldest dropped until they fit. */
function fitted(installs: readonly FabInstall[]): FabInstall[] {
  let kept = installs.slice(-MAX_INSTALLS);
  while (kept.length > 1 && Buffer.byteLength(`${JSON.stringify(listOf(kept), null, 2)}\n`) > MAX_LIST_BYTES) {
    kept = kept.slice(Math.ceil(kept.length / TRIM_PARTS));
  }
  return kept;
}

/** `installs` with `install` in the place of the one that brought the same files, or at the end, {@link fitted}. */
function withInstall(installs: readonly FabInstall[], install: FabInstall): FabInstall[] {
  const at = installs.findIndex((listed) => sameFiles(listed, install));
  const next = at < 0 ? [...installs, install] : installs.map((listed, index) => (index === at ? install : listed));
  return fitted(next);
}

/**
 * Notes `install` in the list beside `projectFile`, which must be there: no folder is ever made for
 * it. Whether the list holds the install now.
 */
async function noteInstall(projectFile: string, install: FabInstall): Promise<boolean> {
  const project = await lstat(projectFile).catch(() => null);
  if (!project?.isFile()) return false;
  const file = path.join(path.dirname(projectFile), FAB_INSTALLS_FILE);
  const before = await listedInstalls(file);
  if (!before) return false;
  const installs = withInstall(before, install);
  if (JSON.stringify(installs) !== JSON.stringify(before)) await atomicWriteJson(file, listOf(installs));
  return true;
}

/** Notes kept in each project's own list, one write at a time so installs noted together all stay. */
export function fabInstallNotes(): FabInstallNotes {
  let last: Promise<boolean> = Promise.resolve(true);
  return {
    took: (projectFile, install) => {
      last = last.then(() => noteInstall(projectFile, install)).catch(() => false);
      return last;
    },
  };
}
