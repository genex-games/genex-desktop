/**
 * What one row of Local AI's card shows (`LocalGenCard.tsx`): where its engine stands, as a
 * step with the numbers its words need. Pure, so every state can be checked without a window.
 */
import { InstallPhase } from "../../../shared/model-install.ts";
import { LocalGenFit, type LocalGenRow } from "../../../shared/local-gen.ts";
import { NativeRuntimeState, type PluginRuntimeInstall } from "../../../shared/plugins.ts";

/** Where a row stands, each with the one button (or menu) it ends in. Also the row's `data-local-gen-step`. */
export const LocalGenStep = {
  /** Ready to make: ⋯ holds Remove. */
  Ready: "ready",
  /** Downloading, or installing what it downloaded: Stop. */
  Downloading: "downloading",
  /** Fits (or may fit) and isn't downloaded: Download. */
  Download: "download",
  /** The last download stopped on an error, or was cut off: Try again, or Continue. */
  Retry: "retry",
  /** Downloaded, but the engine doesn't start here: Download again, when there is a download. */
  Broken: "broken",
  /** This computer can't run it: Genex cloud makes it instead. */
  TooWeak: "too-weak",
  /** Genex has no download for this computer. */
  Unavailable: "unavailable",
} as const;
export type LocalGenStep = (typeof LocalGenStep)[keyof typeof LocalGenStep];

/** One row's step, with what its words need. */
export interface LocalGenRowView {
  step: LocalGenStep;
  /** The whole download for this computer, model files included; 0 when there is none. */
  bytes: number;
  /** Downloading, or stopped by the person: how far; and whether it is unpacking and checking what it downloaded. */
  done?: number;
  total?: number;
  installing?: boolean;
  /** Retry: why the last download stopped; Broken: why the engine doesn't start. */
  error?: string;
  /** Retry: Genex closed mid-download, so the row says so and its button continues where it stopped. */
  interrupted?: boolean;
  /** Retry: the person pressed Stop; `done` of `total` are kept and its button continues from there. */
  paused?: boolean;
  /** Download: Genex couldn't read this PC's graphics card, so the row says what it needs. */
  unsure?: boolean;
}

/** The install phases after the bytes are in: unpacking, checking, placing the model files. */
const INSTALLING: ReadonlySet<string> = new Set([InstallPhase.Verifying, InstallPhase.Extracting]);
/** The end of a download that leaves an error to show. */
const STOPPED_ON_ERROR: ReadonlySet<string> = new Set([InstallPhase.Failed]);
/** The engine was found but doesn't run: too old, or it fails to start. */
const NOT_RUNNING: ReadonlySet<string> = new Set([NativeRuntimeState.Incompatible, NativeRuntimeState.Failed]);

/** Where one row stands (module comment): a download under way first, then ready, then what this computer allows. */
export function localGenRowView(row: LocalGenRow): LocalGenRowView {
  const bytes = row.runtime.download?.bytes ?? 0;
  const job = row.installation;
  if (job?.active)
    return {
      step: LocalGenStep.Downloading,
      bytes,
      done: job.completed,
      total: job.total,
      installing: INSTALLING.has(job.phase),
    };
  if (row.runtime.state === NativeRuntimeState.Ready) return { step: LocalGenStep.Ready, bytes };
  if (row.fit === LocalGenFit.TooWeak) return { step: LocalGenStep.TooWeak, bytes };
  if (NOT_RUNNING.has(row.runtime.state)) return { step: LocalGenStep.Broken, bytes, error: row.runtime.detail };
  if (!bytes) return { step: LocalGenStep.Unavailable, bytes };
  // Cut off when Genex closed: the installer's own note is for developers, and the bytes it kept resume.
  if (job?.phase === InstallPhase.Interrupted) return { step: LocalGenStep.Retry, bytes, interrupted: true };
  // Stopped by the person: the bytes it got are kept and resume; stopped before any, it simply starts over.
  if (job?.phase === InstallPhase.Cancelled && job.completed > 0)
    return { step: LocalGenStep.Retry, bytes, paused: true, done: job.completed, total: job.total };
  if (job && STOPPED_ON_ERROR.has(job.phase)) return { step: LocalGenStep.Retry, bytes, error: job.error ?? "" };
  return { step: LocalGenStep.Download, bytes, unsure: row.fit === LocalGenFit.Unknown };
}

/** One reading of a download's progress, kept to tell its speed. */
export interface DownloadSample {
  done: number;
  at: number;
}

/** The least time between two readings that tells a speed, and how much the newest reading counts. */
const SPEED_MIN_MS = 1000;
const SPEED_WEIGHT = 0.3;

/**
 * How long a download has left, from its last reading and this one, smoothed with the speed seen
 * before (bytes per millisecond); null until it has moved.
 */
export function downloadLeft(
  before: (DownloadSample & { speed: number | null }) | null,
  now: DownloadSample,
  total: number,
): { leftMs: number | null; speed: number | null } {
  if (!before || now.at - before.at < SPEED_MIN_MS || now.done <= before.done)
    return { leftMs: before?.speed ? (total - now.done) / before.speed : null, speed: before?.speed ?? null };
  const seen = (now.done - before.done) / (now.at - before.at);
  const speed = before.speed ? before.speed * (1 - SPEED_WEIGHT) + seen * SPEED_WEIGHT : seen;
  return { leftMs: Math.max(0, total - now.done) / speed, speed };
}

/** What the card keeps of a running download between reads: its last reading, speed and time left. */
export type DownloadReading = DownloadSample & { speed: number | null; leftMs: number | null };

/**
 * A download's next reading, taken at `at`, and its time left; nothing once no download runs. Only
 * records of bytes arriving count: one that is starting says 0 even when a continued download picks
 * up gigabytes in, and that jump is no speed.
 */
export function downloadReading(
  before: DownloadReading | undefined,
  job: PluginRuntimeInstall | null,
  at: number,
): DownloadReading | undefined {
  if (!job?.active) return undefined;
  if (job.phase !== InstallPhase.Downloading) return before;
  const now = { done: job.completed, at };
  const { leftMs, speed } = downloadLeft(before ?? null, now, job.total);
  // A reading that told no speed keeps the one before it, so the clock stays put rather than jumping.
  return speed === before?.speed && before ? { ...before, leftMs } : { ...now, speed, leftMs };
}
