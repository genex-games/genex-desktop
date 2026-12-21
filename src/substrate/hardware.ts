/**
 * Hardware detection & model fit.
 *
 * "Weak local model produces garbage games" is a listed corner case; the honest answer is to
 * know the machine and say what it can actually run, rather than letting the user discover it
 * after a 20 GB download and a run of bad output.
 *
 * Fit rule (from the plan): model file (≈ params × 0.55–0.65 GB/B at Q4/MXFP4) + KV cache
 * (0.5–3 GB) + 1–2 GB overhead must fit in the model budget — the whole machine's RAM is never
 * available to the model.
 *
 * That budget is ⅔ of RAM elsewhere, but 0.72 on Apple Silicon, where unified memory means Metal
 * is handed far more than a discrete GPU would get. Measured on an M2 Max/32 GB:
 * Ollama reported `gpu memory available 24.5 GiB` — 76.5% of the machine — and an 18.2 GB model
 * loaded with all 66 layers on the GPU at 18.0 GiB peak, with 22.5 GiB still free. At ⅔ the studio
 * would have told the user that its own verified default model did not fit.
 *
 * A PC's graphics cards (`gpu-memory.ts`) add their own memory, less 1 GB each for the desktop and
 * the driver. A model within that runs entirely on the card; a larger one that still fits the whole
 * budget runs split between the card and RAM, slower, as Ollama loads it. A 24 GB card with 32 GB
 * of RAM holds 23 + 21.3 GB: before the card was counted, a 21.7 GB model did not "fit" it. Best
 * fit is the first ranked model that runs on the card, ahead of any that runs split.
 */
import { execFile } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";
import catalog from "./models-catalog.json" with { type: "json" };
import { SECOND_MS } from "../shared/duration.ts";
import { StudioPlatform } from "../shared/boot.ts";
import { detectGpus, type GpuInfo } from "./gpu-memory.ts";
import { versionGte } from "./plugins/marketplace.ts";
import { isManagedModelId, managedModel } from "./bonsai/manifest.ts";

const execFileAsync = promisify(execFile);

const BYTES_PER_GB = 1024 ** 3;
const BYTES_PER_MB = 1024 ** 2;
/** The share of RAM the model may take: 0.72 on Apple Silicon (see the header), ⅔ elsewhere. */
const APPLE_SILICON_MODEL_SHARE = 0.72;
const OTHER_MODEL_SHARE = 2 / 3;
/** What each graphics card keeps for the desktop and its driver, out of a model's reach. */
const GPU_RESERVE_GB = 1;
/** Runtime overhead added to weights and KV cache (the plan's 1–2 GB). */
const MODEL_OVERHEAD_GB = 1.5;
/** KV cache: this share of the weights, clamped to the plan's 0.5–3 GB. */
const KV_CACHE_SHARE = 0.12;
const KV_CACHE_MIN_GB = 0.5;
const KV_CACHE_MAX_GB = 3;
/** A machine this close under a tier's RAM floor still gets the tier (16 GB reads as 15.9). */
const TIER_RAM_SLACK_GB = 0.5;
/** How long `availableMemory` reuses its answer, and how long vm_stat may take. */
const MEMORY_CACHE_MS = 2 * SECOND_MS;
const VM_STAT_TIMEOUT_MS = 2 * SECOND_MS;
/** vm_stat's page size when its header does not say (Apple Silicon's 16 KiB). */
const DEFAULT_PAGE_SIZE_BYTES = 16_384;

const MESSAGE = {
  NoTiers: "the model catalog lists no hardware tiers",
} as const;

/** `value` rounded to one decimal place, as every GB figure is shown. */
function oneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

export interface HardwareInfo {
  cpu: string;
  ramBytes: number;
  ramGb: number;
  /** Rough budget for model weights + KV cache: RAM's share plus `gpuModelGb`. */
  usableModelGb: number;
  /** A PC's graphics cards a model can run on, largest first; empty on a Mac or without one. */
  gpus: GpuInfo[];
  /** The part of `usableModelGb` on those cards: a model within it runs entirely there. */
  gpuModelGb: number;
  platform: string;
  arch: string;
  appleSilicon: boolean;
}

/** One catalog model. `about` is the user's one line; `notes` is evidence that is never displayed. */
export interface CatalogModel {
  name: string;
  /** A plain word after the name that tells two builds of one model apart ("Bonsai 2 27B Lite"). */
  variant?: string;
  engine?: string;
  sizeGb: number;
  /**
   * What it holds in the model budget at its pinned context, weights and cache, when that is not
   * the download: Qwen 4 on Studio's llama.cpp reads its 11.5 GB n-gram table from disk.
   */
  memoryGb?: number;
  tools: boolean;
  vision: boolean;
  /** MLX builds and Bonsai packs are Apple-Silicon only — never offered on hardware that cannot run them. */
  appleSilicon?: boolean;
  /** Managed packs also have a minimum machine (Bonsai: 16 GB). */
  minRamGb?: number;
  /** Runs only on an x64 Windows or Linux PC, on the llama.cpp build Studio downloads there. */
  pc?: boolean;
  /** The Apple-Silicon build of the same weights; on Apple Silicon only that build is shown. */
  mlx?: string;
  /** Measured only on a Mac: a PC lists it under More models, never ranked, until one measures it. */
  rankedOnMacOnly?: boolean;
  about: string;
  notes?: string;
}

export interface CatalogTier {
  minRamGb: number;
  expectation: string;
  label: string;
  /** Model ids in rank order: the first one that fits the machine is its Best fit. */
  picks: string[];
}

/** A catalog model judged against one machine. */
export interface CatalogChoice
  extends Omit<CatalogModel, "notes" | "mlx" | "minRamGb" | "pc" | "memoryGb" | "rankedOnMacOnly"> {
  model: string;
  fits: boolean;
  /** Weights + context + overhead, the figure compared with the machine's model budget. */
  needGb: number;
  /** On a Mac, the smallest common Mac memory size whose budget holds this model; null when none does, and on a PC. */
  needsRamGb: number | null;
  /** It fits only split between a PC's graphics card and RAM: it runs, slower. */
  split: boolean;
  reason: string;
}

/**
 * The graphics cards, kept once found: a card does not come or go while the app runs. No card is
 * asked again next time, so a slow first answer (a cold `nvidia-smi`) is not kept for the session.
 */
let foundGpus: GpuInfo[] | null = null;
async function sessionGpus(): Promise<GpuInfo[]> {
  if (foundGpus) return foundGpus;
  const gpus = await detectGpus();
  if (gpus.length) foundGpus = gpus;
  return gpus;
}

/** The model budget on a PC's graphics cards: each card's memory less what it keeps for itself. */
function gpuBudget(gpus: readonly GpuInfo[]): number {
  return gpus.reduce((sum, gpu) => sum + Math.max(0, gpu.memoryGb - GPU_RESERVE_GB), 0);
}

/** What detection finds on a machine, before its model budget is worked out. */
export interface DetectedMachine {
  cpu: string;
  ramBytes: number;
  platform: string;
  arch: string;
  gpus: GpuInfo[];
}

/** A machine's hardware and the model budget it makes: RAM's share plus its graphics cards'. */
export function hardwareOf({ cpu, ramBytes, platform, arch, gpus }: DetectedMachine): HardwareInfo {
  const ramGb = ramBytes / BYTES_PER_GB;
  const appleSilicon = platform === StudioPlatform.Mac && arch === "arm64";
  const gpuModelGb = oneDecimal(gpuBudget(gpus));
  return {
    cpu,
    ramBytes,
    ramGb: oneDecimal(ramGb),
    usableModelGb: oneDecimal(ramGb * budgetShare(appleSilicon) + gpuModelGb),
    gpus,
    gpuModelGb,
    platform,
    arch,
    appleSilicon,
  };
}

/** This machine: its processor, RAM and graphics cards, and the model budget they make. */
export async function detectHardware(gpusOf: () => Promise<GpuInfo[]> = sessionGpus): Promise<HardwareInfo> {
  let cpu = os.cpus()[0]?.model ?? "unknown";
  if (process.platform === "darwin") {
    try {
      const { stdout } = await execFileAsync("sysctl", ["-n", "machdep.cpu.brand_string"]);
      cpu = stdout.trim() || cpu;
    } catch {
      /* keep the os.cpus() value */
    }
  }
  const gpus = await gpusOf().catch(() => [] as GpuInfo[]);
  return hardwareOf({ cpu, ramBytes: os.totalmem(), platform: process.platform, arch: process.arch, gpus });
}

export function tiers(): CatalogTier[] {
  return catalog.tiers as unknown as CatalogTier[];
}

export function catalogModels(): Record<string, CatalogModel> {
  return catalog.models as unknown as Record<string, CatalogModel>;
}

/**
 * The RAM a machine's tier is chosen by: its own, or a PC's graphics memory taken as the RAM that
 * would give the same budget, whichever is larger. A 24 GB card with 16 GB of RAM ranks the 32 GB
 * tier's models, which run on the card; a small card leaves a large-RAM PC's tier as it was.
 */
function tierRamGb(hw: HardwareInfo): number {
  return Math.max(hw.ramGb, hw.gpuModelGb / budgetShare(hw.appleSilicon));
}

/** The tier whose RAM requirement this machine meets (highest match). */
export function tierFor(ramGb: number): CatalogTier {
  const [lowest, ...higher] = tiers();
  if (!lowest) throw new Error(MESSAGE.NoTiers);
  let best = lowest;
  for (const tier of higher) if (ramGb + TIER_RAM_SLACK_GB >= tier.minRamGb) best = tier;
  return best;
}

export interface Recommendation {
  tier: CatalogTier;
  hardware: HardwareInfo;
  /** The tier's ranked models that fit this machine; the first is Best fit. */
  picks: CatalogChoice[];
  /** Every other model this machine's architecture can run, smallest first, fitting or not. */
  more: CatalogChoice[];
  defaultModel: string | null;
}

/** Common Mac memory sizes, for "Needs a 128 GB Mac". */
const MEMORY_SIZES_GB = [16, 18, 24, 32, 36, 48, 64, 96, 128, 192, 256, 512];

function budgetShare(appleSilicon: boolean): number {
  return appleSilicon ? APPLE_SILICON_MODEL_SHARE : OTHER_MODEL_SHARE;
}

/** Weights + KV cache + 1–2 GB overhead: the figure the plan's fit rule compares. */
function neededGb(sizeGb: number): number {
  return sizeGb + kvCacheGb(sizeGb) + MODEL_OVERHEAD_GB;
}

/** The smallest common Mac memory size whose budget holds `needed` GB; a PC is told the size itself. */
function macNeeded(needed: number, hw: HardwareInfo): number | null {
  if (hw.platform !== StudioPlatform.Mac) return null;
  return MEMORY_SIZES_GB.find((ram) => oneDecimal(ram * budgetShare(hw.appleSilicon)) >= needed) ?? null;
}

/** Why a model fits or not, in the words the harness reads (never shown to the person). */
function fitReason(sizeGb: number, needed: number, hw: HardwareInfo, split: boolean, memoryGb?: number): string {
  const weights =
    memoryGb === undefined ? `${sizeGb} GB weights + ~${kvCacheGb(sizeGb)} GB context` : `~${memoryGb} GB in memory`;
  if (needed > hw.usableModelGb)
    return `needs ~${Math.round(needed)} GB, this machine has ~${hw.usableModelGb} GB usable`;
  if (split) return `${weights} fits in ~${hw.usableModelGb} GB usable, split between the GPU and RAM (slower)`;
  if (hw.gpuModelGb > 0) return `${weights} fits in ~${hw.gpuModelGb} GB of GPU memory`;
  return `${weights} fits in ~${hw.usableModelGb} GB usable`;
}

/**
 * Fit of any model size (catalog or a looked-up Ollama tag) on this machine. `memoryGb`, when a
 * catalog entry states it, is its weights and cache together, so only the overhead is added.
 */
export function fitFor(
  sizeGb: number,
  hw: HardwareInfo,
  memoryGb?: number,
): Pick<CatalogChoice, "fits" | "needGb" | "needsRamGb" | "split" | "reason"> {
  const needed = memoryGb === undefined ? neededGb(sizeGb) : memoryGb + MODEL_OVERHEAD_GB;
  const fits = needed <= hw.usableModelGb;
  const split = fits && hw.gpuModelGb > 0 && needed > hw.gpuModelGb;
  return {
    fits,
    needGb: oneDecimal(needed),
    needsRamGb: macNeeded(needed, hw),
    split,
    reason: fitReason(sizeGb, needed, hw, split, memoryGb),
  };
}

/** An x64 Windows or Linux PC, where Studio's own llama.cpp build runs. */
const isX64Pc = (hw: HardwareInfo): boolean =>
  hw.arch === "x64" && (hw.platform === StudioPlatform.Windows || hw.platform === StudioPlatform.Linux);

/** A model Studio runs itself shows only where one of its pinned llama.cpp builds runs. */
function managedRunsOn(id: string, hw: HardwareInfo): boolean {
  if (!isManagedModelId(id)) return true;
  return Boolean(managedModel(id).runtimeFor({ platform: hw.platform, arch: hw.arch, appleSilicon: hw.appleSilicon }));
}

/** Whether this machine's architecture should see the model at all — one build per model. */
function offered(id: string, model: CatalogModel, hw: HardwareInfo): boolean {
  if (model.appleSilicon && !hw.appleSilicon) return false;
  if (model.pc && !isX64Pc(hw)) return false;
  if (model.minRamGb !== undefined && hw.ramGb < model.minRamGb) return false;
  if (!managedRunsOn(id, hw)) return false;
  // One build per model: on Apple Silicon the MLX sibling replaces the portable GGUF.
  const mlxSibling = model.mlx && model.mlx !== id ? catalogModels()[model.mlx] : undefined;
  return !(hw.appleSilicon && mlxSibling);
}

function choice(id: string, model: CatalogModel, hw: HardwareInfo): CatalogChoice {
  const { notes: _notes, mlx: _mlx, minRamGb: _min, pc: _pc, memoryGb, rankedOnMacOnly: _macOnly, ...shown } = model;
  return { ...shown, model: id, ...fitFor(model.sizeGb, hw, memoryGb) };
}

/** Whether `ollamaVersion` can pull `model`; null (no Ollama running) can, since installing it brings a new one. */
function ollamaCanPull(model: string, ollamaVersion: string | null): boolean {
  const minimum = (catalog as { requiresOllama: Record<string, string> }).requiresOllama[model];
  return !minimum || ollamaVersion === null || versionGte(ollamaVersion, minimum);
}

/**
 * The models that fit this machine, ranked, with the rest under More models. A model the running
 * Ollama (`ollamaVersion`) is too old to pull is never a pick: its Download would fail.
 */
export async function recommendModels(
  hardware?: HardwareInfo,
  ollamaVersion: string | null = null,
): Promise<Recommendation> {
  const hw = hardware ?? (await detectHardware());
  const tier = tierFor(tierRamGb(hw));
  const models = catalogModels();
  const available = Object.entries(models).filter(([id, model]) => offered(id, model, hw));
  const rankable = available.filter(([, model]) => hw.appleSilicon || !model.rankedOnMacOnly);
  const offeredById = new Map(rankable);
  const ranked = tier.picks
    .flatMap((id) => {
      const model = offeredById.get(id);
      return model ? [choice(id, model, hw)] : [];
    })
    .filter((pick) => pick.fits && ollamaCanPull(pick.model, ollamaVersion));
  // A model on the card answers many times faster than one split with RAM: those rank first.
  const picks = [...ranked.filter((pick) => !pick.split), ...ranked.filter((pick) => pick.split)];
  const shown = new Set(picks.map((pick) => pick.model));
  const more = available
    .filter(([id]) => !shown.has(id))
    .map(([id, model]) => choice(id, model, hw))
    .sort((a, b) => a.sizeGb - b.sizeGb);
  return { tier, hardware: hw, picks, more, defaultModel: picks[0]?.model ?? null };
}

function kvCacheGb(modelSizeGb: number): number {
  // 0.5–3 GB in the plan's rule; scale with model size and clamp.
  return Math.min(KV_CACHE_MAX_GB, Math.max(KV_CACHE_MIN_GB, oneDecimal(modelSizeGb * KV_CACHE_SHARE)));
}

/** Installed models the catalog considers superseded — the "stale install" flag. */
export function supersededBy(installedModel: string): string | null {
  const table = (catalog as { superseded: Record<string, string> }).superseded;
  const [base = installedModel] = installedModel.split(":");
  return table[installedModel] ?? table[base] ?? null;
}

export function judgeCandidates(): { local: string[]; delegated: string[] } {
  return (catalog as { judges: { local: string[]; delegated: string[] } }).judges;
}

export function catalogUpdated(): string {
  return (catalog as { updated: string }).updated;
}

/**
 * Memory a new preview window could actually take. `os.freemem()` on macOS is the
 * free-page count alone — 1.3 GB "free" on a 32 GB machine with 8 GB inactive — so a worker
 * limit built on it refused work the machine could easily do. On Darwin the answer is
 * vm_stat's free + inactive + speculative + purgeable pages; elsewhere `os.freemem()` stands.
 * Cached for two seconds: capacity is read before every worker start.
 */
let memoryCache: { at: number; value: { freeMb: number; totalMb: number } } | null = null;
export async function availableMemory(): Promise<{ freeMb: number; totalMb: number }> {
  if (memoryCache && Date.now() - memoryCache.at < MEMORY_CACHE_MS) return memoryCache.value;
  const totalMb = Math.round(os.totalmem() / BYTES_PER_MB);
  let freeMb = Math.round(os.freemem() / BYTES_PER_MB);
  if (process.platform === "darwin") {
    try {
      const available = await darwinAvailableBytes();
      if (available > 0) freeMb = Math.round(available / BYTES_PER_MB);
    } catch {
      /* vm_stat missing or odd: the free-page count is the honest fallback */
    }
  }
  memoryCache = { at: Date.now(), value: { freeMb, totalMb } };
  return memoryCache.value;
}

/** vm_stat's free + inactive + speculative + purgeable pages, in bytes. */
async function darwinAvailableBytes(): Promise<number> {
  const { stdout } = await execFileAsync("vm_stat", [], { timeout: VM_STAT_TIMEOUT_MS });
  const text = String(stdout);
  const pageSize = Number(/page size of (\d+) bytes/.exec(text)?.[1] ?? DEFAULT_PAGE_SIZE_BYTES);
  const pages = (name: string): number => Number(new RegExp(`Pages ${name}:\\s+(\\d+)`).exec(text)?.[1] ?? 0);
  return (pages("free") + pages("inactive") + pages("speculative") + pages("purgeable")) * pageSize;
}
