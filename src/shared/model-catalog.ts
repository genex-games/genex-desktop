/** Discovery state is independent of provider authentication. */
export const ModelCatalogState = {
  Loading: "loading",
  Ready: "ready",
  Stale: "stale",
  Unavailable: "unavailable",
} as const;
export type ModelCatalogState = (typeof ModelCatalogState)[keyof typeof ModelCatalogState];
/** Where the last complete model list came from. */
export const ModelCatalogSource = { Provider: "provider", Cache: "cache" } as const;
export type ModelCatalogSource = (typeof ModelCatalogSource)[keyof typeof ModelCatalogSource];
/** Bounded discovery failures; none implies a failed sign-in. */
export const ModelCatalogProblemCode = {
  Timeout: "timeout",
  Unsupported: "unsupported",
  Malformed: "malformed",
  Provider: "provider",
} as const;
export type ModelCatalogProblemCode = (typeof ModelCatalogProblemCode)[keyof typeof ModelCatalogProblemCode];
/** Where a failed read stopped: before the CLI answered at all (`start`), or waiting for its list (`list`). */
export const ModelCatalogStep = { Start: "start", List: "list" } as const;
export type ModelCatalogStep = (typeof ModelCatalogStep)[keyof typeof ModelCatalogStep];
/** Why the last read failed, where it stopped when the reader can tell, and how long it ran. */
export interface ModelCatalogProblem {
  code: ModelCatalogProblemCode;
  message: string;
  step?: ModelCatalogStep;
  ms?: number;
}
/** Serializable catalog progress for Settings and the model picker. */
export interface ModelCatalogStatus {
  state: ModelCatalogState;
  revision: number;
  refreshing: boolean;
  source?: ModelCatalogSource;
  refreshedAt?: number;
  problem?: ModelCatalogProblem;
}
