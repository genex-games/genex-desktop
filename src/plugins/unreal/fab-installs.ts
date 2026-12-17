/**
 * What an agent installed into an Unreal project from Fab, kept as a list in the project
 * (`fab-installs.json` beside its `.uproject`). Fab's licence lets a game ship what it installs but
 * not hand the files on, so a remix leaves the project's Fab folders with the game's owner (the
 * Genex plugin's `remix-source.ts`) and this list goes instead: each entry holds the arguments
 * Epic's `InstallFabListing` took, so the remixer's agent installs the same listing on the
 * remixer's own Fab account. The editor connector notes an install once the editor took it
 * (`handed-to-editor`); a refusal, a file still to choose or a download already running notes
 * nothing. The project is the user's: the list is read only as a small plain file, written whole
 * beside itself, never through a link or beside a project that is gone, and a note that can't be
 * kept never fails the call.
 */
import { lstat } from "node:fs/promises";
import path from "node:path";
import { atomicWriteJson, isJsonObject, readRegularFile } from "../../substrate/fsx.ts";
import { helperAnswer } from "./editor-captures.ts";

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
/** The largest list read: one any larger is not Genex's. */
const MAX_LIST_BYTES = 256 * 1024;
/** The most installs a list holds; the oldest go first. */
const MAX_INSTALLS = 500;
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

/** The install `value` holds: its known arguments, each a text short enough to keep whole; undefined when it is none. */
function installIn(value: unknown): FabInstall | undefined {
  if (!isJsonObject(value)) return undefined;
  const kept: Partial<Record<InstallArgument, string>> = {};
  for (const name of Object.values(InstallArgument)) {
    const argument = Object.hasOwn(value, name) ? value[name] : undefined;
    if (argument === undefined || argument === "") continue;
    if (typeof argument !== "string" || argument.length > MAX_ARGUMENT_CHARS) return undefined;
    kept[name] = argument;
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
  return installIn(call.arguments);
}

/** Where the editor connector notes the installs an editor took. `took` never throws. */
export type FabInstallNotes = { took(projectFile: string, install: FabInstall): Promise<void> };

/** A connector that notes nothing. */
export const NO_FAB_NOTES: FabInstallNotes = { took: async () => {} };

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

/**
 * The installs the list at `file` holds: none for a missing list or one that is no list (it is
 * started afresh), null where the list's place is not Genex's to write (a link, a folder, a file too
 * big to be the list).
 */
async function listedInstalls(file: string): Promise<FabInstall[] | null> {
  const place = await lstat(file).catch(() => null);
  if (!place) return [];
  if (!place.isFile()) return null;
  const bytes = await readRegularFile(file, MAX_LIST_BYTES).catch(() => null);
  if (!bytes) return null;
  const list = parsed(bytes.toString("utf8"));
  const installs = isJsonObject(list) && Array.isArray(list.installs) ? list.installs : [];
  return installs.map(installIn).filter((install): install is FabInstall => install !== undefined);
}

/** `installs` with `install` in the place of the one that brought the same files, or at the end; the newest {@link MAX_INSTALLS}. */
function withInstall(installs: readonly FabInstall[], install: FabInstall): FabInstall[] {
  const at = installs.findIndex((listed) => sameFiles(listed, install));
  const next = at < 0 ? [...installs, install] : installs.map((listed, index) => (index === at ? install : listed));
  return next.slice(-MAX_INSTALLS);
}

/** Notes `install` in the list beside `projectFile`, which must be there: no folder is ever made for it. */
async function noteInstall(projectFile: string, install: FabInstall): Promise<void> {
  const project = await lstat(projectFile).catch(() => null);
  if (!project?.isFile()) return;
  const file = path.join(path.dirname(projectFile), FAB_INSTALLS_FILE);
  const before = await listedInstalls(file);
  if (!before) return;
  const installs = withInstall(before, install);
  if (JSON.stringify(installs) === JSON.stringify(before)) return;
  await atomicWriteJson(file, { note: LIST_NOTE, version: LIST_VERSION, installs });
}

/** Notes kept in each project's own list, one write at a time so installs noted together all stay. */
export function fabInstallNotes(): FabInstallNotes {
  let last: Promise<void> = Promise.resolve();
  return {
    took: (projectFile, install) => {
      last = last.then(() => noteInstall(projectFile, install)).catch(() => undefined);
      return last;
    },
  };
}
