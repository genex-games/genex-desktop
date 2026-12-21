/**
 * The typed codes a failure crosses IPC with (`IpcResult`'s `code`), so the renderer can tell
 * failures apart without reading their words. Each code's vocabulary lives with its domain; this
 * module only gathers the ones a refusal or failure may name across the boundary.
 */
import { RewindBlock, RewindRefusal, UndoRewindRefusal } from "./chat-rewind.ts";
import { CliInstallRefusal } from "./cli-install.ts";
import { AssetInventoryFailure } from "./game-assets.ts";
import { AnalyticsSaveRefusal } from "./game-analytics-asks.ts";
import { AdoptFailure, ExportRefusal, WorkspaceRefusal } from "./game-library.ts";
import { ClaudeLoginRefusal } from "./claude-login.ts";
import { SendFailure } from "./composer.ts";
import { ModelInstallProblem, ModelPullProblem, OllamaPullRefusal } from "./model-install.ts";
import { ModeSwitchFailure } from "./permissions.ts";
import { HookRefusal } from "./plugin-hooks.ts";
import { EngineSetupFailure, PluginInstallProblem, PluginStateRefusal } from "./plugins.ts";
import { LiveLoadFailure } from "./preview-contract.ts";
import { ResumeRefusal } from "./run-state.ts";

/**
 * A failure the window says in an error toast with no app call's code behind it: a Play or
 * account action that failed, a refusal the window itself decides. It names which toast it was, so
 * `error_toast_shown` can tell them apart without its words.
 */
export const ToastFailure = {
  HomeFolder: "home_folder_failed",
  ItemSale: "item_sale_refused",
  NativeGameRemove: "native_game_remove_failed",
  ProfilePicture: "profile_picture_failed",
  ProfileStyle: "profile_style_failed",
  ProfileRename: "profile_rename_failed",
  FriendAction: "friend_action_failed",
  Remix: "remix_failed",
  LinkCopy: "link_copy_failed",
  GenexSignIn: "genex_sign_in_failed",
  GenexSignInCancel: "genex_sign_in_cancel_failed",
  AssetAdd: "asset_add_failed",
  GameLike: "game_like_failed",
  AvatarRegenerate: "avatar_regenerate_failed",
  AiBudgetStop: "ai_budget_stop_failed",
  GamePlayers: "game_players_failed",
  PackagesInstall: "packages_install_failed",
  OutOfUsage: "launch_out_of_usage",
} as const;
export type ToastFailure = (typeof ToastFailure)[keyof typeof ToastFailure];

/**
 * A code a failure may carry across IPC: one value of a domain's vocabulary, never words. No two
 * vocabularies here share a value, so a code alone says which failure it was (`error_toast_shown`).
 */
export type StudioErrorCode =
  | CliInstallRefusal
  | ClaudeLoginRefusal
  | SendFailure
  | ModelInstallProblem
  | ModelPullProblem
  | OllamaPullRefusal
  | ModeSwitchFailure
  | RewindRefusal
  | RewindBlock
  | UndoRewindRefusal
  | HookRefusal
  | WorkspaceRefusal
  | AdoptFailure
  | ExportRefusal
  | LiveLoadFailure
  | ResumeRefusal
  | PluginInstallProblem
  | PluginStateRefusal
  | EngineSetupFailure
  | AssetInventoryFailure
  | AnalyticsSaveRefusal
  | ToastFailure;

/**
 * The vocabularies above, read when first asked for, so a vocabulary's module may itself import
 * the error helpers.
 */
export const studioErrorVocabularies = (): ReadonlyArray<Readonly<Record<string, StudioErrorCode>>> => [
  CliInstallRefusal,
  ClaudeLoginRefusal,
  SendFailure,
  ModelInstallProblem,
  ModelPullProblem,
  OllamaPullRefusal,
  ModeSwitchFailure,
  RewindRefusal,
  RewindBlock,
  UndoRewindRefusal,
  HookRefusal,
  WorkspaceRefusal,
  AdoptFailure,
  ExportRefusal,
  LiveLoadFailure,
  ResumeRefusal,
  PluginInstallProblem,
  PluginStateRefusal,
  EngineSetupFailure,
  AssetInventoryFailure,
  AnalyticsSaveRefusal,
  ToastFailure,
];

let known: ReadonlySet<string> | null = null;

/** Is `value` one of the app's error codes? Anything else (a Node `ENOENT`, words, a path) is not. */
export function isStudioErrorCode(value: unknown): value is StudioErrorCode {
  known ??= new Set(studioErrorVocabularies().flatMap((vocabulary) => Object.values(vocabulary)));
  return typeof value === "string" && known.has(value);
}
