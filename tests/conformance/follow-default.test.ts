import assert from "node:assert/strict";
import { test } from "node:test";
import { pinComposerOpening } from "../../src/renderer/chat/use-composer-model.ts";
import { followProviderDefaults } from "../../src/renderer/follow-default.ts";
import { modelKey } from "../../src/renderer/model-key.ts";
import { STORAGE_KEYS, storageKeyFor } from "../../src/renderer/storage.ts";
import { HOME_CHAT_ID, pinChatModel, storedChatModel } from "../../src/renderer/stored-model.ts";
import { ThreadKind } from "../../src/shared/event-log.ts";
import { EngineId } from "../../src/shared/providers.ts";

function memoryStorage(entries: Record<string, string> = {}) {
  const map = new Map(Object.entries(entries));
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

const row = (id: string, providerDefault = false, resolvedModel?: string) => ({
  id,
  label: id,
  contextWindow: 0,
  supportsTools: true,
  supportsVision: true,
  ...(providerDefault ? { providerDefault } : {}),
  ...(resolvedModel ? { resolvedModel } : {}),
});

/** Codex 0.169.1's list: GPT-6.2-Sol is the default. */
const CODEX_OLD = {
  id: EngineId.Codex,
  models: [row("gpt-6.2-sol", true), row("gpt-6.2-astra"), row("gpt-6.1-terra"), row("gpt-6-luna")],
};
/** Codex 0.177.3's list: GPT-6.3-Astra took over as the default. */
const CODEX_NEW = {
  id: EngineId.Codex,
  models: [row("gpt-6.3-astra", true), row("gpt-6.2-sol"), row("gpt-6.1-terra"), row("gpt-6-luna")],
};
const codex = (model: string) => modelKey(EngineId.Codex, model);

test("a fresh chat's pick moves to the new default when it was the old one", () => {
  const storage = memoryStorage({ [STORAGE_KEYS.lastModel]: codex("gpt-6.2-sol") });
  followProviderDefaults(storage, [CODEX_OLD]);
  assert.equal(storage.getItem(STORAGE_KEYS.lastModel), codex("gpt-6.2-sol"));
  followProviderDefaults(storage, [CODEX_NEW]);
  assert.equal(storage.getItem(STORAGE_KEYS.lastModel), codex("gpt-6.3-astra"));
});

test("a model chosen over the default stays chosen when the default changes", () => {
  const storage = memoryStorage({ [STORAGE_KEYS.lastModel]: codex("gpt-6-luna") });
  followProviderDefaults(storage, [CODEX_OLD]);
  followProviderDefaults(storage, [CODEX_NEW]);
  assert.equal(storage.getItem(STORAGE_KEYS.lastModel), codex("gpt-6-luna"));
});

test("a pick moves once: going back to the old model by hand afterwards stays", () => {
  const storage = memoryStorage({ [STORAGE_KEYS.lastModel]: codex("gpt-6.2-sol") });
  followProviderDefaults(storage, [CODEX_OLD]);
  followProviderDefaults(storage, [CODEX_NEW]);
  storage.setItem(STORAGE_KEYS.lastModel, codex("gpt-6.2-sol"));
  followProviderDefaults(storage, [CODEX_NEW]);
  assert.equal(storage.getItem(STORAGE_KEYS.lastModel), codex("gpt-6.2-sol"));
});

test("Studio's own pick follows the default the same way", () => {
  const storage = memoryStorage({ [STORAGE_KEYS.studioChatModel]: codex("gpt-6.2-sol") });
  followProviderDefaults(storage, [CODEX_OLD]);
  followProviderDefaults(storage, [CODEX_NEW]);
  assert.equal(storage.getItem(STORAGE_KEYS.studioChatModel), codex("gpt-6.3-astra"));
});

test("an existing chat's own pick is never moved", () => {
  const chat = storageKeyFor.threadModel("thread-1");
  const storage = memoryStorage({ [chat]: codex("gpt-6.2-sol") });
  followProviderDefaults(storage, [CODEX_OLD]);
  followProviderDefaults(storage, [CODEX_NEW]);
  assert.equal(storage.getItem(chat), codex("gpt-6.2-sol"));
});

test("before any default was seen, a pick from the replaced generation moves and an older one stays", () => {
  const replaced = memoryStorage({ [STORAGE_KEYS.lastModel]: codex("gpt-6.2-sol") });
  followProviderDefaults(replaced, [CODEX_NEW]);
  assert.equal(replaced.getItem(STORAGE_KEYS.lastModel), codex("gpt-6.3-astra"));

  for (const kept of ["gpt-6.1-terra", "gpt-6-luna", "default"]) {
    const storage = memoryStorage({ [STORAGE_KEYS.lastModel]: codex(kept) });
    followProviderDefaults(storage, [CODEX_NEW]);
    assert.equal(storage.getItem(STORAGE_KEYS.lastModel), codex(kept), kept);
  }
});

test("another provider's pick and a list naming no default change nothing", () => {
  const claude = modelKey(EngineId.ClaudeCode, "opus");
  const storage = memoryStorage({ [STORAGE_KEYS.lastModel]: claude });
  followProviderDefaults(storage, [CODEX_OLD, CODEX_NEW]);
  assert.equal(storage.getItem(STORAGE_KEYS.lastModel), claude);

  const unnamed = memoryStorage({ [STORAGE_KEYS.lastModel]: codex("gpt-6.2-sol") });
  followProviderDefaults(unnamed, [{ id: EngineId.Codex, models: [row("default"), row("gpt-6.3-astra")] }]);
  assert.equal(unnamed.getItem(STORAGE_KEYS.lastModel), codex("gpt-6.2-sol"));
  assert.equal(unnamed.getItem(storageKeyFor.providerDefault(EngineId.Codex)), null);
});

test("Claude Code's alias rows follow its default by the model they resolve to", () => {
  const before = {
    id: EngineId.ClaudeCode,
    models: [row("opus", true, "claude-opus-5"), row("claude-fable-5-1", false, "claude-fable-5-1")],
  };
  const after = {
    id: EngineId.ClaudeCode,
    models: [row("opus", true, "claude-opus-5-5"), row("claude-opus-5", false, "claude-opus-5")],
  };
  const storage = memoryStorage({ [STORAGE_KEYS.lastModel]: modelKey(EngineId.ClaudeCode, "opus") });
  followProviderDefaults(storage, [before]);
  followProviderDefaults(storage, [after]);
  // The alias already runs the new Opus: nothing to move.
  assert.equal(storage.getItem(STORAGE_KEYS.lastModel), modelKey(EngineId.ClaudeCode, "opus"));

  const pinned = memoryStorage({ [STORAGE_KEYS.lastModel]: modelKey(EngineId.ClaudeCode, "claude-opus-5") });
  followProviderDefaults(pinned, [before]);
  followProviderDefaults(pinned, [after]);
  // The old default picked by its own id moves to the alias that now runs the new one.
  assert.equal(pinned.getItem(STORAGE_KEYS.lastModel), modelKey(EngineId.ClaudeCode, "opus"));
});

test("opening an older chat keeps the new default for fresh chats", () => {
  const storage = memoryStorage({ [STORAGE_KEYS.lastModel]: codex("gpt-6.2-sol") });
  followProviderDefaults(storage, [CODEX_OLD]);
  followProviderDefaults(storage, [CODEX_NEW]);
  // A chat from before the update still remembers GPT-6.2-Sol, and opening it pins that.
  storage.setItem(storageKeyFor.threadModel("old"), codex("gpt-6.2-sol"));
  pinComposerOpening(storage, { id: "old", meta: { kind: ThreadKind.Game } });
  assert.equal(storage.getItem(storageKeyFor.threadModel("old")), codex("gpt-6.2-sol"));
  followProviderDefaults(storage, [CODEX_NEW]);
  assert.equal(storedChatModel(storage, "fresh", { kind: ThreadKind.Game }), codex("gpt-6.3-astra"));
});

test("before any default is remembered, a Claude tier picked over the default stays", () => {
  const sonnet = memoryStorage({ [STORAGE_KEYS.lastModel]: modelKey(EngineId.ClaudeCode, "sonnet") });
  followProviderDefaults(sonnet, [
    {
      id: EngineId.ClaudeCode,
      models: [row("opus", true, "claude-opus-5-5"), row("sonnet", false, "claude-sonnet-5-1")],
    },
  ]);
  assert.equal(sonnet.getItem(STORAGE_KEYS.lastModel), modelKey(EngineId.ClaudeCode, "sonnet"));

  // A small family listed beside the default does not stop the old Opus from moving up.
  const opus = memoryStorage({ [STORAGE_KEYS.lastModel]: modelKey(EngineId.ClaudeCode, "claude-opus-5-1") });
  followProviderDefaults(opus, [
    {
      id: EngineId.ClaudeCode,
      models: [
        row("opus", true, "claude-opus-5-5"),
        row("claude-opus-5-1", false, "claude-opus-5-1"),
        row("haiku", false, "claude-haiku-5-3"),
      ],
    },
  ]);
  assert.equal(opus.getItem(STORAGE_KEYS.lastModel), modelKey(EngineId.ClaudeCode, "opus"));
});

test("a send in an older chat keeps the new default for fresh chats", () => {
  const storage = memoryStorage({ [STORAGE_KEYS.lastModel]: codex("gpt-6.2-sol") });
  followProviderDefaults(storage, [CODEX_OLD]);
  followProviderDefaults(storage, [CODEX_NEW]);
  storage.setItem(storageKeyFor.threadModel("old"), codex("gpt-6.2-sol"));
  pinComposerOpening(storage, { id: "old", meta: { kind: ThreadKind.Game } });
  pinChatModel(storage, "old", codex("gpt-6.2-sol"), false);
  followProviderDefaults(storage, [CODEX_NEW]);
  assert.equal(storedChatModel(storage, "fresh", { kind: ThreadKind.Game }), codex("gpt-6.3-astra"));
});

test("switching to an account whose plan names another tier's default moves no pick", () => {
  const max = {
    id: EngineId.ClaudeCode,
    models: [row("opus", true, "claude-opus-5-5"), row("sonnet", false, "claude-sonnet-5-1")],
  };
  const pro = {
    id: EngineId.ClaudeCode,
    models: [row("opus", false, "claude-opus-5-5"), row("sonnet", true, "claude-sonnet-5-1")],
  };
  const sonnet = modelKey(EngineId.ClaudeCode, "sonnet");
  const storage = memoryStorage({ [STORAGE_KEYS.lastModel]: sonnet });
  followProviderDefaults(storage, [max]);
  followProviderDefaults(storage, [pro]);
  followProviderDefaults(storage, [max]);
  assert.equal(storage.getItem(STORAGE_KEYS.lastModel), sonnet);
  // Back on Max a deliberate Opus pick stays Opus too.
  const opus = modelKey(EngineId.ClaudeCode, "opus");
  storage.setItem(STORAGE_KEYS.lastModel, opus);
  followProviderDefaults(storage, [pro]);
  assert.equal(storage.getItem(STORAGE_KEYS.lastModel), opus);
});

test("home's open composer and Studio's follow a default that lands after they opened", () => {
  const storage = memoryStorage({ [STORAGE_KEYS.lastModel]: codex("gpt-6.2-sol") });
  followProviderDefaults(storage, [CODEX_OLD]);
  const home = { id: HOME_CHAT_ID, meta: { kind: ThreadKind.Game, project: null } };
  const studio = { id: "studio", meta: { kind: ThreadKind.Studio } };
  pinComposerOpening(storage, home);
  pinComposerOpening(storage, studio);
  followProviderDefaults(storage, [CODEX_NEW]);
  // What each composer re-reads when the new list lands.
  assert.equal(storedChatModel(storage, home.id, home.meta), codex("gpt-6.3-astra"));
  assert.equal(storedChatModel(storage, studio.id, studio.meta), codex("gpt-6.3-astra"));
});

test("an engine whose versions cannot be read records a new default and moves nothing", () => {
  const cursor = (id: string) => modelKey(EngineId.Cursor, id);
  const storage = memoryStorage({ [STORAGE_KEYS.lastModel]: cursor("sonnet-4") });
  followProviderDefaults(storage, [{ id: EngineId.Cursor, models: [row("sonnet-4", true), row("gpt-5")] }]);
  followProviderDefaults(storage, [{ id: EngineId.Cursor, models: [row("sonnet-4"), row("gpt-5", true)] }]);
  assert.equal(storage.getItem(STORAGE_KEYS.lastModel), cursor("sonnet-4"));
  assert.equal(storage.getItem(storageKeyFor.providerDefault(EngineId.Cursor)), "gpt-5");
});
