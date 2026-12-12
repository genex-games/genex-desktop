import { SECOND_MS } from "../../shared/duration.ts";
import {
  ModelCatalogState,
  ModelCatalogSource,
  ModelCatalogProblemCode,
  type ModelCatalogProblem,
  type ModelCatalogStatus,
  type ModelCatalogStep,
} from "../../shared/model-catalog.ts";
import type { EngineModel } from "./types.ts";
import { t } from "../../shared/i18n.ts";

const FRESH_MS = 60 * SECOND_MS;
export const CATALOG_DEADLINE_MS = 10 * SECOND_MS;
/** The account of a CLI whose catalog identity names only its install: a new version keeps the last list. */
export const SAME_ACCOUNT = "";
/** A discovery error with a safe, user-facing explanation. */
export class CatalogError extends Error {
  readonly code: ModelCatalogProblemCode;
  /** Where the read stopped, when its reader can tell. */
  readonly step: ModelCatalogStep | undefined;
  constructor(code: ModelCatalogProblemCode, message: string, step?: ModelCatalogStep) {
    super(message);
    this.code = code;
    this.step = step;
  }
}
/**
 * The studio log's line for a catalog's failed read, once per failure (`seen` remembers the ones
 * told), or null when the snapshot holds no failure it has not told.
 */
export function catalogProblemNews(
  seen: WeakSet<object>,
  engine: string,
  snapshot: ModelCatalogStatus | undefined,
): string | null {
  const problem = snapshot?.problem;
  if (!problem || seen.has(problem)) return null;
  seen.add(problem);
  const step = problem.step ? ` at ${problem.step}` : "";
  const ms = problem.ms === undefined ? "" : ` after ${problem.ms} ms`;
  return `[core] models of ${engine} not read: ${problem.code}${step}${ms}`;
}
/** One complete discovery result; partial pages must never be published. */
export interface CatalogResult {
  models: EngineModel[];
  source: ModelCatalogSource;
}
/** Coalesced, identity-scoped catalog snapshots with injectable time. */
export class ModelCatalog {
  #identity = "";
  /** Whose list this is; unset until the first refresh. */
  #account: string | undefined;
  #epoch = 0;
  #attemptedAt = -Infinity;
  #pending: Promise<void> | undefined;
  /** The newest read started; a forced refresh starts one while an older read still runs. */
  #reading = 0;
  #models: EngineModel[] = [];
  #status: ModelCatalogStatus = { state: ModelCatalogState.Loading, revision: 0, refreshing: false };
  readonly #changed: () => void;
  readonly #now: () => number;
  constructor(changed: () => void = () => {}, now = Date.now) {
    this.#changed = changed;
    this.#now = now;
  }
  snapshot(): ModelCatalogStatus {
    return { ...this.#status };
  }
  models(): EngineModel[] {
    return this.#models;
  }
  epoch(): number {
    return this.#epoch;
  }
  invalidate(): void {
    this.#epoch++;
    this.#pending = undefined;
    this.#attemptedAt = -Infinity;
    this.#status = {
      ...this.#status,
      state: this.#models.length ? ModelCatalogState.Stale : ModelCatalogState.Loading,
      refreshing: false,
    };
  }
  publish(result: CatalogResult, epoch = this.#epoch, notify = true): void {
    if (epoch !== this.#epoch) return;
    const changed = JSON.stringify(this.#models) !== JSON.stringify(result.models);
    this.#models = result.models;
    this.#status = {
      state: result.source === ModelCatalogSource.Cache ? ModelCatalogState.Stale : ModelCatalogState.Ready,
      revision: this.#status.revision + 1,
      refreshing: false,
      source: result.source,
      refreshedAt: this.#now(),
    };
    if (changed && notify) this.#changed();
  }
  /**
   * Reads the list when it is old or forced. A new `identity` rereads at once; the last list stays,
   * stale, while the `account` stays the same (a CLI update), and is cleared when it changes.
   */
  refresh(identity: string, read: () => Promise<CatalogResult>, force = false, account = identity): Promise<void> {
    if (identity !== this.#identity) this.#rescope(identity, account);
    if (this.#pending && !force) return this.#pending;
    if (!force && this.#now() - this.#attemptedAt < FRESH_MS) return Promise.resolve();
    const epoch = this.#epoch;
    // A forced read follows a change (a sign-in): a read still running may have started before it,
    // so only the newest read's answer lands.
    const reading = ++this.#reading;
    this.#attemptedAt = this.#now();
    this.#status = { ...this.#status, refreshing: true };
    this.#pending = this.#read(read, epoch, reading).finally(() => {
      if (!this.#current(epoch, reading)) return;
      this.#pending = undefined;
      this.#changed();
    });
    this.#changed();
    return this.#pending;
  }
  #rescope(identity: string, account: string): void {
    const sameAccount = account === this.#account;
    this.invalidate();
    this.#identity = identity;
    this.#account = account;
    if (sameAccount) return;
    this.#models = [];
    this.#status = { state: ModelCatalogState.Loading, revision: this.#status.revision + 1, refreshing: false };
  }
  /** Whether a read still speaks for the catalog: same account, and no newer read started since. */
  #current(epoch: number, reading: number): boolean {
    return epoch === this.#epoch && reading === this.#reading;
  }
  async #read(read: () => Promise<CatalogResult>, epoch: number, reading: number): Promise<void> {
    const started = this.#now();
    try {
      const result = await read();
      if (reading === this.#reading) this.publish(result, epoch, false);
    } catch (error) {
      if (!this.#current(epoch, reading)) return;
      this.#status = {
        ...this.#status,
        state: this.#models.length ? ModelCatalogState.Stale : ModelCatalogState.Unavailable,
        refreshing: false,
        problem: failedRead(error, Math.round(this.#now() - started)),
      };
    }
  }
}
/** A failed read as its catalog keeps it: a safe message, where it stopped and how long it ran. */
function failedRead(error: unknown, ms: number): ModelCatalogProblem {
  const problem =
    error instanceof CatalogError
      ? error
      : new CatalogError(ModelCatalogProblemCode.Provider, t("Could not refresh models. Try again."));
  return { code: problem.code, message: problem.message, ...(problem.step ? { step: problem.step } : {}), ms };
}
