/**
 * "Raise context": a copy of an Ollama model that runs with a larger context. Ollama loads a model
 * at its own default (4K) unless the model's Modelfile sets `num_ctx`, and Genex talks to it
 * through the OpenAI-compatible endpoint, which cannot set it per request. A copy made with
 * `/api/create` shares the original's weights, so it costs no disk beyond a manifest. A copy's
 * Modelfile fixes its context, so Ollama's own context setting no longer reaches it: a copy that is
 * still too small is offered a larger copy instead.
 */

/** The contexts a copy can run with (its `num_ctx`), smallest first. */
export const RAISED_CONTEXT_SIZES = [32_768, 65_536, 131_072] as const;

/** One of the contexts a copy can run with. */
export type RaisedContextSize = (typeof RAISED_CONTEXT_SIZES)[number];

/**
 * The context a copy runs with when the refusal named none: the smallest size the turn loop advises
 * for Genex's instructions and tools at the default threshold (about 16K tokens of them alone, so
 * a 16K copy was refused again on every turn).
 */
export const RAISED_CONTEXT_TOKENS: RaisedContextSize = 32_768;

/** The contexts copies an earlier release made run with: 16K, too small for the turn's instructions and tools. */
const EARLIER_RAISED_SIZES = [16_384] as const;

/** Every context a copy Raise context made may run with. */
const COPY_SIZES: readonly number[] = [...RAISED_CONTEXT_SIZES, ...EARLIER_RAISED_SIZES];

/** What a copy's tag ends with: `-32k`, `-64k`, `-128k`. */
const suffixOf = (tokens: number): string => `-${tokens / 1024}k`;

/** Is `value` a context Raise context makes copies with? */
export function isRaisedContextSize(value: unknown): value is RaisedContextSize {
  return RAISED_CONTEXT_SIZES.some((size) => size === value);
}

/**
 * The context a copy Raise context made runs with, read from its name (`qwen3:8b-32k` → 32768,
 * an earlier release's `qwen3:8b-16k` → 16384); null for a model that is no such copy.
 */
export function raisedContextOf(model: string): number | null {
  return COPY_SIZES.find((size) => model.endsWith(suffixOf(size))) ?? null;
}

/** The model a copy was made from (`qwen3:8b-32k` → `qwen3:8b`), or the model itself. */
function originalOf(model: string): string {
  const size = raisedContextOf(model);
  return size === null ? model : model.slice(0, -suffixOf(size).length);
}

/**
 * The copy's name: the original's tag with the size after it (`qwen3:8b` → `qwen3:8b-32k`). A name
 * with no tag is Ollama's `latest`, so its copy is `name:latest-32k`. A copy is named after its
 * original (`qwen3:8b-32k` raised to 64K → `qwen3:8b-64k`).
 */
export function raisedContextName(model: string, tokens: RaisedContextSize = RAISED_CONTEXT_TOKENS): string {
  const original = originalOf(model);
  const tagged = (original.split("/").at(-1) ?? "").includes(":");
  return `${tagged ? original : `${original}:latest`}${suffixOf(tokens)}`;
}

/**
 * The copy that holds a turn needing `needed` tokens of context: the smallest size at least that
 * large, or null when even the largest is too small.
 */
export function raiseSizeFor(needed: number): RaisedContextSize | null {
  return RAISED_CONTEXT_SIZES.find((size) => size >= needed) ?? null;
}

/** Is this a copy any Raise context made, this release's or an earlier one's? */
export function madeByRaiseContext(model: string): boolean {
  return raisedContextOf(model) !== null;
}
