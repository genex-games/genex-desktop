import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { engineBoot } from "../../src/main/engine-boot.ts";
import { EngineRegistry } from "../../src/substrate/engines/registry.ts";
import { SECOND_MS } from "../../src/shared/duration.ts";
import type { EngineDescriptor } from "../../src/shared/engine-descriptor.ts";
import { providerInfo } from "../../src/shared/providers.ts";
import { tmpDir } from "../helpers/tmp.ts";

/** Long enough to read a small file on any machine; a passing test never waits it out. */
const FILE_READ_MAX_MS = 5 * SECOND_MS;

/** One engine as `EngineRegistry.describe` lists it, in the given state. */
function engine(id: string, code: EngineDescriptor["status"]["code"], extra: Partial<EngineDescriptor> = {}) {
  return {
    id,
    label: id,
    kind: "delegated",
    status: { code, detail: code },
    models: [],
    defaultModel: null,
    ...extra,
  } as EngineDescriptor;
}

/** A describe the test answers when it wants, counting its calls. */
function heldChecks() {
  let answer: (list: EngineDescriptor[]) => void = () => {};
  let calls = 0;
  const describe = () => {
    calls++;
    return new Promise<EngineDescriptor[]>((resolve) => {
      answer = resolve;
    });
  };
  return { describe, answer: (list: EngineDescriptor[]) => answer(list), calls: () => calls };
}

/** Whether `promise` has settled by the time pending callbacks have run. */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  void promise.then(() => {
    done = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  return done;
}

/** Whether `promise` settles while a small file could still be being read. */
async function settlesSoon(promise: Promise<unknown>): Promise<boolean> {
  const wait = new AbortController();
  const late = delay(FILE_READ_MAX_MS, false, { signal: wait.signal }).catch(() => false);
  const soon = await Promise.race([promise.then(() => true), late]);
  wait.abort();
  return soon;
}

async function remembered(file: string, list: unknown): Promise<void> {
  await writeFile(file, JSON.stringify({ engines: list }));
}

/** An engine with every field a descriptor can carry, as a signed-in Codex has most of them. */
const FULL_ENGINE = engine("codex", "ready", {
  supportsSessions: true,
  compactsNatively: true,
  status: { code: "needs_login", detail: "Sign in", remedy: "Sign in to Codex", reason: "auth_failed" },
  catalog: {
    state: "stale",
    revision: 3,
    refreshing: false,
    source: "cache",
    refreshedAt: 1_766_000_000_000,
    problem: { code: "timeout", message: "no answer", step: "list", ms: 9000 },
  },
  account: {
    source: "env",
    variable: "CODEX_HOME",
    afterSignOut: "terminal",
    cli: { state: "ready", version: "1.2.3", path: "/usr/bin/codex", install: "npm", latest: "1.3.0" },
  },
  server: { url: "http://127.0.0.1:5000/v1", kind: "lm-studio", hasKey: true },
  models: [
    {
      id: "gpt",
      label: "GPT",
      resolvedModel: "gpt-1",
      providerDefault: true,
      contextWindow: 200_000,
      contextEstimated: true,
      reportedContextWindow: 100_000,
      reportedVision: true,
      reportedTools: true,
      supportsFast: true,
      supportsTools: true,
      supportsVision: false,
      stale: true,
      aliasOf: "gpt-1",
      note: "note",
      free: true,
      efforts: ["low", "high"],
      defaultEffort: "high",
    },
  ],
  defaultModel: "gpt",
});

test("a relaunch opens on the engines the last launch saw, then announces the checked ones", async () => {
  const file = path.join(await tmpDir(), "last-engines.json");
  await remembered(file, [engine("claude-code", "ready")]);
  const checks = heldChecks();
  let announced = 0;
  const boot = engineBoot({ describe: checks.describe, file, changed: () => announced++ });
  boot.start();
  const list = await boot.bootstrap();
  assert.deepEqual(
    list.map((e) => [e.id, e.status.code]),
    [["claude-code", "ready"]],
  );
  assert.equal(announced, 0, "nothing to announce before the checks finish");
  checks.answer([engine("claude-code", "needs_login")]);
  await boot.checked();
  assert.equal(announced, 1, "the window hears the checked list replaced the remembered one");
  const saved = JSON.parse(await readFile(file, "utf8"));
  assert.equal(saved.engines[0].status.code, "needs_login", "the checked list is the next launch's");
  assert.equal(checks.calls(), 1, "the checks run once");
});

test("a first launch waits for the checks, as before", async () => {
  const file = path.join(await tmpDir(), "last-engines.json");
  const checks = heldChecks();
  let announced = 0;
  const boot = engineBoot({ describe: checks.describe, file, changed: () => announced++ });
  boot.start();
  const bootstrap = boot.bootstrap();
  assert.equal(await settled(bootstrap), false, "no list to show yet");
  checks.answer([engine("codex", "ready")]);
  assert.deepEqual(
    (await bootstrap).map((e) => e.id),
    ["codex"],
  );
  await boot.checked();
  assert.equal(announced, 0, "the window already has the checked list");
});

test("once the launch's checks are done, a bootstrap checks afresh, as it always did", async () => {
  const file = path.join(await tmpDir(), "last-engines.json");
  await remembered(file, [engine("claude-code", "ready")]);
  let code: EngineDescriptor["status"]["code"] = "not_installed";
  let announced = 0;
  const boot = engineBoot({
    describe: async () => [engine("claude-code", code)],
    file,
    changed: () => announced++,
  });
  boot.start();
  await boot.checked();
  assert.equal((await boot.bootstrap())[0]?.status.code, "not_installed", "never the remembered list");
  code = "ready";
  assert.equal((await boot.bootstrap())[0]?.status.code, "ready", "a reloaded window sees a later sign-in");
  assert.equal(announced, 0);
});

test("the first launch after an update opens on the engines the older version kept", async () => {
  const file = path.join(await tmpDir(), "last-engines.json");
  // 0.2.18 and earlier wrote their version and their own provider row beside each engine.
  const older = { ...FULL_ENGINE, provider: { id: "codex", label: "Codex CLI", login: "a login of its own" } };
  await writeFile(file, JSON.stringify({ build: "0.2.18", engines: [older] }));
  const checks = heldChecks();
  let announced = 0;
  const boot = engineBoot({ describe: checks.describe, file, changed: () => announced++ });
  boot.start();
  const bootstrap = boot.bootstrap();
  assert.equal(await settlesSoon(bootstrap), true, "the window does not wait for the checks");
  assert.deepEqual(
    await bootstrap,
    [{ ...FULL_ENGINE, provider: providerInfo("codex") }],
    "this version's provider row",
  );
  checks.answer([engine("codex", "ready")]);
  await boot.checked();
  assert.equal(announced, 1, "the window hears the checked list replaced the kept one");
});

test("an engine this version no longer has is left out of the kept list", async () => {
  const file = path.join(await tmpDir(), "last-engines.json");
  await remembered(file, [engine("retired-engine", "ready"), engine("codex", "ready")]);
  const boot = engineBoot({ describe: heldChecks().describe, file, changed: () => {} });
  boot.start();
  const bootstrap = boot.bootstrap();
  assert.equal(await settlesSoon(bootstrap), true, "the rest of the list is shown");
  assert.deepEqual(
    (await bootstrap).map((e) => e.id),
    ["codex"],
  );
});

test("a kept list this version cannot show is never shown", async () => {
  const dir = await tmpDir();
  const model = FULL_ENGINE.models[0];
  const kept = (extra: object) => JSON.stringify({ engines: [{ ...FULL_ENGINE, ...extra }] });
  const cases: Array<[string, string]> = [
    ["not JSON", "{"],
    ["nothing", "null"],
    ["no list", JSON.stringify({ engines: { id: "claude-code" } })],
    ["an empty list", JSON.stringify({ engines: [] })],
    ["no engine it knows", JSON.stringify({ engines: [engine("retired-engine", "ready")] })],
    ["not an engine", JSON.stringify({ engines: [null] })],
    ["an engine without a status", kept({ status: undefined })],
    ["an engine without models", kept({ models: undefined })],
    ["an unknown status", kept({ status: { code: "asleep", detail: "" } })],
    ["an unknown reason", kept({ status: { code: "error", detail: "", reason: "moon" } })],
    ["an unknown kind", kept({ kind: "remote" })],
    ["an unknown model list state", kept({ catalog: { ...FULL_ENGINE.catalog, state: "lost" } })],
    ["an unknown sign-in", kept({ account: { ...FULL_ENGINE.account, source: "cloud" } })],
    ["a sign-in without its CLI", kept({ account: { source: "none", afterSignOut: "signed-out" } })],
    ["a server without an address", kept({ server: { kind: null, hasKey: false } })],
    ["a model without a name", kept({ models: [{ ...model, label: undefined }] })],
    ["a model whose window is words", kept({ models: [{ ...model, contextWindow: "200k" }] })],
    ["a model whose efforts are not a list of words", kept({ models: [{ ...model, efforts: [{ id: "low" }] }] })],
  ];
  for (const [name, text] of cases) {
    const file = path.join(dir, `${name}.json`);
    await writeFile(file, text);
    const checks = heldChecks();
    let refuse = () => {};
    const refused = new Promise<void>((resolve) => {
      refuse = resolve;
    });
    const boot = engineBoot({ describe: checks.describe, file, changed: () => {}, log: () => refuse() });
    boot.start();
    const bootstrap = boot.bootstrap();
    assert.equal(await settlesSoon(refused), true, `${name}: studio.log says why the window waits`);
    assert.equal(await settled(bootstrap), false, `${name}: waits for the checks`);
    checks.answer([engine("codex", "ready")]);
    assert.deepEqual(
      (await bootstrap).map((e) => e.id),
      ["codex"],
      name,
    );
  }
});

test("plan usage is never remembered: it is only true when read", async () => {
  const file = path.join(await tmpDir(), "last-engines.json");
  const usage = { fetchedAt: 1 } as unknown as EngineDescriptor["usage"];
  const boot = engineBoot({
    describe: async () => [engine("claude-code", "ready", { usage })],
    file,
    changed: () => {},
  });
  boot.start();
  await boot.checked();
  const saved = JSON.parse(await readFile(file, "utf8"));
  assert.equal("usage" in saved.engines[0], false);
});

test("checks that fail leave the bootstrap to ask again", async () => {
  const file = path.join(await tmpDir(), "last-engines.json");
  let calls = 0;
  const boot = engineBoot({
    describe: async () => {
      calls++;
      if (calls === 1) throw new Error("checks failed");
      return [engine("ollama", "not_running")];
    },
    file,
    changed: () => {},
  });
  boot.start();
  await boot.checked();
  assert.deepEqual(
    (await boot.bootstrap()).map((e) => e.id),
    ["ollama"],
  );
});

test("every later description is remembered too: a sign-in is the next launch's state", async () => {
  const file = path.join(await tmpDir(), "last-engines.json");
  const registry = new EngineRegistry();
  let code: EngineDescriptor["status"]["code"] = "needs_login";
  registry.register({
    id: "claude-code",
    label: "Claude Code",
    kind: "delegated",
    status: async () => ({ code, detail: code }),
    models: async () => [],
  } as never);
  const boot = engineBoot({ describe: () => registry.describe(), file, changed: () => {} });
  registry.onDescribed((list) => boot.remember(list));
  boot.start();
  await boot.checked();
  code = "ready";
  await registry.describe();
  await boot.saved();
  const saved = JSON.parse(await readFile(file, "utf8"));
  assert.equal(saved.engines[0].status.code, "ready");
});
