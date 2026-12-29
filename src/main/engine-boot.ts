/**
 * The engines a window opens with. Checking every engine (its CLI's PATH, version and sign-in)
 * takes seconds, and the window's bootstrap used to wait for all of it before the prompt box
 * appeared. A launch now shows the list the last launch checked, starts the checks at once, and
 * tells the window when the checked list replaces the remembered one. The first launch after an
 * app update does too, on the list the older version kept (`kept-engines.ts`). A first launch, or
 * one whose kept list this version cannot show, waits for the checks as before.
 */
import { readFile } from "node:fs/promises";
import type { EngineDescriptor } from "../shared/engine-descriptor.ts";
import { errorMessage } from "../shared/errors.ts";
import { atomicWriteJson } from "../substrate/fsx.ts";
import { keptEngines, readKeptEngines } from "./kept-engines.ts";

/** What the engine boot needs from the app. */
export interface EngineBootDeps {
  /** Check every engine (`EngineRegistry.describe`). */
  describe(): Promise<EngineDescriptor[]>;
  /** Where the last checked list is kept between launches. */
  file: string;
  /** Tell the window the engines changed (`UiEvent.EnginesChanged`). */
  changed(): void;
  log?(message: string): void;
}

/** The launch's engine checks and the list a window's bootstrap gets meanwhile. */
export interface EngineBoot {
  /** Start the checks; once per launch, as early as the core exists. */
  start(): void;
  /**
   * The list for a window's bootstrap: while the launch's checks run, the remembered one, or the
   * checks' own when nothing is remembered; once they are done, a fresh check, as a bootstrap always was.
   */
  bootstrap(): Promise<EngineDescriptor[]>;
  /** Keep a list for the next launch. */
  remember(list: EngineDescriptor[]): void;
  /** Settles when the launch's checks have ended, their list kept and announced. */
  checked(): Promise<void>;
  /** Settles when every list handed to `remember` so far is on disk. */
  saved(): Promise<void>;
}

/** The engine boot over `deps`; see the module comment. */
export function engineBoot(deps: EngineBootDeps): EngineBoot {
  let checks: Promise<EngineDescriptor[]> | null = null;
  let checkedList: EngineDescriptor[] | null = null;
  let announced: Promise<void> = Promise.resolve();
  let servedRemembered = false;
  let writes: Promise<void> = Promise.resolve();

  const remember = (list: EngineDescriptor[]): void => {
    const kept = keptEngines(list);
    writes = writes
      .then(() => atomicWriteJson(deps.file, kept))
      .catch((error: unknown) => deps.log?.(`[engines] keeping the checked engines failed: ${errorMessage(error)}`));
  };

  const start = (): void => {
    if (checks) return;
    checks = deps.describe();
    announced = checks.then(
      (list) => {
        checkedList = list;
        remember(list);
        if (servedRemembered) deps.changed();
      },
      (error: unknown) => {
        // A failed check leaves nothing checked: the next bootstrap asks again.
        checks = null;
        deps.log?.(`[engines] the launch's engine checks failed: ${errorMessage(error)}`);
      },
    );
  };

  const remembered = async (): Promise<EngineDescriptor[] | null> => {
    const text = await readFile(deps.file, "utf8").catch(() => null);
    if (text === null) return null;
    const kept = readKeptEngines(text);
    if (!kept) deps.log?.("[engines] the kept engines cannot be shown; the window waits for this launch's checks");
    return kept;
  };

  const bootstrap = async (): Promise<EngineDescriptor[]> => {
    const running = checks;
    if (checkedList || !running) return deps.describe();
    const kept = await remembered();
    if (checkedList) return checkedList;
    if (!kept) return running.catch(() => deps.describe());
    servedRemembered = true;
    return kept;
  };

  return {
    start,
    bootstrap,
    remember,
    checked: async () => {
      await announced;
      await writes;
    },
    saved: () => writes,
  };
}
