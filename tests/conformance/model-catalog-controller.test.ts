import assert from "node:assert/strict";
import { test } from "node:test";
import { ModelCatalog, CatalogError, catalogProblemNews } from "../../src/substrate/engines/model-catalog.ts";
import {
  ModelCatalogSource,
  ModelCatalogState,
  ModelCatalogProblemCode,
  ModelCatalogStep,
} from "../../src/shared/model-catalog.ts";
const row = (id: string) => ({
  id,
  label: id,
  contextWindow: 0,
  maxTokens: 100,
  supportsTools: true,
  supportsVision: true,
  supportsThinking: true,
});
const result = (id: string) => ({ models: [row(id)], source: ModelCatalogSource.Provider });
test("refresh coalesces, respects freshness and can be forced", async () => {
  let now = 0;
  let calls = 0;
  const catalog = new ModelCatalog(
    () => {},
    () => now,
  );
  const read = async () => {
    calls++;
    return result("first");
  };
  await Promise.all([catalog.refresh("a", read), catalog.refresh("a", read)]);
  assert.equal(calls, 1);
  await catalog.refresh("a", read);
  assert.equal(calls, 1);
  await catalog.refresh("a", read, true);
  assert.equal(calls, 2);
  now = 60001;
  await catalog.refresh("a", read);
  assert.equal(calls, 3);
});
test("a forced refresh while a read runs reads again, and the running read's older answer never lands", async () => {
  const catalog = new ModelCatalog();
  let finishFirst = (_: ReturnType<typeof result>) => {};
  let calls = 0;
  const read = () => {
    calls++;
    if (calls > 1) return Promise.resolve(result("after-sign-in"));
    return new Promise<ReturnType<typeof result>>((resolve) => {
      finishFirst = resolve;
    });
  };
  const running = catalog.refresh("a", read);
  const forced = catalog.refresh("a", read, true);
  finishFirst(result("before-sign-in"));
  await Promise.all([running, forced]);
  assert.equal(calls, 2);
  assert.equal(catalog.models()[0]?.id, "after-sign-in");
});
test("late catalog from a previous identity cannot replace the current account", async () => {
  const catalog = new ModelCatalog();
  let finish = (_: ReturnType<typeof result>) => {};
  const old = catalog.refresh(
    "old",
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await catalog.refresh("new", async () => result("new-model"));
  finish(result("old-model"));
  await old;
  assert.equal(catalog.models()[0]?.id, "new-model");
});
test("failed refresh keeps complete rows stale and recovery replaces them", async () => {
  const catalog = new ModelCatalog();
  await catalog.refresh("a", async () => result("old"));
  await catalog.refresh(
    "a",
    async () => {
      throw new CatalogError(ModelCatalogProblemCode.Timeout, "Timeout");
    },
    true,
  );
  assert.equal(catalog.models()[0]?.id, "old");
  assert.equal(catalog.snapshot().state, ModelCatalogState.Stale);
  await catalog.refresh("a", async () => ({ models: [], source: ModelCatalogSource.Provider }), true);
  assert.deepEqual(catalog.models(), []);
  assert.equal(catalog.snapshot().state, ModelCatalogState.Ready);
});
test("a new CLI version on the same account rereads at once and keeps the last list while it does", async () => {
  const catalog = new ModelCatalog();
  await catalog.refresh("cli-1", async () => result("gpt-old"), false, "home");
  let calls = 0;
  await catalog.refresh(
    "cli-2",
    async () => {
      calls++;
      throw new CatalogError(ModelCatalogProblemCode.Timeout, "Timeout");
    },
    false,
    "home",
  );
  assert.equal(calls, 1);
  assert.equal(catalog.models()[0]?.id, "gpt-old");
  assert.equal(catalog.snapshot().state, ModelCatalogState.Stale);
  await catalog.refresh("cli-2", async () => result("gpt-new"), true, "home");
  assert.equal(catalog.models()[0]?.id, "gpt-new");
  assert.equal(catalog.snapshot().state, ModelCatalogState.Ready);
});
test("another account never shows the previous account's list", async () => {
  const catalog = new ModelCatalog();
  await catalog.refresh("cli-1", async () => result("first-account"), false, "home-a");
  let finish = (_: ReturnType<typeof result>) => {};
  const next = catalog.refresh(
    "cli-1b",
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    false,
    "home-b",
  );
  assert.deepEqual(catalog.models(), []);
  assert.equal(catalog.snapshot().state, ModelCatalogState.Loading);
  finish(result("second-account"));
  await next;
  assert.equal(catalog.models()[0]?.id, "second-account");
});
test("failed cold discovery remains separate from authentication", async () => {
  const catalog = new ModelCatalog();
  await catalog.refresh("a", async () => {
    throw new Error("unauthorized private details");
  });
  assert.equal(catalog.snapshot().state, ModelCatalogState.Unavailable);
  assert.equal(catalog.snapshot().problem?.code, ModelCatalogProblemCode.Provider);
  assert.equal(JSON.stringify(catalog.snapshot()).includes("private details"), false);
});

test("a failed read says where it stopped and how long it ran, and the log tells each failure once", async () => {
  // Windows first starts showed a signed-in CLI as not starting, and nothing said whether the CLI
  // had not answered at all or had answered and not listed its models.
  let now = 1_000;
  const catalog = new ModelCatalog(
    () => {},
    () => now,
  );
  const seen = new WeakSet<object>();
  await catalog.refresh("a", async () => {
    now += 10_004;
    throw new CatalogError(ModelCatalogProblemCode.Timeout, "Timeout", ModelCatalogStep.Start);
  });
  assert.deepEqual(catalog.snapshot().problem, {
    code: ModelCatalogProblemCode.Timeout,
    message: "Timeout",
    step: ModelCatalogStep.Start,
    ms: 10_004,
  });
  assert.equal(
    catalogProblemNews(seen, "codex", catalog.snapshot()),
    "[core] models of codex not read: timeout at start after 10004 ms",
  );
  assert.equal(catalogProblemNews(seen, "codex", catalog.snapshot()), null, "the same failure is told once");
  now += 61_000;
  await catalog.refresh("a", async () => {
    now += 250;
    throw new Error("unauthorized private details");
  });
  assert.equal(
    catalogProblemNews(seen, "codex", catalog.snapshot()),
    "[core] models of codex not read: provider after 250 ms",
    "a reader that cannot tell where it stopped names no step",
  );
  await catalog.refresh("a", async () => result("listed"), true);
  assert.equal(catalogProblemNews(seen, "codex", catalog.snapshot()), null, "a read list is no news");
  assert.equal(catalogProblemNews(seen, "codex", undefined), null);
});

import { EngineRegistry } from "../../src/substrate/engines/registry.ts";
import { EngineKind, EngineStatusCode } from "../../src/shared/engine-descriptor.ts";
import type { Engine } from "../../src/substrate/engines/types.ts";
test("maintenance excludes active operations and refuses new work until completion", async () => {
  const registry = new EngineRegistry();
  let release = () => {};
  let calls = 0;
  const engine: Engine = {
    id: "fixture",
    label: "Fixture",
    kind: EngineKind.Delegated,
    status: async () => ({ code: EngineStatusCode.Ready, detail: "" }),
    models: async () => [],
    refreshModels: async () => {
      calls++;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    },
  };
  registry.register(engine);
  const active = engine.refreshModels?.();
  await assert.rejects(
    registry.maintain(engine.id, async () => {}),
    /active provider work/,
  );
  release();
  await active;
  let finish = () => {};
  const update = registry.maintain(
    engine.id,
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  await assert.rejects(engine.refreshModels?.() ?? Promise.resolve(), /update/);
  assert.equal(calls, 1);
  finish();
  await update;
});
