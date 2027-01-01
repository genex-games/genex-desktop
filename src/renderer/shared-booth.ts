/**
 * The booth model thumbnails are drawn in, lent out (`asset-model-viewer.js`): opening one costs a
 * WebGL context, the room's light and the models' shaders, which froze the window for every card
 * when each card opened its own. One booth serves the pictures that follow each other, and closes
 * once none was asked for in a while, so a canvas left alone holds no graphics memory.
 */
import { SECOND_MS } from "../shared/duration.ts";

/** How long the booth stays open after its last picture. */
export const BOOTH_IDLE_MS = 30 * SECOND_MS;

/** What is lent: whether its graphics context was lost, and closing it. */
export interface Booth {
  readonly lost: boolean;
  close(): void;
}

/** Draw in the shared booth; the promise is the drawing's own, kept or broken. */
export type LendBooth<T extends Booth> = <R>(draw: (booth: T) => Promise<R>) => Promise<R>;

/**
 * A booth made by `open` when first asked for, shared by every drawing until none has run for
 * {@link BOOTH_IDLE_MS}. One whose context was lost is let go, and the next drawing opens another.
 */
export function sharedBooth<T extends Booth>(open: () => T): LendBooth<T> {
  let booth: T | null = null;
  let drawing = 0;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const close = (): void => {
    booth?.close();
    booth = null;
  };
  return async (draw) => {
    clearTimeout(idle);
    // A lost context has nothing left to free, and a drawing that was in it is still ending.
    if (!booth || booth.lost) booth = open();
    drawing++;
    try {
      return await draw(booth);
    } finally {
      drawing--;
      if (drawing === 0) idle = setTimeout(close, BOOTH_IDLE_MS);
    }
  };
}
