/**
 * Building with Genex (owner, 2026-10-28): the app's third way to build, beside the person's own
 * Claude and ChatGPT plans. The same Claude Code runs, its calls go through the app's relay to
 * genex.games, and genex.games bills them to the person's Genex credits. genex.games owns the
 * plan, the price and the models; the app keeps the routes it calls, the access words it reads,
 * and the models to show before genex.games has answered.
 */

/** What genex.games says the account may do now (`GET /api/desktop/llm/status`). Wire values. */
export const GenexAccess = {
  Ready: "ready",
  SignIn: "sign_in",
  VerifyEmail: "verify_email",
  NeedsPlan: "needs_plan",
  OutOfCredits: "out_of_credits",
  Paused: "paused",
} as const;
export type GenexAccess = (typeof GenexAccess)[keyof typeof GenexAccess];

const ACCESS_VALUES: ReadonlySet<string> = new Set(Object.values(GenexAccess));

/** True for an access word genex.games sends. */
export function isGenexAccess(value: unknown): value is GenexAccess {
  return typeof value === "string" && ACCESS_VALUES.has(value);
}

/** The genex.games routes building with Genex calls. The two Messages routes are the whole upstream. */
export const GenexBuildRoute = {
  Status: "/api/desktop/llm/status",
  Messages: "/api/desktop/llm/v1/messages",
  CountTokens: "/api/desktop/llm/v1/messages/count_tokens",
} as const;

/** The genex.games page that signs the person in and lets them pick Pro or a credit pack. */
export const GENEX_BUILD_PAGE = "/desktop/build";

/** The most of the waiting message the build page shows back; the page cuts it there too. */
export const GENEX_IDEA_MAX_CHARS = 300;

/** One model building with Genex offers. */
export interface GenexModel {
  readonly id: string;
  readonly label: string;
}

/** Gemini 4 Hydrogen, the default (owner, 2026-11-12). */
export const GENEX_DEFAULT_MODEL = "gemini-4-hydrogen-medium-or";

/** Sonnet, the Loop's workers' and reviewers' model whatever the lead runs on (owner, 2026-10-28). */
export const GENEX_HELPER_MODEL = "sonnet-5.6-medium-or";

/**
 * The models genex.games offers, in its order (owner: Gemini 4 Hydrogen by default, then Sonnet,
 * Opus and GPT-6 Sol), for the menu before its first answer. genex.games's own list wins once it
 * has answered.
 */
export const GENEX_MODELS: readonly GenexModel[] = [
  { id: GENEX_DEFAULT_MODEL, label: "Gemini 4 Hydrogen" },
  { id: GENEX_HELPER_MODEL, label: "Sonnet 5.6" },
  { id: "opus-5.6-medium-or", label: "Opus 5.6" },
  { id: "gpt-6-sol-medium-or", label: "GPT-6 Sol" },
];

/** A genex.games model id opens with its family and version: `sonnet-5.6-medium-or`, `gpt-6-sol-medium-or`. */
const FAMILY_VERSION = /^([a-z]+)-(\d+)(?:\.(\d+))?-/;

/** A model's family and version, read from its genex.games id. */
interface GenexVersion {
  family: string;
  major: number;
  minor: number;
}

function versionOf(id: string): GenexVersion | undefined {
  const match = FAMILY_VERSION.exec(id);
  if (!match) return undefined;
  return { family: match[1] ?? "", major: Number(match[2]), minor: Number(match[3] ?? 0) };
}

const isNewer = (a: GenexVersion, b: GenexVersion): boolean =>
  a.major !== b.major ? a.major > b.major : a.minor > b.minor;

/**
 * The model among `listed` that a chat, worker or reviewer naming `id` runs on: `id` itself while
 * genex.games lists it, else the newest version of its family there. genex.games replaces a model
 * by listing the next one under a new id (Sonnet 5.5, then Sonnet 5.6), and a stand that has not
 * moved yet still lists the old one; either way the pick stays in its family. Undefined when the
 * family is not listed or the id cannot be read: the default takes over then.
 */
export function genexModelFor(id: string, listed: readonly string[]): string | undefined {
  if (listed.includes(id)) return id;
  const named = versionOf(id);
  if (!named) return undefined;
  let newest: { id: string; version: GenexVersion } | undefined;
  for (const candidate of listed) {
    const version = versionOf(candidate);
    if (version?.family !== named.family) continue;
    if (!newest || isNewer(version, newest.version)) newest = { id: candidate, version };
  }
  return newest?.id;
}

/**
 * The build page on `web`: with the app's sign-in `code` while it is not signed in, and the
 * waiting message in the fragment, which never reaches a server.
 */
export function genexBuildPage(web: string, options: { code?: string; idea?: string } = {}): string {
  const url = new URL(GENEX_BUILD_PAGE, web);
  if (options.code) url.searchParams.set("code", options.code);
  const idea = options.idea?.trim().slice(0, GENEX_IDEA_MAX_CHARS);
  if (idea) url.hash = new URLSearchParams({ idea }).toString();
  return url.toString();
}
