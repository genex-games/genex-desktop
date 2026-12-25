/**
 * Raise context, the offer and the press. The offer: `context_raise_offered` counts a line once, while
 * its refusal is fresh. The press: Ollama makes the copy at the size the refusal asked for, the engines' list is read again so the
 * copy is in it before the chat picks it (a pick missing from a ready list reads as dropped), and
 * `context_raise_finished` says how it went. The copy's model key is the answer; a refusal throws.
 */
import { track } from "../analytics/client.ts";
import { ChatEvent } from "../analytics/events/chat.ts";
import { ContextRaiseOutcome } from "../analytics/chat-vocabulary.ts";
import { modelKey } from "../model-key.ts";
import { EngineId } from "../../shared/providers.ts";
import type { RaisedContextSize } from "../../shared/ollama-context.ts";
import { MINUTE_MS } from "../../shared/duration.ts";
import type { ContextRaise } from "../chat-entries.ts";

/** How old a refusal may be for its line to count as offered: an older line is history being reread. */
const OFFER_FRESH_MS = 10 * MINUTE_MS;

/** The lines this window has counted as offered, by entry id. */
const OFFERED = new Set<string>();

/** What a press needs: the IPC call, the engines' re-read, analytics and a clock. */
export interface RaiseContextDeps {
  raise(model: string, tokens: RaisedContextSize): Promise<string>;
  refreshEngines(): Promise<void>;
  track(event: typeof ChatEvent.ContextRaiseFinished, properties: RaiseFinished): void;
  now(): number;
}

/** `context_raise_finished`'s properties. */
type RaiseFinished = { outcome: ContextRaiseOutcome; duration_ms: number; tokens: RaisedContextSize };

/** The app's own: main makes the copy, the studio's engines store reads the list again. */
export function appRaiseContextDeps(refreshEngines: () => Promise<void>): RaiseContextDeps {
  return {
    raise: (model, tokens) => window.studio.raiseModelContext(model, tokens),
    refreshEngines,
    track: (event, properties) => track(event, properties),
    now: Date.now,
  };
}

/** Copy `model` to run with `tokens` of context and answer the copy's key, once the list names it. */
export async function raiseContext(model: string, tokens: RaisedContextSize, deps: RaiseContextDeps): Promise<string> {
  const startedAt = deps.now();
  const finished = (outcome: ContextRaiseOutcome): void =>
    deps.track(ChatEvent.ContextRaiseFinished, {
      outcome,
      duration_ms: Math.max(0, deps.now() - startedAt),
      tokens,
    });
  let copy: string;
  try {
    copy = await deps.raise(model, tokens);
  } catch (error) {
    finished(ContextRaiseOutcome.Failed);
    throw error;
  }
  finished(ContextRaiseOutcome.Raised);
  // A list that cannot be read now still names the copy at its next read: the switch goes ahead.
  await deps.refreshEngines().catch(() => undefined);
  return modelKey(EngineId.Ollama, copy);
}

/** What counting an offer needs: analytics, a clock and the lines already counted. */
export interface RaiseOfferDeps {
  track(event: typeof ChatEvent.ContextRaiseOffered, properties: { tokens: RaisedContextSize; again: boolean }): void;
  now(): number;
  counted: Set<string>;
}

/** The app's own: analytics, the wall clock and this window's counted lines. */
export const appRaiseOfferDeps: RaiseOfferDeps = {
  track: (event, properties) => track(event, properties),
  now: Date.now,
  counted: OFFERED,
};

/** Count line `id` offering `offer` as offered, once, unless its refusal is older than a reread of history. */
export function countRaiseOffer(id: string, offer: ContextRaise, deps: RaiseOfferDeps): void {
  if (deps.counted.has(id)) return;
  const age = deps.now() - offer.refusedAt;
  if (!Number.isFinite(age) || age > OFFER_FRESH_MS) return;
  deps.counted.add(id);
  deps.track(ChatEvent.ContextRaiseOffered, { tokens: offer.tokens, again: offer.copiedAt !== null });
}
