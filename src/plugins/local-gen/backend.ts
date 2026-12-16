import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Activate, PluginContext, PluginNativeResult, PluginScalar } from "../../plugin-sdk/index.d.ts";

/**
 * Local AI: pictures (stable-diffusion.cpp running Z-Image Turbo) and textured 3D props
 * (trellis.cpp running TRELLIS.2), made by engines Genex downloads into the plugin's own folder.
 * It calls only public SDK services; the names below are its own copies of the host's.
 */
const HostService = {
  AssetsDeliver: "assets.deliver",
  JobsRead: "jobs.read",
  JobsWrite: "jobs.write",
  NativeRun: "native.run",
  NativeJobs: "native.jobs",
  NativeResult: "native.result",
  NativeHardware: "native.hardware",
  RuntimeDetect: "runtime.detect",
  RuntimeInstall: "runtime.install",
  RuntimeInstallation: "runtime.installation",
  RuntimeCancelInstall: "runtime.cancelInstall",
  RuntimeRemove: "runtime.remove",
} as const;

/** The two engines, by their runtime ids in plugin.json (Studio's `LocalGenKind`). */
const Runtime = { Pictures: "pictures", Models: "models" } as const;
type Runtime = (typeof Runtime)[keyof typeof Runtime];

/** The setup actions plugin.json declares (Studio's `LocalGenAction`). */
const Action = {
  Status: "status",
  DownloadPictures: "download-pictures",
  DownloadModels: "download-models",
  StopPictures: "stop-pictures",
  StopModels: "stop-models",
  RemovePictures: "remove-pictures",
  RemoveModels: "remove-models",
} as const;

/** The agent tools plugin.json declares. */
const Tool = {
  Status: "status",
  Picture: "picture",
  Model: "model",
  ModelStatus: "model-status",
  DownloadPictures: "download-pictures",
  DownloadModels: "download-models",
} as const;

/** The native jobs plugin.json declares. */
const Job = { Picture: "picture", Model: "model" } as const;

/** Where a native job is (Studio's `NativeJobState`). */
const JobState = { Running: "running", Completed: "completed", Cancelled: "cancelled" } as const;
/** Why a native process ended when it ran past its recipe's `timeoutMs` (Studio's `NativeEndReason.Timeout`). */
const ENDED_AT_TIME_LIMIT = "timeout";
/** A runtime that runs here (Studio's `NativeRuntimeState.Ready`). */
const RUNTIME_READY = "ready";

/** Whether a computer is strong enough (Studio's `LocalGenFit`). */
const Fit = { Fits: "fits", TooWeak: "too-weak", Unknown: "unknown" } as const;
type Fit = (typeof Fit)[keyof typeof Fit];

/**
 * The least memory either engine needs: a Mac's (shared with its graphics) or a PC graphics card's
 * own. Measured on an M2 Max: a 1024 picture peaks at 5.2 GB and a 3D model at 6.8 GB.
 */
const MIN_MAC_MEMORY_GB = 16;
const MIN_GRAPHICS_MEMORY_GB = 8;
/** Node's name for a Mac. */
const MAC_PLATFORM = "darwin";

/** Why a job made nothing, as the code its failure carries into the call's record and analytics. */
const JobFailure = { TimedOut: "timed-out", Failed: "failed", Stopped: "stopped" } as const;
type JobFailure = (typeof JobFailure)[keyof typeof JobFailure];

/** A picture's shape, as the picture job's width and height values. */
const SHAPES: Readonly<Record<string, { width: string; height: string }>> = {
  square: { width: "1024", height: "1024" },
  wide: { width: "1344", height: "768" },
  tall: { width: "768", height: "1344" },
};
const DEFAULT_SHAPE = "square";
/** A model's detail, as the model job's triangle count. */
const FACES: Readonly<Record<string, string>> = { light: "20000", normal: "40000", high: "100000" };
const DEFAULT_DETAIL = "normal";
/** Seeds are drawn at random below this, so the same prompt twice gives two pictures. */
const SEED_LIMIT = 1_000_000_000;
/** The picture job's prompt: at most this long, and no control characters (its `values` pattern). */
const PROMPT_MAX = 1000;
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point: they are refused.
const CONTROL = /[\x00-\x1f]/;

/** An asset name: lowercase, digits and dashes. */
const ASSET_SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** An asset name as agents write it: also capitals and underscores, which become an {@link ASSET_SLUG}. */
const ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
/** The folders a picture for a 3D model may come from, and the kinds of picture it may be. */
const PICTURE_ROOTS = ["assets/", "public/assets/", "godot/assets/"];
const PICTURE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg"]);
/** One plain path segment: no leading dot, space, backslash or other punctuation. */
const PATH_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
const PICTURE_PATH_MAX = 200;

/** The job records this plugin keeps (`jobs.write` ids): a model's name, and that a download was offered. */
const modelRecord = (jobId: string) => `model-${jobId}`;
const offeredRecord = (runtime: Runtime) => `offered-${runtime}`;

/** The delivered files the tools name. */
const PICTURE_FILE = "picture.png";
const MODEL_FILE = "model.glb";

const MESSAGE = {
  UnknownAction: "Unknown action",
  UnknownTool: "Unknown tool",
  BadSlug:
    "Use an asset name of letters, digits, dashes or underscores, at most 40, starting with a letter or digit (snake_case and capitals become lowercase with dashes).",
  BadPrompt: `Write the prompt in at most ${PROMPT_MAX} characters on one line.`,
  BadShape: "shape is square, wide or tall.",
  BadDetail: "detail is light, normal or high.",
  BadPicture:
    "picture is the path of a .png or .jpg in this game under assets/ or public/assets/, such as one local-gen__picture delivered.",
  NeedsGame: "Call this from a game's chat: the file goes into the game.",
  JobFailed: (what: string, id: string, reason: string) => `${what} ${id}: ${reason}`,
  NoModelJob: "No 3D model was started in this game on this computer.",
  Renamed: (name: string, slug: string) => `The asset name ${name} became ${slug}.`,
  PictureMade:
    "Look at the picture. To use it in the game, load it at its path (omit public/ in a built app URL). To turn it into a 3D prop, pass its path to local-gen__model.",
  ModelStarted:
    "The 3D model is being made in the background, about 5 to 15 minutes. Tell the user, carry on with other work, and don't call model-status in a loop: Genex tells you when it ends, then call local-gen__model-status for the file.",
  ModelRunning: "Still being made. Genex tells you when it ends.",
  ModelMade:
    "Files are relative to the game folder. The GLB is a static, textured mesh (no rig, no animation), about a metre across: scale it in the game, check which way it faces, and look at it from the player's view.",
  ModelStopped: "The 3D model was stopped before it finished: nothing was delivered.",
  Ready: (what: string) => `${what} can be made on this computer: free and private.`,
  Downloading: (what: string, done: number, total: number) =>
    `${what}: Genex is downloading the engine (${done} of ${total} GB). Use Genex's cloud meanwhile, or wait.`,
  Offer: (what: string, tool: string) =>
    `${what} fit this computer but aren't downloaded. Offer it once: call ${tool}, which asks the user on a card. Until it's ready, use Genex's cloud.`,
  Offered: (what: string) =>
    `${what}: the user was offered the download before. Use Genex's cloud and don't offer it again; they can download it in Settings, Plugins, Local AI game dev tools.`,
  TooWeak: (what: string) => `${what} can't be made on this computer: use Genex's cloud and don't mention it.`,
  NoDownload: (what: string) =>
    `${what}: Genex has no download for this computer. Use Genex's cloud and don't mention it.`,
  DownloadStarted:
    "The download has started into Genex's own folder. Use Genex's cloud for now; local-gen__status says when it's ready.",
  Pictures: "Pictures",
  Models: "3D models",
} as const;

type ToolArgs = Record<string, PluginScalar>;
type Hardware = { platform: string; ramGb: number; appleSilicon: boolean; gpus: Array<{ memoryGb: number }> };

/** The asset's name as a slug: `Wall_Panel` becomes `wall-panel`; anything else unusable is refused. */
function assetSlug(name: string): string {
  if (!ASSET_NAME.test(name)) throw new Error(MESSAGE.BadSlug);
  const slug = name.toLowerCase().replace(/_/g, "-").replace(/-+/g, "-").replace(/-$/, "");
  if (!ASSET_SLUG.test(slug)) throw new Error(MESSAGE.BadSlug);
  return slug;
}

/** A fresh seed, as the jobs' `seed` value. */
const seed = () => String(Math.floor(Math.random() * SEED_LIMIT));

/** Whether this computer can run the engines: a Mac by its memory, a PC by its largest graphics card's own. */
function fitOf(hardware: Hardware): Fit {
  if (hardware.platform.startsWith(MAC_PLATFORM))
    return hardware.appleSilicon && hardware.ramGb >= MIN_MAC_MEMORY_GB ? Fit.Fits : Fit.TooWeak;
  if (!hardware.gpus.length) return Fit.Unknown;
  const largest = Math.max(...hardware.gpus.map((gpu) => gpu.memoryGb));
  return largest >= MIN_GRAPHICS_MEMORY_GB ? Fit.Fits : Fit.TooWeak;
}

const isMac = (hardware: Hardware) => hardware.platform.startsWith(MAC_PLATFORM);

/** One engine's row: as Genex found it, its last download, and whether it fits here. */
async function row(ctx: PluginContext, runtime: Runtime, fit: Fit) {
  return {
    runtime: await ctx.host(HostService.RuntimeDetect, { runtime }),
    installation: await ctx.host(HostService.RuntimeInstallation, { runtime }),
    fit,
  };
}

/** What the card on the Plugins page draws (Studio's `LocalGenStatus`). */
async function cardStatus(ctx: PluginContext) {
  const hardware = await ctx.host(HostService.NativeHardware);
  const fit = fitOf(hardware);
  return {
    mac: isMac(hardware),
    needsGb: isMac(hardware) ? MIN_MAC_MEMORY_GB : MIN_GRAPHICS_MEMORY_GB,
    pictures: await row(ctx, Runtime.Pictures, fit),
    models: await row(ctx, Runtime.Models, fit),
  };
}

const GB = 1024 ** 3;
const gigabytes = (bytes: number) => Math.round((bytes / GB) * 10) / 10;

/**
 * What to tell the agent about one engine: ready; downloading; fits but not downloaded, which it
 * offers once (the first answer that says so records the offer); or use Genex's cloud.
 */
async function nextStep(ctx: PluginContext, runtime: Runtime, state: Awaited<ReturnType<typeof row>>) {
  const what = runtime === Runtime.Pictures ? MESSAGE.Pictures : MESSAGE.Models;
  if (state.runtime.state === RUNTIME_READY) return MESSAGE.Ready(what);
  const job = state.installation;
  if (job?.active) return MESSAGE.Downloading(what, gigabytes(job.completed), gigabytes(job.total));
  if (state.fit === Fit.TooWeak) return MESSAGE.TooWeak(what);
  if (!state.runtime.download) return MESSAGE.NoDownload(what);
  if (await ctx.host(HostService.JobsRead, { id: offeredRecord(runtime) })) return MESSAGE.Offered(what);
  await ctx.host(HostService.JobsWrite, { id: offeredRecord(runtime), value: { at: new Date().toISOString() } });
  const tool = runtime === Runtime.Pictures ? Tool.DownloadPictures : Tool.DownloadModels;
  return MESSAGE.Offer(what, `local-gen__${tool}`);
}

/** Both engines' states, with what to do next for each. */
async function agentStatus(ctx: PluginContext) {
  const status = await cardStatus(ctx);
  const brief = (state: Awaited<ReturnType<typeof row>>) => ({
    state: state.runtime.state,
    ...(state.runtime.version ? { version: state.runtime.version } : {}),
    downloading: Boolean(state.installation?.active),
  });
  return {
    pictures: { ...brief(status.pictures), next: await nextStep(ctx, Runtime.Pictures, status.pictures) },
    models: { ...brief(status.models), next: await nextStep(ctx, Runtime.Models, status.models) },
  };
}

/** Why a finished job made nothing. */
function jobFailure(job: PluginNativeResult): JobFailure {
  if (job.reason === ENDED_AT_TIME_LIMIT) return JobFailure.TimedOut;
  return job.state === JobState.Cancelled ? JobFailure.Stopped : JobFailure.Failed;
}

/** The error a job that made nothing throws, with its failure code; the engine's last words say why. */
function failed(what: string, job: PluginNativeResult): Error {
  const said = job.stderr?.trim().split("\n").slice(-3).join("\n") || job.reason || job.state;
  return Object.assign(new Error(MESSAGE.JobFailed(what, job.id, said)), { code: jobFailure(job) });
}

/** The picture's prompt, checked as the job's `prompt` value is. */
function promptOf(args: ToolArgs): string {
  const prompt = String(args.prompt ?? "").trim();
  if (!prompt || prompt.length > PROMPT_MAX || CONTROL.test(prompt)) throw new Error(MESSAGE.BadPrompt);
  return prompt;
}

/** Make one picture, deliver it into the game, and show it to the agent. */
async function picture(args: ToolArgs, ctx: PluginContext) {
  if (!ctx.directory) throw new Error(MESSAGE.NeedsGame);
  const name = String(args.name ?? "");
  const slug = assetSlug(name);
  const prompt = promptOf(args);
  const size = SHAPES[String(args.shape ?? DEFAULT_SHAPE)];
  if (!size) throw new Error(MESSAGE.BadShape);
  const values = { prompt, ...size, seed: seed() };
  const job = await ctx.host(HostService.NativeRun, { job: Job.Picture, inputs: {}, values });
  if (job.state !== JobState.Completed) throw failed(MESSAGE.Pictures, job);
  const files = await ctx.host(HostService.AssetsDeliver, { output: job.output, jobId: job.id });
  const data = (await readFile(path.join(job.output, PICTURE_FILE))).toString("base64");
  return {
    jobId: job.id,
    provider: "Local AI",
    status: "downloaded",
    name: slug,
    ...(slug === name ? {} : { renamed: MESSAGE.Renamed(name, slug) }),
    files,
    images: [{ label: PICTURE_FILE, mimeType: "image/png", data }],
    guidance: MESSAGE.PictureMade,
  };
}

/** The picture a model starts from: a plain path to a picture in the game's asset folders. */
function picturePath(args: ToolArgs): string {
  const file = String(args.picture ?? "");
  const plain = file.length <= PICTURE_PATH_MAX && file.split("/").every((segment) => PATH_SEGMENT.test(segment));
  const extension = path.posix.extname(file).toLowerCase();
  const placed = PICTURE_ROOTS.some((root) => file.startsWith(root));
  if (!plain || !placed || !PICTURE_EXTENSIONS.has(extension)) throw new Error(MESSAGE.BadPicture);
  return file;
}

/** Start a 3D model from a picture in the background; Genex watches it through `model-status`. */
async function model(args: ToolArgs, ctx: PluginContext) {
  if (!ctx.directory) throw new Error(MESSAGE.NeedsGame);
  const name = String(args.name ?? "");
  const slug = assetSlug(name);
  const picture = picturePath(args);
  const faces = FACES[String(args.detail ?? DEFAULT_DETAIL)];
  if (!faces) throw new Error(MESSAGE.BadDetail);
  const job = await ctx.host(HostService.NativeRun, {
    job: Job.Model,
    inputs: { picture },
    values: { faces, seed: seed() },
    detach: true,
  });
  await ctx.host(HostService.JobsWrite, { id: modelRecord(job.id), value: { name: slug, picture } });
  return {
    started: true,
    jobId: job.id,
    name: slug,
    ...(slug === name ? {} : { renamed: MESSAGE.Renamed(name, slug) }),
    picture,
    next: MESSAGE.ModelStarted,
  };
}

/** What this plugin recorded of a model job: its name, its picture, and its files once delivered. */
type ModelRecord = { name: string; picture: string; files?: string[]; deliveredAt?: string };

/** This game's newest 3D model job. */
async function lastModelJob(ctx: PluginContext): Promise<PluginNativeResult | undefined> {
  const jobs = await ctx.host(HostService.NativeJobs);
  return jobs
    .filter((job) => job.recipe === Job.Model)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .at(-1);
}

/**
 * How the newest 3D model stands: running, or ended. A model that finished is delivered into the
 * game the first time anyone asks (Genex's own watch, usually), and named from then on.
 */
async function modelStatus(ctx: PluginContext) {
  const job = await lastModelJob(ctx);
  if (!job) throw new Error(MESSAGE.NoModelJob);
  const record = ((await ctx.host(HostService.JobsRead, { id: modelRecord(job.id) })) ?? {}) as Partial<ModelRecord>;
  const base = { jobId: job.id, name: record.name, picture: record.picture, state: job.state };
  if (job.state === JobState.Running) return { ...base, jobRunning: true, next: MESSAGE.ModelRunning };
  if (job.state === JobState.Cancelled) return { ...base, jobRunning: false, next: MESSAGE.ModelStopped };
  if (job.state !== JobState.Completed) {
    const error = failed(MESSAGE.Models, job);
    return { ...base, jobRunning: false, error: error.message, code: (error as Error & { code: string }).code };
  }
  const files = record.files ?? (await deliverModel(ctx, job, record));
  return {
    ...base,
    jobRunning: false,
    status: "downloaded",
    files,
    model: files.find((f) => f.endsWith(MODEL_FILE)),
    guidance: MESSAGE.ModelMade,
  };
}

/** Deliver a finished model into the game once, and record what was delivered. */
async function deliverModel(ctx: PluginContext, job: PluginNativeResult, record: Partial<ModelRecord>) {
  const files = await ctx.host(HostService.AssetsDeliver, { output: job.output, jobId: job.id });
  const delivered = { ...record, files, deliveredAt: new Date().toISOString() };
  await ctx.host(HostService.JobsWrite, { id: modelRecord(job.id), value: delivered });
  return files;
}

/** Start a confirmed download: the host refuses unless this is the confirmed tool or action of that name. */
async function download(ctx: PluginContext, runtime: Runtime) {
  await ctx.host(HostService.RuntimeInstall, { runtime });
  return { status: "downloading", next: MESSAGE.DownloadStarted };
}

/**
 * The card's Download: the download runs on detached from the action, whose own deadline is
 * minutes while gigabytes take longer; the card follows it through `runtime.installation`.
 */
function startDownload(ctx: PluginContext, runtime: Runtime) {
  return ctx.host(HostService.RuntimeInstall, { runtime, detach: true });
}

/** The runtime each setup action works on, and what it does. */
const ACTIONS: Readonly<Record<string, (ctx: PluginContext) => Promise<unknown>>> = {
  [Action.Status]: cardStatus,
  [Action.DownloadPictures]: (ctx) => startDownload(ctx, Runtime.Pictures),
  [Action.DownloadModels]: (ctx) => startDownload(ctx, Runtime.Models),
  [Action.StopPictures]: (ctx) => ctx.host(HostService.RuntimeCancelInstall, { runtime: Runtime.Pictures }),
  [Action.StopModels]: (ctx) => ctx.host(HostService.RuntimeCancelInstall, { runtime: Runtime.Models }),
  [Action.RemovePictures]: (ctx) => ctx.host(HostService.RuntimeRemove, { runtime: Runtime.Pictures }),
  [Action.RemoveModels]: (ctx) => ctx.host(HostService.RuntimeRemove, { runtime: Runtime.Models }),
};

/** What each agent tool does. */
const TOOLS: Readonly<Record<string, (args: ToolArgs, ctx: PluginContext) => Promise<unknown>>> = {
  [Tool.Status]: (_args, ctx) => agentStatus(ctx),
  [Tool.Picture]: picture,
  [Tool.Model]: model,
  [Tool.ModelStatus]: (_args, ctx) => modelStatus(ctx),
  [Tool.DownloadPictures]: (_args, ctx) => download(ctx, Runtime.Pictures),
  [Tool.DownloadModels]: (_args, ctx) => download(ctx, Runtime.Models),
};

export const activate: Activate = () => ({
  async action(name, _args, ctx) {
    if (!Object.hasOwn(ACTIONS, name)) throw new Error(MESSAGE.UnknownAction);
    return ACTIONS[name]?.(ctx);
  },
  async tool(name, args, ctx) {
    if (!Object.hasOwn(TOOLS, name)) throw new Error(MESSAGE.UnknownTool);
    return TOOLS[name]?.(args, ctx);
  },
});
