/** Where the studio keeps its own state under userData: the event store, workspaces, runs and homes. */
import path from "node:path";

// A type alias, not an interface: the bootstrap hands it to the renderer as `Record<string, string>`.
export type StudioLayout = {
  exoharness: string;
  workspaces: string;
  harnessWs: string;
  gamesRoot: string;
  secrets: string;
  scratch: string;
  runs: string;
  updates: string;
  engineHomes: string;
  exports: string;
  /**
   * Agent jobs' records and logs, one folder per game. Never writable by an agent process: it sits
   * outside every writable root and inside the never-touch list's Genex data.
   */
  jobs: string;
  /**
   * The homes of Loops' reviewers, one fresh folder per call. Never writable by an agent process
   * (unlike scratch), so no box can swap a folder on the way for a link while the host makes one.
   */
  reviewers: string;
  /**
   * Windows: native jobs' working folders (staged inputs, outputs, scratch), granted to the process
   * sandbox when it starts. Their records and deliveries stay in the plugin's storage.
   */
  nativeWork: string;
  /** Windows: plugins' pinned native runtimes (Local Blender's Blender), readable by the process sandbox. */
  nativeRuntimes: string;
  /**
   * Games from Play installed on this computer, one folder per game with its saves beside it
   * (`main/play/native-installs.ts`). Outside every agent-writable root, like `jobs`.
   */
  installedGames: string;
  /**
   * Studio's own copy of each local draft's picture, one folder per game (`core/item-pictures.ts`),
   * which a store item's card reads while the draft lives only in a build's copy of the game.
   * Outside every agent-writable root, like `jobs`.
   */
  itemPictures: string;
  /**
   * The Assets canvas's thumbnails kept between sessions, one folder per game
   * (`main/asset-thumbnails.ts`). Outside every agent-writable root, like `jobs`.
   */
  assetThumbnails: string;
  /**
   * Genex's own `node`, `npm` and `npx` for a computer with none (`substrate/built-in-node.ts`).
   * Outside every agent-writable root, like `jobs`: no build can change what `node` runs next.
   */
  tools: string;
};

export function layoutFor(userData: string): StudioLayout {
  return {
    exoharness: path.join(userData, "exoharness"),
    workspaces: path.join(userData, "workspaces"),
    harnessWs: path.join(userData, "workspaces", "harness"),
    gamesRoot: path.join(userData, "workspaces", "games"),
    secrets: path.join(userData, "secrets"),
    scratch: path.join(userData, "scratch"),
    runs: path.join(userData, "runs"),
    updates: path.join(userData, "updates"),
    engineHomes: path.join(userData, "engine-homes"),
    exports: path.join(userData, "exports"),
    jobs: path.join(userData, "jobs"),
    reviewers: path.join(userData, "reviewers"),
    nativeWork: path.join(userData, "native-work"),
    nativeRuntimes: path.join(userData, "native-runtimes"),
    installedGames: path.join(userData, "installed-games"),
    itemPictures: path.join(userData, "item-pictures"),
    assetThumbnails: path.join(userData, "asset-thumbnails"),
    tools: path.join(userData, "tools"),
  };
}
