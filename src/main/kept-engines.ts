/**
 * The engines list one launch keeps for the next (`engine-boot.ts`), as text on disk. The app that
 * reads it may be newer than the one that wrote it: every update relaunches onto a list its older
 * version kept. So a list is taken by what it holds, never by who wrote it: each field a reader of
 * a descriptor relies on is checked, and the provider's row, which each version ships its own
 * copy of, comes from this version's table. A list that fails a check is not shown.
 */
import { CliInstallKind } from "../shared/cli-install.ts";
import { CodingCliState } from "../shared/coding-cli.ts";
import {
  type EngineAccount,
  type EngineDescriptor,
  EngineKind,
  type EngineStatus,
  EngineStatusCode,
  EngineStatusReason,
  LoginSource,
} from "../shared/engine-descriptor.ts";
import { type LocalServerInfo, LocalServerKind } from "../shared/local-server.ts";
import {
  ModelCatalogProblemCode,
  type ModelCatalogProblem,
  ModelCatalogSource,
  ModelCatalogState,
  type ModelCatalogStatus,
  ModelCatalogStep,
} from "../shared/model-catalog.ts";
import { providerInfo } from "../shared/providers.ts";

/** An engine as it is kept: without plan usage, only true when it is read, and the provider's row. */
type KeptEngine = Omit<EngineDescriptor, "usage" | "provider">;

type Guard<T> = (value: unknown) => value is T;
/** A guard for each field of `T`, the optional ones too: a field added to `T` needs one to compile. */
type Guards<T> = { readonly [Field in keyof T]-?: Guard<T[Field]> };

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === "string";
const isNumber = (value: unknown): value is number => typeof value === "number";
const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";

const optional =
  <T>(guard: Guard<T>): Guard<T | undefined> =>
  (value): value is T | undefined =>
    value === undefined || guard(value);
const nullable =
  <T>(guard: Guard<T>): Guard<T | null> =>
  (value): value is T | null =>
    value === null || guard(value);
const listOf =
  <T>(guard: Guard<T>): Guard<T[]> =>
  (value): value is T[] =>
    Array.isArray(value) && value.every(guard);
const oneOf =
  <Value extends string>(vocabulary: Readonly<Record<string, Value>>): Guard<Value> =>
  (value): value is Value =>
    Object.values(vocabulary).some((known) => known === value);
const shaped =
  <T>(guards: Guards<T>): Guard<T> =>
  (value): value is T =>
    isRecord(value) && Object.entries<Guard<unknown>>(guards).every(([field, guard]) => guard(value[field]));

const isStatus = shaped<EngineStatus>({
  code: oneOf(EngineStatusCode),
  detail: isString,
  remedy: optional(isString),
  reason: optional(oneOf(EngineStatusReason)),
});

const isCatalog = shaped<ModelCatalogStatus>({
  state: oneOf(ModelCatalogState),
  revision: isNumber,
  refreshing: isBoolean,
  source: optional(oneOf(ModelCatalogSource)),
  refreshedAt: optional(isNumber),
  problem: optional(
    shaped<ModelCatalogProblem>({
      code: oneOf(ModelCatalogProblemCode),
      message: isString,
      step: optional(oneOf(ModelCatalogStep)),
      ms: optional(isNumber),
    }),
  ),
});

const isAccount = shaped<EngineAccount>({
  source: oneOf(LoginSource),
  variable: optional(isString),
  afterSignOut: oneOf({ Terminal: "terminal", SignedOut: "signed-out" }),
  cli: shaped<EngineAccount["cli"]>({
    state: oneOf(CodingCliState),
    version: optional(isString),
    path: optional(isString),
    install: optional(oneOf(CliInstallKind)),
    latest: optional(isString),
  }),
});

const isServer = shaped<LocalServerInfo>({
  url: isString,
  kind: nullable(oneOf(LocalServerKind)),
  hasKey: isBoolean,
});

const isModel = shaped<EngineDescriptor["models"][number]>({
  id: isString,
  label: isString,
  resolvedModel: optional(isString),
  providerDefault: optional(isBoolean),
  contextWindow: isNumber,
  contextEstimated: optional(isBoolean),
  reportedContextWindow: optional(isNumber),
  reportedVision: optional(isBoolean),
  reportedTools: optional(isBoolean),
  supportsFast: optional(isBoolean),
  supportsTools: isBoolean,
  supportsVision: isBoolean,
  stale: optional(isBoolean),
  aliasOf: optional(isString),
  note: optional(isString),
  free: optional(isBoolean),
  efforts: optional(listOf(isString)),
  defaultEffort: optional(isString),
});

const isKeptEngine = shaped<KeptEngine>({
  id: isString,
  label: isString,
  kind: oneOf(EngineKind),
  supportsSessions: optional(isBoolean),
  compactsNatively: optional(isBoolean),
  status: isStatus,
  catalog: optional(isCatalog),
  account: optional(nullable(isAccount)),
  server: optional(nullable(isServer)),
  models: listOf(isModel),
  defaultModel: nullable(isString),
});

/** What the kept file holds. */
export interface KeptEngines {
  engines: KeptEngine[];
}

/** `engines` as they are kept for the next launch. */
export function keptEngines(engines: readonly EngineDescriptor[]): KeptEngines {
  return { engines: engines.map(({ usage: _usage, provider: _provider, ...engine }) => engine) };
}

/** The engines a kept file holds that this version has, or null when it holds none it can show. */
export function readKeptEngines(text: string): EngineDescriptor[] | null {
  const engines = keptList(text);
  if (!engines?.every(isKeptEngine)) return null;
  const known = engines.flatMap((engine) => {
    const provider = providerInfo(engine.id);
    return provider ? [{ ...engine, provider }] : [];
  });
  return known.length > 0 ? known : null;
}

/** The list inside a kept file's text, unread; null when there is none. */
function keptList(text: string): unknown[] | null {
  try {
    const kept: unknown = JSON.parse(text);
    return isRecord(kept) && Array.isArray(kept.engines) ? kept.engines : null;
  } catch {
    return null;
  }
}
