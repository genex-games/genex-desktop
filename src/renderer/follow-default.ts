/**
 * Fresh chats follow a provider's new default model. When a CLI starts naming another model its
 * default (Codex 0.177.3 made GPT-6.3-Astra the default over GPT-6.2-Sol), the pick fresh chats
 * inherit moves to the new default, but only where it was the old default: a model the person
 * chose over the default stays theirs. Chats that already exist keep their own pick.
 *
 * The default each provider named is remembered per engine. Before one is remembered (the first
 * run of this rule) the old default is unknown, so a saved pick counts as it when it is from the
 * generation the new default replaces (`replacedBy`): GPT-6.2-Sol under GPT-6.3-Astra, never
 * GPT-6-Luna.
 */
import type { EngineDescriptor } from "../shared/studio-api.ts";
import { modelKey, parseModelKey } from "./model-key.ts";
import { modelBase, replacedBy, succeeds } from "./model-lineup.ts";
import { HOME_CHAT_ID } from "./stored-model.ts";
import { readText, STORAGE_KEYS, storageKeyFor, type KeyValueStorage, writeText } from "./storage.ts";

/** The id that means "whatever the CLI is set to": a pick of it follows the default already. */
const DEFAULT_MODEL = "default";

/** The picks fresh chats inherit: a game chat's, Studio's assistant's, and home's open composer's. */
const INHERITED_PICKS = [
  STORAGE_KEYS.lastModel,
  STORAGE_KEYS.studioChatModel,
  storageKeyFor.threadModel(HOME_CHAT_ID),
] as const;

type EngineModels = Pick<EngineDescriptor, "id" | "models">;
type ListedModel = EngineDescriptor["models"][number];

/** Move the inherited picks of every engine whose default changed since it was last seen. */
export function followProviderDefaults(storage: KeyValueStorage | null, engines: readonly EngineModels[]): void {
  for (const engine of engines) followEngineDefault(storage, engine);
}

function followEngineDefault(storage: KeyValueStorage | null, engine: EngineModels): void {
  // A descriptor from an older main process, or one still loading, may carry no list.
  const current = (engine.models ?? []).find((model) => model.providerDefault && model.id !== DEFAULT_MODEL);
  if (!current) return;
  const seenKey = storageKeyFor.providerDefault(engine.id);
  // An alias row (Claude Code's "opus") can name a new model under the same id.
  const named = current.resolvedModel ?? current.id;
  const seen = readText(seenKey, storage);
  if (seen === named) return;
  // Only a newer default in the old one's line takes picks along. Another account's plan can name
  // an older or another tier's default (Claude Pro's Sonnet beside Max's Opus), and an engine whose
  // versions cannot be read gives no such proof: the default is recorded, and moves nothing.
  if (seen !== null && succeeds(engine.id, { id: seen, label: seen }, current) !== true) {
    writeText(seenKey, named, storage);
    return;
  }
  for (const pickKey of INHERITED_PICKS) {
    const saved = parseModelKey(readText(pickKey, storage));
    if (saved.engine === engine.id && wasDefault(engine, saved.model, seen, current))
      writeText(pickKey, modelKey(engine.id, current.id), storage);
  }
  writeText(seenKey, named, storage);
}

/** Was the saved model the default `current` takes over from? */
function wasDefault(engine: EngineModels, saved: string, seen: string | null, current: ListedModel): boolean {
  if (!saved || saved === DEFAULT_MODEL || sameModel(engine, saved, current.id)) return false;
  if (seen !== null) return sameModel(engine, saved, seen);
  const listed = engine.models.find((model) => sameModel(engine, saved, model.id));
  return replacedBy(engine.id, engine.models, listed ?? { id: saved, label: saved }, current);
}

/** One model under two ids: a context variant, or an alias the CLI resolves to it. */
function sameModel(engine: EngineModels, a: string, b: string): boolean {
  if (modelBase(a) === modelBase(b)) return true;
  const resolved = (id: string): string | undefined => engine.models.find((model) => model.id === id)?.resolvedModel;
  return modelBase(resolved(a) ?? a) === modelBase(resolved(b) ?? b);
}
