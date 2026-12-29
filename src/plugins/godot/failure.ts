/**
 * Why a Godot tool failed, as a code beside its words: the plugin's host sends a thrown error's
 * `code` on as the call's error code, which Genex's analytics counts (`plugin_tool_finished`'s
 * `error_code`) where it never keeps the words. Never rename a value.
 */
export const GodotFailure = {
  /** No game is open, or the call has no game folder. */
  NoGame: "no_game",
  /** The game has no Godot project (project.godot). */
  NoProject: "no_project",
  /** No usable Godot 4 on this computer. */
  NoGodot: "no_godot",
  /** The scene named is not a scene path of the project. */
  BadScene: "bad_scene",
  /** The project has no scene of that name. */
  NoScene: "no_scene",
  /** A capture ended with no stills saved. */
  NoStills: "no_stills",
  /** Genex runs Godot on a Mac and on Windows only. */
  Unsupported: "unsupported_platform",
  /** On Windows: the game's project is linked from outside its folder. */
  OutsideGame: "outside_game",
  /** On Windows: the game's project is at the game's root, which Genex's sandbox never writes. */
  RootProject: "root_project",
  /** On Windows: a job's folder is a link or a junction. */
  StageLink: "stage_link",
  /** On Windows: the sandbox did not start Godot. */
  SandboxNotStarted: "sandbox_not_started",
  /** On Windows: the sandbox lost Godot's job before it ended. */
  SandboxLost: "sandbox_lost",
  /** On Windows: Godot's job left more files than Genex copies out. */
  TooManyFiles: "too_many_files",
} as const;
export type GodotFailure = (typeof GodotFailure)[keyof typeof GodotFailure];

/** A Godot tool's failure: the words the agent reads, and why as a {@link GodotFailure}. */
export class GodotError extends Error {
  readonly code: GodotFailure;
  constructor(code: GodotFailure, message: string) {
    super(message);
    this.code = code;
  }
}
