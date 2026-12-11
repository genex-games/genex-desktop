/**
 * "Raise context to 32K": a copy of an Ollama model that runs with a larger context. Ollama loads a
 * model at its own default (4K) unless the model's Modelfile sets `num_ctx`, and Genex talks to it
 * through the OpenAI-compatible endpoint, which cannot set it per request. A copy made with
 * `/api/create` shares the original's weights, so it costs no disk beyond a manifest.
 */

/**
 * The context the copy runs with (its `num_ctx`): the smallest size the turn loop advises for
 * Genex's instructions and tools at the default threshold (about 16K tokens of them alone, so a 16K
 * copy was refused again on every turn).
 */
export const RAISED_CONTEXT_TOKENS = 32_768;

/** What a copy's tag ends with: `-32k`. */
const RAISED_SUFFIX = `-${RAISED_CONTEXT_TOKENS / 1024}k`;
/** What a copy an earlier release made ends with: 16K, too small for the turn's instructions and tools. */
const EARLIER_RAISED_SUFFIXES = ["-16k"] as const;

/** The model an earlier release's copy was made from (`qwen3:8b-16k` → `qwen3:8b`), or null. */
function earlierCopyOf(model: string): string | null {
  const suffix = EARLIER_RAISED_SUFFIXES.find((one) => model.endsWith(one));
  return suffix ? model.slice(0, -suffix.length) : null;
}

/**
 * The copy's name: the original's tag with `-32k` after it (`qwen3:8b` → `qwen3:8b-32k`). A name
 * with no tag is Ollama's `latest`, so its copy is `name:latest-32k`. A copy an earlier release
 * made is named after its original (`qwen3:8b-16k` → `qwen3:8b-32k`).
 */
export function raisedContextName(model: string): string {
  const original = earlierCopyOf(model) ?? model;
  const tagged = (original.split("/").at(-1) ?? "").includes(":");
  return `${tagged ? original : `${original}:latest`}${RAISED_SUFFIX}`;
}

/** Is this already a copy at the raised context? Raising it again would not help. */
export function isRaisedContextName(model: string): boolean {
  return model.endsWith(RAISED_SUFFIX);
}

/** Is this a copy any Raise context made, this release's or an earlier one's? */
export function madeByRaiseContext(model: string): boolean {
  return isRaisedContextName(model) || earlierCopyOf(model) !== null;
}
