/**
 * Local-model engine (Ollama is v1's primary workhorse,
 * because an unlimited unattended loop at zero marginal cost is the whole point of local).
 *
 * Two pieces:
 *  - {@link OllamaClient}: the management API (detect, list, pull with progress, capabilities).
 *    Detect-first: if the user already runs Ollama we reuse it, sharing `~/.ollama/models` — no
 *    second copy of a 20 GB model.
 *  - {@link OllamaEngine}: the studio's *own* turn loop talking to it through pi-ai's
 *    OpenAI-compatible provider, so the same code path serves any future provider.
 */
import { setTimeout as delay } from "node:timers/promises";
import {
  type CompleteRequest,
  type CompleteResponse,
  type Engine,
  EngineError,
  type EngineModel,
  ModelContextSource,
  type EngineStatus,
  classifyHttpFailure,
  outOfMemoryFailure,
} from "./types.ts";
import {
  drainPiStream,
  fromPiAssistant,
  isCutConnection,
  longHaulFetch,
  needsVision,
  type PiAssistant,
  piContext,
  type PiStreamFn,
  streamHttpStatus,
} from "./pi-completions.ts";
import { catalogModels, supersededBy } from "../hardware.ts";
import { childEnv } from "../child-env.ts";
import { HOUR_MS, MINUTE_MS, SECOND_MS } from "../../shared/duration.ts";
import { StudioPlatform } from "../../shared/boot.ts";
import { EngineKind, EngineStatusCode } from "../../shared/engine-descriptor.ts";
import { EngineFailureKind } from "../../shared/engine-requests.ts";
import { ModelPullStatus, OllamaPullRefusal } from "../../shared/model-install.ts";
import { ReasoningEffort } from "../../shared/model-preferences.ts";
import {
  isRaisedContextSize,
  RAISED_CONTEXT_TOKENS,
  type RaisedContextSize,
  raisedContextName,
} from "../../shared/ollama-context.ts";
import { EngineId } from "../../shared/providers.ts";
import { t } from "../../shared/i18n.ts";
import { CompletionStop, STOPPED_BY_USER } from "./common.ts";

/** The conversion helpers live with the pi-ai transport every API engine shares; kept here for importers. */
export { fromPiAssistant };
export { toPiMessages } from "./pi-completions.ts";

/** The port Ollama serves on when its host names none. */
const DEFAULT_OLLAMA_PORT = "11434";
export const DEFAULT_OLLAMA_HOST = `http://127.0.0.1:${DEFAULT_OLLAMA_PORT}`;

/** How long `version()` waits for a server to answer before calling it not running. */
const VERSION_PROBE_TIMEOUT_MS = 2 * SECOND_MS;
/** A model whose context the server does not report is assumed to have this much. */
const DEFAULT_CONTEXT_TOKENS = 8192;
/** How long loading a model to read its context may take before the turn goes on without it. */
const MODEL_LOAD_TIMEOUT_MS = 2 * MINUTE_MS;
/** A reply may use a quarter of the context, up to this many tokens. */
const MAX_REPLY_TOKENS = 32_768;
/** The status Ollama answers for a model it does not have. */
const HTTP_NOT_FOUND = 404;
/**
 * How many times one completion is sent while the model keeps writing a tool call Ollama cannot
 * parse. The model's output is sampled, so another try often comes back well formed; a model that
 * fails three times in a row is not going to manage it on this prompt.
 */
const TOOL_CALL_ATTEMPTS = 3;
/** Ollama's words (a 500) for a model that wrote prose where its template expected a tool call. */
const TOOL_CALL_PARSE_FAILURE = /error parsing tool call/i;
/**
 * Why Ollama refused a download, by the words it refused with: Ollama sends no code, so its own
 * spelling is all there is. Asked in order, the first match wins: a digest or disk failure can
 * come wrapped in "max retries exceeded", which alone reads as the network.
 */
const PULL_REFUSAL_WORDS: ReadonlyArray<readonly [RegExp, OllamaPullRefusal]> = [
  [/newer version of ollama|\b412\b/i, OllamaPullRefusal.NeedsNewerOllama],
  [/digest mismatch/i, OllamaPullRefusal.DigestMismatch],
  [/no space left|not enough space|disk (?:is )?full/i, OllamaPullRefusal.DiskFull],
  [/access is denied|permission denied|used by another process|read-only file system/i, OllamaPullRefusal.FileAccess],
  [/x509|certificate/i, OllamaPullRefusal.Certificate],
  [
    /dial tcp|no such host|proxyconnect|connectex|wsarecv|wsasend|i\/o timeout|timeout exceeded|deadline exceeded|connection (?:reset|refused)|forcibly closed|network is unreachable|tls handshake|unexpected eof|max retries exceeded/i,
    OllamaPullRefusal.Network,
  ],
  [/\b(?:401|403|429)\b|unauthorized|forbidden|too many requests/i, OllamaPullRefusal.RegistryDenied],
  [/file does not exist|manifest unknown|not found/i, OllamaPullRefusal.UnknownModel],
  [/invalid model name|invalid reference/i, OllamaPullRefusal.InvalidName],
];
/** How long `ensureRunning` waits for a started server, and how often it asks. */
const SIDECAR_START_TIMEOUT_MS = 15 * SECOND_MS;
const SIDECAR_POLL_MS = 400;

/**
 * What this engine says: statuses, remedies, model notes and Settings' refusals in the person's
 * language (functions, since main sets its language after it starts), and the errors a chat's run
 * reads in English, since the harness and the model read them too.
 */
const MESSAGE = {
  StartRemedy: () => t("Install or start Ollama, then try again."),
  PullRemedy: () => t("Pull a recommended model from the Models tab."),
  NoServer: (host: string) => t("no Ollama at {host}", { host }),
  NoModels: (version: string) => t("Ollama {version} is running but has no models installed", { version }),
  Ready: (version: string, count: number) =>
    t("Ollama {version}, {count, plural, other {# model(s)}} installed", { version, count }),
  Superseded: (model: string) => t("superseded by {model}", { model }),
  NoModel: "no local model is installed",
  NoVision: "vision input is not supported by this model's reported capabilities",
  NoTools: "tool calling is not supported by this model's reported capabilities",
  EstimatedContext: () =>
    t("Runtime context is unknown; 8K is an estimated planning budget. Load the model to measure it."),
  NotAnswering: (host: string) =>
    `Ollama is not running at ${host} (it no longer answers). Start Ollama and try again.`,
  PullRefused: (reason: string) => t("Ollama could not download this model: {reason}", { reason }),
  PullCutShort: () => t("The download stopped before it finished. Download again to continue."),
  NotRunningForDownload: (host: string) =>
    t("Ollama is not running at {host}. Install or start Ollama, then download again.", { host }),
  ModelMissing: (model: string) =>
    `the model ${model} is not installed in Ollama — pull it from the Models tab or pick another`,
  UnknownContextSize: (tokens: number) => `Raise context makes no ${tokens}-token copy`,
  ContextAtMaximum: (model: string, tokens: number) =>
    t(
      "{model} already runs with all the context it holds ({tokens, number} tokens). Pick a model with a larger context.",
      {
        model,
        tokens,
      },
    ),
  NotInstalled: (model: string) =>
    model ? t("{model} is not installed in Ollama.", { model }) : t("This model is not installed in Ollama."),
  MalformedToolCall: (model: string) =>
    `${model || "the local model"} wrote plain text where a tool call belonged, ${TOOL_CALL_ATTEMPTS} times in a row, so Ollama could not read it as a tool call. Ollama itself is running fine. Send the message again, or pick a model with stronger tool calling in the Models tab.`,
} as const;

/** A reply may use a quarter of its context, never more than the cap. */
function maxReplyTokens(contextWindow: number): number {
  return Math.min(MAX_REPLY_TOKENS, Math.floor(contextWindow / 4));
}

export interface OllamaTag {
  name: string;
  size: number;
  digest: string;
  details?: { family?: string; parameter_size?: string; quantization_level?: string };
}

/** One line of Ollama's download stream: a step, or the refusal that ends it (sent with HTTP 200). */
interface PullLine extends Partial<PullProgress> {
  error?: string;
}

export interface PullProgress {
  status: string;
  digest?: string;
  total?: number;
  completed?: number;
}

/** Refused downloads, by why Ollama refused them: the words stay in the message, the reason is a code. */
const PULL_REFUSALS = new WeakMap<EngineError, OllamaPullRefusal>();

/** Why Ollama refused a download, read from what it said. */
function pullRefusal(words: string): OllamaPullRefusal {
  return PULL_REFUSAL_WORDS.find(([pattern]) => pattern.test(words))?.[1] ?? OllamaPullRefusal.Other;
}

/** A download Ollama refused part way, with its words, and why in a code (`pullRefusalOf`). */
export function refusedPull(words: string): EngineError {
  const failure = new EngineError(EngineFailureKind.Other, EngineId.Ollama, MESSAGE.PullRefused(words));
  PULL_REFUSALS.set(failure, pullRefusal(words));
  return failure;
}

/** Why Ollama refused the download that threw `error`; null for any other failure. */
export function pullRefusalOf(error: unknown): OllamaPullRefusal | null {
  return error instanceof EngineError ? (PULL_REFUSALS.get(error) ?? null) : null;
}

export class OllamaClient {
  readonly host: string;
  constructor(host = DEFAULT_OLLAMA_HOST) {
    this.host = host.replace(/\/$/, "");
  }

  async version(signal?: AbortSignal): Promise<string | null> {
    try {
      const response = await fetch(`${this.host}/api/version`, {
        signal: signal ?? AbortSignal.timeout(VERSION_PROBE_TIMEOUT_MS),
      });
      if (!response.ok) return null;
      const { version } = (await response.json()) as { version?: unknown };
      // Something else answering on Ollama's port is not an Ollama.
      return typeof version === "string" ? version : null;
    } catch {
      return null;
    }
  }

  async tags(): Promise<OllamaTag[]> {
    const response = await fetch(`${this.host}/api/tags`);
    if (!response.ok) throw classifyHttpFailure(EngineId.Ollama, response.status, await response.text());
    return ((await response.json()) as { models: OllamaTag[] }).models ?? [];
  }

  /**
   * `capabilities` gates agentic use: no `"tools"`, no tool calling. `configuredContext` is the
   * context the model's Modelfile sets (`num_ctx`), which Ollama loads it with.
   */
  async show(model: string): Promise<{ capabilities: string[]; contextLength: number; configuredContext?: number }> {
    const response = await fetch(`${this.host}/api/show`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model }),
    });
    if (!response.ok) throw classifyHttpFailure(EngineId.Ollama, response.status, await response.text());
    const body = (await response.json()) as {
      capabilities?: string[];
      model_info?: Record<string, unknown>;
      parameters?: unknown;
    };
    const info = body.model_info ?? {};
    const contextKey = Object.keys(info).find((key) => key.endsWith(".context_length"));
    const configuredContext = modelfileContext(body.parameters);
    return {
      capabilities: body.capabilities ?? [],
      contextLength: positiveContext(contextKey ? info[contextKey] : undefined) ?? DEFAULT_CONTEXT_TOKENS,
      ...(configuredContext ? { configuredContext } : {}),
    };
  }

  /**
   * Load `model` into memory without generating anything (`/api/generate` with no prompt), with
   * the context Ollama is set to, as a turn's first request would.
   */
  async load(model: string, signal?: AbortSignal): Promise<void> {
    const response = await fetch(`${this.host}/api/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, stream: false }),
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) throw classifyHttpFailure(EngineId.Ollama, response.status, await response.text());
    await response.text();
  }

  /**
   * A copy of `from` named `model` that runs with `contextTokens` of context. Ollama shares the
   * weights, so only a manifest is written; a copy of that name already there is replaced.
   */
  async createWithContext(model: string, from: string, contextTokens: number): Promise<void> {
    const response = await fetch(`${this.host}/api/create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, from, parameters: { num_ctx: contextTokens }, stream: false }),
    });
    if (!response.ok) throw classifyHttpFailure(EngineId.Ollama, response.status, await response.text());
  }

  /**
   * Streaming NDJSON pull. Resumable; concurrent pulls of the same model share progress. It ends
   * only on Ollama's `success`: a refusal Ollama streams as a line (an unknown tag, a model its
   * version cannot run, a full disk) and a stream that just stops both throw, so no download ends
   * quietly without its model.
   */
  async *pull(model: string, signal?: AbortSignal): AsyncGenerator<PullProgress> {
    const response = await fetch(`${this.host}/api/pull`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, stream: true }),
      ...(signal ? { signal } : {}),
    }).catch((err: unknown) => this.#rethrowUnlessGone(err));
    if (!response.ok || !response.body) {
      const body = await response.text().catch(() => "");
      const failure = classifyHttpFailure(EngineId.Ollama, response.status, body);
      // A server error is Ollama unable to serve; any other answer refused this download.
      if (failure.kind !== EngineFailureKind.Unavailable)
        PULL_REFUSALS.set(failure, pullRefusal(`${response.status}: ${body}`));
      throw failure;
    }
    let succeeded = false;
    for await (const line of this.#pullLines(response.body)) {
      if (line.error) throw refusedPull(line.error);
      if (!line.status) continue;
      succeeded = line.status === ModelPullStatus.Success;
      yield { ...line, status: line.status };
    }
    if (!succeeded) throw new Error(MESSAGE.PullCutShort());
  }

  /** The lines of a download's stream, the last one included when it ends without a newline. */
  async *#pullLines(body: ReadableStream<Uint8Array>): AsyncGenerator<PullLine> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read().catch((err: unknown) => this.#rethrowUnlessGone(err));
      const lines = `${buffer}${done ? decoder.decode() : decoder.decode(value, { stream: true })}`.split("\n");
      // Until the stream ends, the last piece has no newline yet: it is a line still arriving.
      buffer = done ? "" : (lines.pop() ?? "");
      for (const raw of lines) {
        const line = raw.trim();
        if (line) yield JSON.parse(line) as PullLine;
      }
      if (done) return;
    }
  }

  /**
   * A download whose connection failed: with no server answering, that is Ollama missing or
   * stopped, said so instead of the fetch's own "fetch failed"; any other failure stays as it was.
   */
  async #rethrowUnlessGone(err: unknown): Promise<never> {
    if (await this.version()) throw err;
    throw new EngineError(EngineFailureKind.Unavailable, EngineId.Ollama, MESSAGE.NotRunningForDownload(this.host));
  }

  async remove(model: string): Promise<void> {
    const response = await fetch(`${this.host}/api/delete`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model }),
    });
    if (!response.ok) throw classifyHttpFailure(EngineId.Ollama, response.status, await response.text());
  }

  async loaded(): Promise<Array<{ name: string; context_length?: number; size_vram: number; expires_at: string }>> {
    const response = await fetch(`${this.host}/api/ps`);
    if (!response.ok) return [];
    return (
      (
        (await response.json()) as {
          models: Array<{ name: string; context_length?: number; size_vram: number; expires_at: string }>;
        }
      ).models ?? []
    );
  }

  /**
   * Runtime capacity is distinct from a model's theoretical maximum: what the loaded model runs
   * with, else what its Modelfile sets (`configured`), else a conservative estimate.
   */
  async runtimeContext(
    model: string,
    maximum: number,
    configured?: number,
  ): Promise<{ tokens: number; source: ModelContextSource }> {
    const loaded = await this.loaded().catch(() => []);
    const context = loaded.find((entry) => entry.name === model)?.context_length;
    const measured = positiveContext(context) ?? positiveContext(configured);
    return {
      tokens: Math.min(maximum, measured ?? DEFAULT_CONTEXT_TOKENS),
      source: measured ? ModelContextSource.Configured : ModelContextSource.Unknown,
    };
  }
}

/** Only a positive integer is usable as a context capacity. */
function positiveContext(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** `/api/show`'s `parameters` is the Modelfile's lines (`num_ctx   16384`): the context one sets. */
function modelfileContext(parameters: unknown): number | undefined {
  if (typeof parameters !== "string") return undefined;
  const line = parameters.split("\n").find((entry) => entry.trim().split(/\s+/)[0] === "num_ctx");
  return positiveContext(Number(line?.trim().split(/\s+/)[1]));
}

/**
 * Ceiling on a single completion request. The long-haul dispatcher above only lifts undici's
 * transport timeouts — the OpenAI client underneath pi-ai still applies its own 10-minute
 * default, and that is the wall the 01:26 build turn died on at exactly 600s of silence.
 * An hour clears any turn a local model has actually produced (a 43-minute build fits) while
 * staying finite, so a genuinely dead connection surfaces as an error instead of hanging the
 * loop until the watchdog gives up on the whole harness.
 */
export const OLLAMA_COMPLETION_TIMEOUT_MS = HOUR_MS;

/**
 * A connection cut mid-stream surfaces as undici's bare `TypeError: terminated` (sometimes
 * wrapped as "Connection error." by the OpenAI client, or arriving via pi-ai's
 * stopReason "error" instead of a throw). The client's request timeout is the same story in
 * another spelling: "Request timed out." after an hour of silence is a dead connection, not
 * an answer. Translate every spelling into something a person can act on; everything else
 * passes through unchanged.
 */
function translateStreamFailure(
  engineId: string,
  message: string,
  cause?: { message?: string; code?: string },
  attempt: StreamAttempt = { model: "" },
): EngineError {
  // An HTTP failure that arrives through the stream ("429: <body>") is the same failure as one
  // that arrives before it — without this, a throttled server reads as "other" and every
  // rate-limit policy above (backoff, direct-only fallback) is unreachable for this engine.
  const status = streamHttpStatus(message);
  if (status !== null) return httpFailure(engineId, status, message, attempt.model);
  const outOfMemory = outOfMemoryFailure(engineId, message, attempt.model);
  if (outOfMemory) return outOfMemory;
  if (!isCutConnection(message)) return new EngineError(EngineFailureKind.Other, engineId, message);
  const detail = cause?.message ?? cause?.code;
  return cutConnection(
    engineId,
    `the connection to Ollama was cut mid-generation${detail ? ` (${detail})` : ""} — the partial turn was lost; check that Ollama is still running and send the message again`,
  );
}

/** The pi-ai provider and model a completion runs on, and what the model reports it can do. */
interface OllamaProvider {
  models: never;
  model: never;
  thinking: boolean;
  tools: boolean;
}

/** What a failed completion had asked for. */
interface StreamAttempt {
  model: string;
}

/** Failures that are a connection cut: the engine asks whether the server is still there. */
const CUT_CONNECTIONS = new WeakSet<EngineError>();

/** A connection cut before the reply was whole: the partial turn is lost. */
function cutConnection(engineId: string, message: string): EngineError {
  const failure = new EngineError(EngineFailureKind.Other, engineId, message);
  CUT_CONNECTIONS.add(failure);
  return failure;
}

/** Failures that are the model's malformed tool call: the completion is sent again. */
const MALFORMED_TOOL_CALLS = new WeakSet<EngineError>();

/**
 * An HTTP failure; a 404 is Ollama saying it does not have the model, a tool call it could not
 * parse is the model's output, and a model that does not fit this computer's memory is the model's
 * size, not the server failing, whatever status they came back with. The tool call is asked first:
 * its error quotes what the model wrote, which may say anything, memory included.
 */
function httpFailure(engineId: string, status: number, body: string, model: string): EngineError {
  if (status === HTTP_NOT_FOUND && model)
    return new EngineError(EngineFailureKind.Unavailable, engineId, MESSAGE.ModelMissing(model));
  if (TOOL_CALL_PARSE_FAILURE.test(body)) {
    const failure = new EngineError(EngineFailureKind.Other, engineId, MESSAGE.MalformedToolCall(model));
    MALFORMED_TOOL_CALLS.add(failure);
    return failure;
  }
  return outOfMemoryFailure(engineId, body, model) ?? classifyHttpFailure(engineId, status, body);
}

// ── the engine ──────────────────────────────────────────────────────────────────────────────
export interface OllamaEngineOptions {
  host?: string;
  /** Overrides the catalog/hardware default. */
  defaultModel?: string;
  /** Injected in tests to avoid depending on what the user happens to have installed. */
  client?: OllamaClient;
  /** Injected in tests so the timeout path can be exercised without waiting an hour. */
  timeoutMs?: number;
}

export class OllamaEngine implements Engine {
  readonly id = EngineId.Ollama;
  readonly label = "Local model (Ollama)";
  readonly kind = EngineKind.Direct;
  readonly client: OllamaClient;
  readonly host: string;
  #defaultModel: string | null;
  #models: unknown = null;
  #providerModels = new Map<string, unknown>();
  readonly #timeoutMs: number;

  constructor(options: OllamaEngineOptions = {}) {
    this.host = options.host ?? DEFAULT_OLLAMA_HOST;
    this.client = options.client ?? new OllamaClient(this.host);
    this.#defaultModel = options.defaultModel ?? null;
    this.#timeoutMs = options.timeoutMs ?? OLLAMA_COMPLETION_TIMEOUT_MS;
  }

  async status(): Promise<EngineStatus> {
    const version = await this.client.version();
    if (!version) {
      return {
        code: EngineStatusCode.NotRunning,
        detail: MESSAGE.NoServer(this.host),
        remedy: MESSAGE.StartRemedy(),
      };
    }
    const tags = await this.client.tags().catch(() => []);
    if (tags.length === 0) {
      return {
        code: EngineStatusCode.NotInstalled,
        detail: MESSAGE.NoModels(version),
        remedy: MESSAGE.PullRemedy(),
      };
    }
    return { code: EngineStatusCode.Ready, detail: MESSAGE.Ready(version, tags.length) };
  }

  async models(): Promise<EngineModel[]> {
    const tags = await this.client.tags().catch(() => []);
    const out: EngineModel[] = [];
    for (const tag of tags) {
      let capabilities: string[] = [];
      let contextLength = DEFAULT_CONTEXT_TOKENS;
      let contextSource: ModelContextSource = ModelContextSource.Unknown;
      try {
        const shown = await this.client.show(tag.name);
        capabilities = shown.capabilities;
        const runtime = await this.client.runtimeContext(tag.name, shown.contextLength, shown.configuredContext);
        contextLength = runtime.tokens;
        contextSource = runtime.source;
      } catch {
        /* a model we cannot introspect is still listed, just conservatively */
      }
      const replacement = supersededBy(tag.name);
      out.push({
        id: tag.name,
        // A catalog model goes by its name ("Inkling 2 Mini"); a model added by name keeps its tag.
        label: catalogModels()[tag.name]?.name ?? tag.name,
        contextWindow: contextLength,
        contextSource,
        maxTokens: maxReplyTokens(contextLength),
        supportsTools: capabilities.includes("tools"),
        supportsVision: capabilities.includes("vision"),
        supportsThinking: capabilities.includes("thinking"),
        sizeBytes: tag.size,
        installed: true,
        ...(contextSource === ModelContextSource.Unknown ? { note: MESSAGE.EstimatedContext() } : {}),
        ...(replacement ? { stale: true, note: MESSAGE.Superseded(replacement) } : {}),
      });
    }
    return out;
  }

  async defaultModel(): Promise<string | null> {
    if (this.#defaultModel) return this.#defaultModel;
    const models = await this.models();
    // Prefer a tool-capable model: without tool calling the studio's own loop cannot build.
    const agentic = models.find((m) => m.supportsTools && !m.stale) ?? models.find((m) => m.supportsTools);
    this.#defaultModel = agentic?.id ?? models[0]?.id ?? null;
    return this.#defaultModel;
  }

  /** Delete a model Ollama lists; any other name is refused before Ollama is asked to delete. */
  async removeModel(id: string): Promise<void> {
    const tags = await this.client.tags();
    if (!tags.some((tag) => tag.name === id)) throw new Error(MESSAGE.NotInstalled(id));
    await this.client.remove(id);
    this.#providerModels.delete(id);
    // A default that named the deleted model is chosen again from what is still installed.
    if (this.#defaultModel === id) this.#defaultModel = null;
  }

  /**
   * "Raise context": a copy of a model Ollama lists that runs with `tokens` of context (32K unless
   * the refusal asked for more), and its name (`ollama-context.ts`). Any other name, or a size
   * Raise context does not make, is refused before Ollama is asked to create. Ollama holds a copy
   * to the context its model was trained for, so a model whose Modelfile already sets that much is
   * refused too: a larger copy would run with the same context.
   */
  async raiseContext(id: string, tokens: RaisedContextSize = RAISED_CONTEXT_TOKENS): Promise<string> {
    if (!isRaisedContextSize(tokens)) throw new Error(MESSAGE.UnknownContextSize(tokens));
    const tags = await this.client.tags();
    if (!tags.some((tag) => tag.name === id)) throw new Error(MESSAGE.NotInstalled(id));
    const shown = await this.client.show(id);
    const configured = shown.configuredContext ?? 0;
    if (configured >= shown.contextLength) throw new Error(MESSAGE.ContextAtMaximum(id, shown.contextLength));
    const copy = raisedContextName(id, tokens);
    await this.client.createWithContext(copy, id, tokens);
    // A copy that replaced one of the same name is read again, with its new context.
    this.#providerModels.delete(copy);
    return copy;
  }

  /**
   * The context Ollama runs `id` with. A model Ollama has not loaded and whose Modelfile sets no
   * `num_ctx` runs with whatever context Ollama is set to, which only a load tells: it is loaded
   * first, as the turn's request would load it anyway. A name Ollama does not list is refused
   * before Ollama is asked to load anything.
   */
  async measureContext(id: string | null): Promise<number | null> {
    const model = id ?? (await this.defaultModel());
    if (model === null) return null;
    const tags = await this.client.tags();
    if (!tags.some((tag) => tag.name === model)) throw new Error(MESSAGE.NotInstalled(model));
    const shown = await this.client.show(model);
    const read = () => this.client.runtimeContext(model, shown.contextLength, shown.configuredContext);
    let runtime = await read();
    if (runtime.source === ModelContextSource.Unknown) {
      await this.client.load(model, AbortSignal.timeout(MODEL_LOAD_TIMEOUT_MS));
      runtime = await read();
      // pi-ai's model was described with the guess: read it again with what Ollama runs.
      this.#providerModels.delete(model);
    }
    return runtime.source === ModelContextSource.Configured ? runtime.tokens : null;
  }

  /** Lazily build pi-ai's provider around this host. */
  async #ensureProvider(modelId: string): Promise<OllamaProvider> {
    const { createModels, createProvider } = await import("@earendil-works/pi-ai");
    const { openAICompletionsApi } = await import("@earendil-works/pi-ai/api/openai-completions.lazy");

    if (!this.#models) this.#models = createModels();
    const model = await this.#providerModel(modelId);
    this.#providerModels.set(modelId, model);
    (this.#models as { setProvider: (p: unknown) => void }).setProvider(
      createProvider({
        id: EngineId.Ollama,
        name: "Ollama",
        baseUrl: `${this.host}/v1`,
        // Keyless local provider. pi-ai requires *some* api-key auth to consider a provider
        // configured, and Ollama's OpenAI-compatible endpoint ignores the value, so we resolve a
        // constant placeholder. No secret exists, so none can leak.
        auth: {
          apiKey: {
            name: "Ollama (local, keyless)",
            resolve: async () => ({ auth: { apiKey: "ollama-local" }, source: "local (no key required)" }),
          },
        } as never,
        models: [...this.#providerModels.values()] as never,
        api: openAICompletionsApi(),
      }) as never,
    );
    const thinking = Boolean((model as { reasoning?: boolean }).reasoning);
    return { models: this.#models as never, model: model as never, thinking, tools: Boolean(model.supportsTools) };
  }

  /** pi-ai's description of one installed model, from what the server says about it. */
  async #providerModel(modelId: string): Promise<Record<string, unknown>> {
    let contextWindow = DEFAULT_CONTEXT_TOKENS;
    let thinking = false;
    let vision = false;
    let tools = false;
    try {
      const shown = await this.client.show(modelId);
      contextWindow = (await this.client.runtimeContext(modelId, shown.contextLength, shown.configuredContext)).tokens;
      thinking = shown.capabilities.includes("thinking");
      vision = shown.capabilities.includes("vision");
      tools = shown.capabilities.includes("tools");
    } catch {
      /* fall back to a safe default */
    }
    return {
      id: modelId,
      name: modelId,
      api: "openai-completions",
      provider: EngineId.Ollama,
      baseUrl: `${this.host}/v1`,
      // A thinking-capable model gets the reasoning_effort knob — Ollama's OpenAI-compatible
      // endpoint maps it to the model's think level. Without it the newest locals default
      // deep and an unattended loop meditates instead of iterating.
      reasoning: thinking,
      supportsTools: tools,
      input: vision ? ["text", "image"] : ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow,
      maxTokens: maxReplyTokens(contextWindow),
      compat: { supportsDeveloperRole: false, supportsReasoningEffort: thinking },
    };
  }

  async complete(request: CompleteRequest): Promise<CompleteResponse> {
    const modelId = request.model ?? (await this.defaultModel());
    if (!modelId) {
      throw new EngineError(EngineFailureKind.Unavailable, this.id, MESSAGE.NoModel);
    }
    const provider = await this.#ensureProvider(modelId);
    const { model, tools } = provider;
    if (request.tools?.length && !tools) {
      throw new EngineError(EngineFailureKind.Unavailable, this.id, MESSAGE.NoTools);
    }
    this.#checkVision(request, model);
    const context = piContext(request);
    const attempt: StreamAttempt = { model: modelId };
    for (let tries = 1; ; tries++) {
      try {
        return await this.#completeOnce(request, provider, context, attempt);
      } catch (err) {
        const malformed = err instanceof EngineError && MALFORMED_TOOL_CALLS.has(err);
        if (!malformed || tries >= TOOL_CALL_ATTEMPTS || request.signal?.aborted) throw err;
      }
    }
  }

  /** One completion request, its failure as an engine error the run policy can act on. */
  async #completeOnce(
    request: CompleteRequest,
    { models, model, thinking }: OllamaProvider,
    context: ReturnType<typeof piContext>,
    attempt: StreamAttempt,
  ): Promise<CompleteResponse> {
    const modelId = attempt.model;
    try {
      const stream = (models as unknown as { stream: PiStreamFn }).stream(model, context, {
        fetch: longHaulFetch(request.signal),
        // Without this, the OpenAI client's 10-minute default cuts long builds mid-turn.
        timeoutMs: Math.min(request.timeoutMs ?? this.#timeoutMs, this.#timeoutMs),
        ...(request.signal ? { signal: request.signal } : {}),
        ...(request.maxTokens ? { maxTokens: request.maxTokens } : {}),
        ...(thinking && request.effort ? { reasoningEffort: normalizeEffort(request.effort) } : {}),
      });
      await drainPiStream(stream, request, this.id);
      const assistant = (await stream.result()) as PiAssistant;
      if (assistant.stopReason === CompletionStop.Aborted) {
        throw new EngineError(EngineFailureKind.Aborted, this.id, STOPPED_BY_USER);
      }
      if (assistant.stopReason === CompletionStop.Error) {
        throw translateStreamFailure(this.id, assistant.errorMessage ?? "model stream failed", undefined, attempt);
      }
      const { message, usage } = fromPiAssistant(assistant);
      return {
        message,
        usage,
        stopReason: assistant.stopReason ?? CompletionStop.Stop,
        model: modelId,
        engine: this.id,
      };
    } catch (err) {
      throw await this.#unlessServerGone(this.#failure(err, request, attempt));
    }
  }

  /**
   * A cut connection with the server no longer answering at all is Ollama not running — nothing
   * a partial turn lost, and a failure another engine can take over.
   */
  async #unlessServerGone(failure: EngineError): Promise<EngineError> {
    if (!CUT_CONNECTIONS.has(failure)) return failure;
    if ((await this.client.version()) !== null) return failure;
    return new EngineError(EngineFailureKind.Unavailable, this.id, MESSAGE.NotAnswering(this.host));
  }

  /** Refuse unsupported images before any inference request. */
  #checkVision(request: CompleteRequest, model: { input: string[] }): void {
    if (needsVision(request) && !model.input.includes("image")) {
      throw new EngineError(EngineFailureKind.Unavailable, this.id, MESSAGE.NoVision);
    }
  }

  /** What a failed completion throws, as an engine error the run policy can act on. */
  #failure(err: unknown, request: CompleteRequest, attempt: StreamAttempt): EngineError {
    if (err instanceof EngineError) return err;
    // An abort wins over whatever error it caused — a stop must never read as a failure.
    if (request.signal?.aborted) return new EngineError(EngineFailureKind.Aborted, this.id, STOPPED_BY_USER);
    const error = err as Error & { status?: number; cause?: { message?: string; code?: string } };
    if (error.status) return httpFailure(this.id, error.status, error.message, attempt.model);
    return translateStreamFailure(this.id, error.message, error.cause, attempt);
  }
}

/** Ollama's endpoint understands low/medium/high; clamp the wider scale into that range. */
function normalizeEffort(
  effort: string,
): typeof ReasoningEffort.Low | typeof ReasoningEffort.Medium | typeof ReasoningEffort.High {
  if (effort === ReasoningEffort.Minimal || effort === ReasoningEffort.Low) return ReasoningEffort.Low;
  if (effort === ReasoningEffort.Medium) return ReasoningEffort.Medium;
  return ReasoningEffort.High;
}

// ── sidecar ─────────────────────────────────────────────────────────────────────────────────
export interface SidecarStatus {
  running: boolean;
  version: string | null;
  managed: boolean;
  host: string;
  detail: string;
}

/**
 * Detect-first sidecar management. We never fight the user's own Ollama: if one
 * answers on the port we use it, sharing its model store. Only when nothing answers do we start
 * a copy ourselves, and only that copy do we stop on quit.
 */
export class OllamaSidecar {
  readonly client: OllamaClient;
  readonly host: string;
  #managed = false;
  #child: import("node:child_process").ChildProcess | null = null;
  readonly #spawnBinary: string | null;

  constructor(options: { host?: string; binary?: string | null } = {}) {
    this.host = options.host ?? DEFAULT_OLLAMA_HOST;
    this.client = new OllamaClient(this.host);
    this.#spawnBinary = options.binary ?? null;
  }

  async status(): Promise<SidecarStatus> {
    const version = await this.client.version();
    return {
      running: version !== null,
      version,
      managed: this.#managed,
      host: this.host,
      detail: this.#detail(version),
    };
  }

  /** Whose server is answering: the studio's own copy, the user's, or none. */
  #detail(version: string | null): string {
    if (!version) return "not running";
    if (this.#managed) return `started by the studio (${version})`;
    return `using the Ollama already running on this Mac (${version})`;
  }

  /** Returns true if a server is reachable afterwards. */
  async ensureRunning(timeoutMs = SIDECAR_START_TIMEOUT_MS): Promise<boolean> {
    if (await this.client.version()) return true;
    if (!this.#spawnBinary) return false;
    const url = new URL(this.host);
    // Its own process group on macOS and Linux, so `stop` reaches the model runners it starts;
    // Windows ends the tree by parent id instead, and `detached` there would open a console.
    const { spawnCommand } = await import("../command-launch.ts");
    this.#child = spawnCommand(this.#spawnBinary, ["serve"], {
      // M6: the model server needs its own settings (OLLAMA_MODELS, proxies), no credential and
      // no coding CLI's variables.
      env: childEnv(process.env, {
        base: "contractor",
        vendor: "none",
        set: { OLLAMA_HOST: `${url.hostname}:${url.port || DEFAULT_OLLAMA_PORT}` },
      }),
      stdio: "ignore",
      detached: process.platform !== StudioPlatform.Windows,
    });
    this.#managed = true;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await this.client.version()) return true;
      await delay(SIDECAR_POLL_MS);
    }
    return false;
  }

  /** Only ever stops a server this process started. */
  async stop(): Promise<void> {
    if (!this.#managed || !this.#child) return;
    const child = this.#child;
    if (child.exitCode === null && child.signalCode === null) {
      const { killProcessTree } = await import("../process-tree.ts");
      await killProcessTree(child.pid, { signal: "SIGTERM" });
    }
    this.#child = null;
    this.#managed = false;
  }
}
