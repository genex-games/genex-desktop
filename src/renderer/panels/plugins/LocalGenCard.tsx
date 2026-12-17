/**
 * Local AI's page parts, drawn by Studio in the app's own type and buttons: what it can
 * make (a row for pictures and one for 3D models, each where its engine stands and the one button
 * for its next step) and the models it runs, for the page's Information.
 */
import type { JSX, ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { sizeWords } from "../../../shared/byte-size.ts";
import { SECOND_MS } from "../../../shared/duration.ts";
import { isUserCancelled } from "../../../shared/errors.ts";
import {
  isLocalGenStatus,
  LOCAL_GEN_ACTIONS,
  LOCAL_GEN_PLUGIN_ID,
  LocalGenAction,
  LocalGenKind,
  type LocalGenStatus,
} from "../../../shared/local-gen.ts";
import type { PluginInfo } from "../../../shared/plugins.ts";
import { runPluginAction } from "../../plugin-actions.ts";
import { Button } from "../../ui/Button.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../ui/dropdown-menu.tsx";
import { Icon, type IconName } from "../../ui/icons.tsx";
import { Pending } from "../../ui/Pending.tsx";
import { PLUGINS_WORDS } from "../../words.ts";
import { leftWords } from "./genex/publish-card-view.ts";
import {
  type DownloadSample,
  downloadLeft,
  LocalGenStep,
  type LocalGenRowView,
  localGenRowView,
} from "./local-gen-view.ts";
import { Section } from "./rows.tsx";

const WORDS = PLUGINS_WORDS.localGen;
const PERCENT = 100;
/** How often the card re-reads both engines while a download runs. */
const DOWNLOAD_POLL_MS = 2 * SECOND_MS;

/** Each kind's name, engine, mark and words. Engine names are names: never translated. */
const KINDS = {
  [LocalGenKind.Pictures]: {
    name: WORDS.pictures,
    engine: "Z-Image Turbo",
    icon: "image",
    ready: WORDS.readyPictures,
    tooWeakPc: WORDS.tooWeakPcPictures,
    tooWeakMac: WORDS.tooWeakMacPictures,
    unavailable: WORDS.unavailablePictures,
  },
  [LocalGenKind.Models]: {
    name: WORDS.models,
    engine: "TRELLIS.2",
    icon: "box",
    ready: WORDS.readyModels,
    tooWeakPc: WORDS.tooWeakPcModels,
    tooWeakMac: WORDS.tooWeakMacModels,
    unavailable: WORDS.unavailableModels,
  },
} satisfies Record<LocalGenKind, { icon: IconName } & Record<string, unknown>>;
const KIND_ORDER = [LocalGenKind.Pictures, LocalGenKind.Models] as const;

type Speeds = Partial<Record<LocalGenKind, DownloadSample & { speed: number | null; leftMs: number | null }>>;

/** Both engines' status, re-read on open, on focus, and every two seconds while a download runs; with each download's time left. */
function useLocalGenStatus(plugin: PluginInfo) {
  const [status, setStatus] = useState<LocalGenStatus | null>(null);
  const [error, setError] = useState("");
  const speeds = useRef<Speeds>({});
  const refresh = useCallback(async (): Promise<void> => {
    try {
      const next = await window.studio.pluginAction(LOCAL_GEN_PLUGIN_ID, LocalGenAction.Status, {});
      if (!isLocalGenStatus(next)) return;
      for (const kind of KIND_ORDER) speeds.current[kind] = nextSpeed(speeds.current[kind], next[kind].installation);
      setStatus(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  const downloading = KIND_ORDER.some((kind) => status?.[kind].installation?.active);
  useEffect(() => {
    void refresh();
    const again = (): void => void refresh();
    window.addEventListener("focus", again);
    const timer = downloading ? window.setInterval(again, DOWNLOAD_POLL_MS) : undefined;
    return () => {
      window.removeEventListener("focus", again);
      if (timer) window.clearInterval(timer);
    };
  }, [downloading, refresh]);
  const act = async (name: string): Promise<void> => {
    setError("");
    // A download runs for many minutes: the card follows it by status soon after it starts, not by waiting on it.
    const soon = window.setTimeout(() => void refresh(), DOWNLOAD_POLL_MS / 4);
    try {
      // Download and Remove are confirmed actions: they go through the review, its ticket and the native approval.
      await runPluginAction({ plugin, name, args: {}, project: null, review: (request) => request.resolve(false) });
    } catch (e) {
      if (!isUserCancelled(e)) setError(e instanceof Error ? e.message : String(e));
    } finally {
      window.clearTimeout(soon);
      void refresh();
    }
  };
  return { status, error, act, speeds: speeds.current };
}

/** A download's next reading and time left; nothing once no download runs. */
function nextSpeed(
  before: Speeds[LocalGenKind],
  job: LocalGenStatus[LocalGenKind]["installation"],
): Speeds[LocalGenKind] {
  if (!job?.active) return undefined;
  const now = { done: job.completed, at: Date.now() };
  const { leftMs, speed } = downloadLeft(before ?? null, now, job.total);
  // A reading that told no speed keeps the one before it, so the clock stays put rather than jumping.
  return speed === before?.speed && before ? { ...before, leftMs } : { ...now, speed, leftMs };
}

/** A running download's line: how far and how long is left, or that it is installing. */
function downloadingLine(view: LocalGenRowView, leftMs: number | null): string {
  if (view.installing) return WORDS.installing;
  const done = sizeWords(view.done ?? 0);
  const total = sizeWords(view.total ?? 0);
  return leftMs === null ? WORDS.downloading(done, total) : WORDS.downloadingLeft(done, total, leftWords(leftMs));
}

/** A download that ended short: stopped by the person, cut off by Genex closing, or stopped on an error. */
function retryLine(view: LocalGenRowView): string {
  if (view.paused) return WORDS.paused(sizeWords(view.done ?? 0), sizeWords(view.total ?? 0));
  return view.interrupted ? WORDS.cutOff : WORDS.stopped(view.error ?? "");
}

/** The row's line under its name. */
function rowLine(kind: LocalGenKind, view: LocalGenRowView, status: LocalGenStatus, leftMs: number | null): string {
  const words = KINDS[kind];
  const size = sizeWords(view.bytes);
  switch (view.step) {
    case LocalGenStep.Ready:
      return words.ready;
    case LocalGenStep.Downloading:
      return downloadingLine(view, leftMs);
    case LocalGenStep.Retry:
      return retryLine(view);
    case LocalGenStep.Broken:
      return WORDS.broken(words.engine, view.error ?? "");
    case LocalGenStep.TooWeak:
      return status.mac ? words.tooWeakMac(status.needsGb) : words.tooWeakPc(status.needsGb);
    case LocalGenStep.Unavailable:
      return words.unavailable;
    default:
      return view.unsure ? WORDS.needsCard(words.engine, size, status.needsGb) : WORDS.fits(words.engine, size);
  }
}

/** What a row ends in: its one button, or ⋯ with Remove on a ready row. */
function RowEnd({ kind, view, act }: { kind: LocalGenKind; view: LocalGenRowView; act: (name: string) => void }) {
  const actions = LOCAL_GEN_ACTIONS[kind];
  const press = (name: string, label: string, primary = false): ReactNode => (
    <Button variant={primary ? "default" : undefined} data-local-gen-action={name} onClick={() => act(name)}>
      {label}
    </Button>
  );
  if (view.step === LocalGenStep.Download) return press(actions.download, WORDS.download, true);
  if (view.step === LocalGenStep.Retry)
    return press(actions.download, view.interrupted || view.paused ? WORDS.continue : WORDS.retry, true);
  if (view.step === LocalGenStep.Downloading) return press(actions.stop, WORDS.stop);
  if (view.step === LocalGenStep.Broken && view.bytes) return press(actions.download, WORDS.downloadAgain);
  if (view.step !== LocalGenStep.Ready) return null;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button type="button" className="genex-publish-card-more" aria-label={WORDS.more(KINDS[kind].name)}>
          <Icon name="more" size={16} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6}>
        <DropdownMenuItem
          className="genex-publish-card-down"
          data-local-gen-action={actions.remove}
          onSelect={() => act(actions.remove)}
        >
          <Icon name="trash" size={15} />
          {view.bytes ? WORDS.remove(sizeWords(view.bytes)) : WORDS.removeNoSize}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** One kind's row: its mark, its name, where it stands, and its next step. */
function KindRow(props: {
  kind: LocalGenKind;
  status: LocalGenStatus;
  leftMs: number | null;
  act: (name: string) => void;
}): JSX.Element {
  const { kind, status, leftMs, act } = props;
  const view = localGenRowView(status[kind]);
  const words = KINDS[kind];
  const job = status[kind].installation;
  return (
    <li className="local-gen-row" data-local-gen-row={kind} data-local-gen-step={view.step}>
      <span className="genex-make-icon" aria-hidden="true">
        <Icon name={words.icon} size={20} />
      </span>
      <span className="genex-make-copy local-gen-copy">
        <span className="genex-make-title">{words.name}</span>
        <span className="genex-make-text" role={view.step === LocalGenStep.Downloading ? "status" : undefined}>
          {rowLine(kind, view, status, leftMs)}
        </span>
        {view.step === LocalGenStep.Downloading && job && !view.installing && (
          <span
            className="genex-send-progress-bar local-gen-bar"
            role="progressbar"
            aria-label={WORDS.progress(words.name)}
            aria-valuemin={0}
            aria-valuemax={job.total}
            aria-valuenow={job.completed}
          >
            <i style={{ width: `${job.total ? (job.completed / job.total) * PERCENT : 0}%` }} />
          </span>
        )}
      </span>
      <RowEnd kind={kind} view={view} act={act} />
    </li>
  );
}

/** Local AI's first section: what this computer can make, and the next step for each. */
export function LocalGenCard({ plugin }: { plugin: PluginInfo }): JSX.Element {
  const { status, error, act, speeds } = useLocalGenStatus(plugin);
  return (
    <Section title={WORDS.section} hooks={{ "data-local-gen": status ? "ready" : "checking" }}>
      {status ? (
        <ul className="local-gen-rows" aria-live="polite">
          {KIND_ORDER.map((kind) => (
            <KindRow
              key={kind}
              kind={kind}
              status={status}
              leftMs={speeds[kind]?.leftMs ?? null}
              act={(name) => void act(name)}
            />
          ))}
        </ul>
      ) : (
        <Pending label={WORDS.checking} working />
      )}
      {error && (
        <p role="alert" className="genex-error">
          {error}
        </p>
      )}
    </Section>
  );
}

/** The models Local AI runs, and where they are kept, as rows of its page's Information. */
export function localGenInformation(plugin: PluginInfo): Array<[string, string]> {
  if (plugin.manifest.id !== LOCAL_GEN_PLUGIN_ID) return [];
  return [
    [WORDS.picturesModel, WORDS.picturesBy],
    [WORDS.modelsModel, WORDS.modelsBy],
  ];
}
