/**
 * On this computer, the bundled plugin that makes pictures and 3D models with engines Genex
 * downloads (`plugins/local-gen`): its id, the actions its card on the Plugins page calls, and what
 * its `status` action answers. The plugin keeps its own copy of these names, as every plugin does.
 */
import type { PluginNativeStatus, PluginRuntimeInstall } from "./plugins.ts";

export const LOCAL_GEN_PLUGIN_ID = "local-gen";

/** The two things it makes, by the native runtime that makes each. Wire values: never rename one. */
export const LocalGenKind = { Pictures: "pictures", Models: "models" } as const;
export type LocalGenKind = (typeof LocalGenKind)[keyof typeof LocalGenKind];

/** The plugin's actions: where both stand, and each kind's download, stop and remove. */
export const LocalGenAction = {
  Status: "status",
  DownloadPictures: "download-pictures",
  DownloadModels: "download-models",
  StopPictures: "stop-pictures",
  StopModels: "stop-models",
  RemovePictures: "remove-pictures",
  RemoveModels: "remove-models",
} as const;
export type LocalGenAction = (typeof LocalGenAction)[keyof typeof LocalGenAction];

/** Each kind's download, stop and remove action. */
export const LOCAL_GEN_ACTIONS: Readonly<Record<LocalGenKind, { download: string; stop: string; remove: string }>> = {
  [LocalGenKind.Pictures]: {
    download: LocalGenAction.DownloadPictures,
    stop: LocalGenAction.StopPictures,
    remove: LocalGenAction.RemovePictures,
  },
  [LocalGenKind.Models]: {
    download: LocalGenAction.DownloadModels,
    stop: LocalGenAction.StopModels,
    remove: LocalGenAction.RemoveModels,
  },
};

/**
 * Whether this computer is strong enough for a kind: a Mac with Apple silicon and enough memory,
 * or a PC with a graphics card with enough of its own; `unknown` when Genex could not read a PC's
 * graphics card. Wire values: never rename one.
 */
export const LocalGenFit = { Fits: "fits", TooWeak: "too-weak", Unknown: "unknown" } as const;
export type LocalGenFit = (typeof LocalGenFit)[keyof typeof LocalGenFit];

/** One kind's row: its engine as Genex found it, its last download, and whether it fits here. */
export interface LocalGenRow {
  runtime: PluginNativeStatus;
  installation: PluginRuntimeInstall | null;
  fit: LocalGenFit;
}

/** What the `status` action answers. */
export interface LocalGenStatus {
  /** A Mac (memory is shared with the graphics) rather than a PC with a graphics card of its own. */
  mac: boolean;
  /** The least memory a kind needs: a Mac's, or a PC graphics card's own, in GB. */
  needsGb: number;
  pictures: LocalGenRow;
  models: LocalGenRow;
}

const isRow = (value: unknown): value is LocalGenRow => {
  const runtime = (value as { runtime?: { state?: unknown; detail?: unknown } } | null)?.runtime;
  return typeof runtime?.state === "string" && typeof runtime.detail === "string";
};

/** Whether an answer is a status the card can draw. */
export function isLocalGenStatus(value: unknown): value is LocalGenStatus {
  const status = value as Partial<LocalGenStatus> | null;
  return typeof status?.mac === "boolean" && isRow(status.pictures) && isRow(status.models);
}
