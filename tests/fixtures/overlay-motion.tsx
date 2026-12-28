/**
 * Test-owned panels that open from a button: the composer's context and usage panel (production
 * `ComposerLimits`), its permissions panel in a prompt bar too narrow for it (production
 * `ComposerPermissionMenu`), a popover and a menu hung from a design-system Button, a dialog, and
 * the production Publish dialog over a record that takes a moment to read. The runner opens and
 * closes each with a real held click while every frame is recorded: where the panel hangs, how big
 * it is laid out, how opaque it looks and whether it is still in the page. No engine, account or
 * network.
 */
import { type JSX, useState } from "react";
import { createRoot } from "react-dom/client";
import manifest from "../../src/plugins/genex/plugin.json" with { type: "json" };
import { GenexPublishDialog } from "../../src/renderer/panels/plugins/genex/GenexPublish.tsx";
import { PermissionMode } from "../../src/shared/permissions.ts";
import { EngineId } from "../../src/shared/providers.ts";
import { type ProviderUsageReport, UsageState } from "../../src/shared/provider-usage.ts";
import { modelKey } from "../../src/renderer/model-key.ts";
import { studio } from "../../src/renderer/state/studio.ts";
import { Button } from "../../src/renderer/ui/Button.tsx";
import { ComposerLimits } from "../../src/renderer/ui/ComposerLimits.tsx";
import { ComposerPermissionMenu } from "../../src/renderer/ui/ComposerPermissionMenu.tsx";
import { DialogSurface } from "../../src/renderer/ui/dialog.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../src/renderer/ui/dropdown-menu.tsx";
import type { ModelChoice } from "../../src/renderer/ui/ModelMenu.tsx";
import type { GameProject } from "../../src/shared/game-project.ts";
import { GenexAction, type GenexPublishState } from "../../src/shared/genex.ts";
import type { PluginInfo } from "../../src/shared/plugins.ts";
import { Popover, PopoverContent, PopoverTrigger } from "../../src/renderer/ui/popover.tsx";
import { fakeStudioApi } from "../helpers/fake-studio-api.ts";
import { opacityOf } from "./motion-recorder.ts";

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Missing fixture root");

const MODEL = "opus";
const KEY = modelKey(EngineId.ClaudeCode, MODEL);
const MODELS: ModelChoice[] = [{ key: KEY, name: "Opus", contextWindow: 200_000 }];
const MEASURED_AT = "2026-10-02T00:00:00.000Z";
const RESETS_AT = "2026-10-03T00:00:00.000Z";
/** A subscription's limits as main sends them: enough rows to make the panel as tall as a real one. */
const USAGE: ProviderUsageReport[] = [
  {
    engine: EngineId.ClaudeCode,
    state: UsageState.Ready,
    account: null,
    usage: {
      measuredAt: MEASURED_AT,
      plan: "max",
      windows: [
        { id: "five_hour", label: "5-hour limit", percent: 12, resetsAt: RESETS_AT },
        { id: "seven_day", label: "Weekly · all models", percent: 52, resetsAt: RESETS_AT },
        { id: "model:fable", label: "Weekly · Fable", percent: 100, resetsAt: RESETS_AT },
      ],
    },
  },
];

const GAME = "cathedral-chess";
/** A game that is on Genex: Publish opens on its banner and card, far taller than its loading shape. */
const PUBLISHED: GenexPublishState = {
  version: 1,
  project: GAME,
  connected: true,
  slug: GAME,
  status: "published",
  galleryUrl: `https://genex.games/${GAME}`,
  lastPublishAt: MEASURED_AT,
};
/** How long the plugin takes to answer with the game's record: a few frames, as a local read does. */
const RECORD_READ_MS = 40;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const fake = fakeStudioApi({ providerUsage: async () => USAGE, subscriptionAccounts: async () => [] });
fake.stub("pluginAction", async (_id, name) => {
  if (name !== GenexAction.PublishStatus) return {};
  await sleep(RECORD_READ_MS);
  return PUBLISHED;
});
fake.stub("genexPublishReview", async () => ({ included: ["index.html"], excluded: [] }));
window.studio = fake.api;
const genex = { manifest, source: "bundled", enabled: true, removed: false, state: "enabled" } as unknown as PluginInfo;
studio().library.setState(
  (state) => ({ ...state, games: [{ name: GAME, title: "Cathedral Chess" } as unknown as GameProject] }),
  true,
);

/** A panel the runner can open: the button it opens from, the button that closes it, and its surface. */
interface OverlayCase {
  open: string;
  close: string;
  surface: string;
}
const CASES = {
  context: {
    open: 'button[aria-label="Context and usage"]',
    close: 'button[aria-label="Context and usage"]',
    surface: '[data-slot="popover-content"]',
  },
  permissions: {
    open: 'button[aria-label="Permissions"]',
    close: 'button[aria-label="Permissions"]',
    surface: '[data-slot="popover-content"]',
  },
  popover: {
    open: '[data-overlay-open="popover"]',
    close: '[data-overlay-open="popover"]',
    surface: '[data-slot="popover-content"]',
  },
  menu: {
    open: '[data-overlay-open="menu"]',
    close: '[data-overlay-open="menu"]',
    surface: '[data-slot="dropdown-menu-content"]',
  },
  dialog: {
    open: '[data-overlay-open="dialog"]',
    close: '[data-slot="dialog-content"] button[aria-label="Close"]',
    surface: '[data-slot="dialog-content"]',
  },
  publish: {
    open: '[data-overlay-open="publish"]',
    close: '[data-slot="dialog-content"] button[aria-label="Close"]',
    surface: '[data-slot="dialog-content"]',
  },
} as const satisfies Record<string, OverlayCase>;
type CaseName = keyof typeof CASES;

function Specimens(): JSX.Element {
  const [dialog, setDialog] = useState(false);
  const [publish, setPublish] = useState(false);
  const [mode, setMode] = useState<PermissionMode>(PermissionMode.Auto);
  return (
    <div className="flex w-full items-end justify-end gap-3 p-6">
      {/* A prompt bar narrower than the permissions panel: the panel is pushed back inside it. */}
      <div data-promptbar className="flex w-[120px]">
        <ComposerPermissionMenu mode={mode} onMode={setMode} engine={EngineId.ClaudeCode} />
      </div>
      <Button data-overlay-open="publish" onClick={() => setPublish(true)}>
        Publish
      </Button>
      <Button data-overlay-open="dialog" onClick={() => setDialog(true)}>
        Dialog
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button data-overlay-open="menu">Menu</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end">
          <DropdownMenuItem>Rename</DropdownMenuItem>
          <DropdownMenuItem>Show in folder</DropdownMenuItem>
          <DropdownMenuItem>Delete</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Popover>
        <PopoverTrigger render={<Button data-overlay-open="popover" />}>Popover</PopoverTrigger>
        <PopoverContent side="top" align="end" className="w-[280px] p-4">
          <p className="text-chat">A panel that hangs from its button.</p>
        </PopoverContent>
      </Popover>
      <ComposerLimits models={MODELS} modelKey={KEY} usedBy={{ [EngineId.ClaudeCode]: ["planner"] }} />
      {dialog && (
        <DialogSurface title="A dialog" onDismiss={() => setDialog(false)}>
          <p className="text-chat">Its content.</p>
        </DialogSurface>
      )}
      {publish && <GenexPublishDialog plugin={genex} project={GAME} onClose={() => setPublish(false)} />}
    </div>
  );
}

/** One recorded frame of a panel: whether it is in the page, where it hangs, and how opaque it looks. */
interface OverlayFrame {
  at: number;
  there: boolean;
  left: number;
  top: number;
  /** Its laid-out size, which its own open and close animation leaves alone. */
  width: number;
  height: number;
  opacity: number;
  /** The element itself: a panel taken out and put in again is another one. */
  element: Element | null;
}

/** What a panel's open and close added up to. */
export interface OverlayReport {
  frames: number;
  /** Whether the panel was ever on show. */
  opened: boolean;
  /** How far the place the panel hangs from moved while the panel was in the page (px). */
  movedPx: number;
  /** How much the panel's laid-out size changed while it was in the page (px). */
  resizedPx: number;
  /** How many times the panel was put in the page: once, unless it was taken out and drawn anew. */
  mounts: number;
  /** Frames that showed the panel again after it had faded out. */
  cameBackFrames: number;
  /** From the closing press to the panel out of the page (ms); null when it never left. */
  goneAfterMs: number | null;
}

/** At or below this a closing panel has faded out; at or above `SHOWN_OPACITY` it is on show. */
const FADED_OPACITY = 0.1;
const SHOWN_OPACITY = 0.5;

/**
 * The box a panel is placed by, which its own open and close animation leaves alone: the
 * positioner around an anchored panel. A dialog sits in the middle of the window and has none.
 */
function placeOf(surface: Element): Element | null {
  const wrapper = surface.closest("[data-radix-popper-content-wrapper]");
  if (wrapper) return wrapper;
  return surface.matches('[data-slot="popover-content"]') ? surface.parentElement : null;
}

function frameOf(selector: string, at: number): OverlayFrame {
  const gone = { at, there: false, left: 0, top: 0, width: 0, height: 0, opacity: 0, element: null };
  const surface = document.querySelector<HTMLElement>(selector);
  if (!surface) return gone;
  const place = placeOf(surface)?.getBoundingClientRect();
  // A menu waits above the window until it is placed: not on show yet.
  if (place && place.bottom <= 0) return gone;
  return {
    at,
    there: true,
    left: place?.left ?? 0,
    top: place?.top ?? 0,
    width: surface.offsetWidth,
    height: surface.offsetHeight,
    opacity: opacityOf(surface),
    element: surface,
  };
}

/** The largest difference between what the frames read and what the first of them read. */
function spread(frames: OverlayFrame[], read: (frame: OverlayFrame) => number): number {
  const first = frames[0];
  if (!first) return 0;
  return Math.max(0, ...frames.map((frame) => Math.abs(read(frame) - read(first))));
}

function reportOf(frames: OverlayFrame[], closeAt: number | null): OverlayReport {
  const shown = frames.filter((frame) => frame.there);
  const moved = Math.max(
    spread(shown, (frame) => frame.left),
    spread(shown, (frame) => frame.top),
  );
  const resized = Math.max(
    spread(shown, (frame) => frame.width),
    spread(shown, (frame) => frame.height),
  );
  const closing = closeAt === null ? [] : frames.filter((frame) => frame.at >= closeAt);
  const faded = closing.findIndex((frame) => frame.there && frame.opacity <= FADED_OPACITY);
  const afterFade = faded < 0 ? [] : closing.slice(faded);
  const gone = closing.find((frame) => !frame.there);
  return {
    frames: frames.length,
    opened: shown.some((frame) => frame.opacity >= SHOWN_OPACITY),
    movedPx: Math.round(moved * 100) / 100,
    resizedPx: Math.round(resized * 100) / 100,
    mounts: new Set(shown.map((frame) => frame.element)).size,
    cameBackFrames: afterFade.filter((frame) => frame.there && frame.opacity >= SHOWN_OPACITY).length,
    goneAfterMs: gone && closeAt !== null ? Math.round(gone.at - closeAt) : null,
  };
}

let recording: { name: CaseName; frames: OverlayFrame[]; closeAt: number | null; on: boolean } | null = null;

/** The middle of a case's button, for the runner's real pointer. */
function point(selector: string): { x: number; y: number } {
  const element = document.querySelector(selector);
  if (!element) throw new Error(`Missing ${selector}`);
  const rect = element.getBoundingClientRect();
  return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
}

const overlayMotion = {
  cases: (): CaseName[] => Object.keys(CASES).filter((name): name is CaseName => name in CASES),
  openPoint: (name: CaseName) => point(CASES[name].open),
  closePoint: (name: CaseName) => point(CASES[name].close),
  /** Start recording a case's panel, a frame at a time, each read after it was drawn. */
  start(name: CaseName): void {
    const current = { name, frames: [] as OverlayFrame[], closeAt: null as number | null, on: true };
    recording = current;
    const tick = (): void => {
      if (!current.on) return;
      const at = performance.now();
      setTimeout(() => {
        if (current.on) current.frames.push(frameOf(CASES[name].surface, at));
      }, 0);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  },
  /** The closing press starts now. */
  closing(): void {
    if (recording) recording.closeAt = performance.now();
  },
  stop(): OverlayReport {
    if (!recording) throw new Error("Nothing is being recorded");
    recording.on = false;
    // Kept for a closer look at a failure (`window.lastOverlayFrames`).
    Object.assign(window, { lastOverlayFrames: recording.frames });
    return reportOf(recording.frames, recording.closeAt);
  },
  /** The plans' usage as the panel shows it once read, so the panel opens at its full height. */
  async ready(): Promise<boolean> {
    studio().providerUsage.refresh(true);
    await document.fonts.ready;
    return true;
  },
};

createRoot(rootElement).render(<Specimens />);
Object.assign(window, { overlayMotion });
