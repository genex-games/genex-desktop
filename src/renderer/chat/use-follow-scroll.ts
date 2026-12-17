/**
 * The transcript follows the newest entry while the reader is at the bottom, and stops the moment
 * they scroll up, open a disclosure or press a navigation key; what arrives meanwhile is counted
 * for "Jump to latest". Earlier history loads a few screens before the reader reaches its top.
 * While the chat's width changes, the line the reader is on holds still instead: text rewrapping
 * below it and pictures scaling above it would otherwise shake it up and down.
 */
import type { KeyboardEvent, PointerEvent, RefObject, WheelEvent } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type EarlierHistory, heldScrollTop, readingLine, readsAhead, resizedWidth } from "./transcript-window.ts";

/** Within this many pixels of the bottom, the reader is at the bottom. */
const AT_BOTTOM_PX = 64;
/** The width counts as settled once it has not changed for this long (ms); a following chat then returns to its newest line. */
const WIDTH_SETTLE_MS = 150;
/** The blocks a reading line can be, inside the transcript row it falls in. */
const READING_BLOCKS = "p, li, h1, h2, h3, h4, pre, blockquote, table, img, [data-chat-entry] > *";

export interface FollowScroll {
  scroller: RefObject<HTMLDivElement | null>;
  /** The reader is at the bottom: the virtual transcript anchors to it. */
  atBottom: RefObject<boolean>;
  /** The chat's width is changing and the reading line holds still: the virtual transcript leaves the scroll alone. */
  holding: RefObject<boolean>;
  /** Entries that arrived while the reader was elsewhere. */
  unseen: number;
  jumpToLatest(): void;
  handlers: {
    onWheel(event: WheelEvent<HTMLDivElement>): void;
    onPointerDown(event: PointerEvent<HTMLDivElement>): void;
    onKeyDown(event: KeyboardEvent<HTMLDivElement>): void;
    onScroll(): void;
  };
}

/**
 * The chat's history as the scroll reads it: its paging, and (`ChatHistory`) where the reader's
 * place is kept and how a chat that is behind reads its newest page in again once the reader is
 * back at its newest line (`drawsNoMore`).
 */
type FollowHistory = EarlierHistory & {
  loadEarlier: () => Promise<void>;
  following?: RefObject<boolean>;
  behind?: string;
  catchUp?: () => void;
};

/** Entries that arrived while the reader was elsewhere: what a chat that is behind did not draw is among them. */
const unseenOf = (unseen: number, history: FollowHistory): number => (history.behind ? Math.max(1, unseen) : unseen);

export function useFollowScroll({
  threadId,
  count,
  working,
  loading,
  history,
}: {
  threadId: string | undefined;
  /** How many entries the transcript holds. */
  count: number;
  working: boolean;
  loading: boolean;
  /** `following`, when given, is where the reader's place is kept, so the history can read it too. */
  history: FollowHistory;
}): FollowScroll {
  const scroller = useRef<HTMLDivElement>(null);
  const ownPlace = useRef(true);
  const atBottom = history.following ?? ownPlace;
  const holding = useRef(false);
  const inspectingHistory = useRef(false);
  const lastCount = useRef(0);
  const [unseen, setUnseen] = useState(0);
  const backAtLatest = (): void => {
    inspectingHistory.current = false;
    atBottom.current = true;
    setUnseen(0);
    history.catchUp?.();
  };

  const jumpToLatest = (): void => {
    backAtLatest();
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new chat starts at its bottom
  useEffect(() => {
    inspectingHistory.current = false;
    // Another chat opens at its newest line, never at a line held for the last one.
    holding.current = false;
    atBottom.current = true;
    lastCount.current = 0;
    setUnseen(0);
    requestAnimationFrame(() => scroller.current?.scrollTo({ top: scroller.current.scrollHeight }));
  }, [threadId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: follow on new entries and on busy changes
  useLayoutEffect(() => {
    const added = count - lastCount.current;
    lastCount.current = count;
    // A held reading line returns to the newest one when the width settles.
    if (holding.current) return;
    if (atBottom.current) {
      scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
      setUnseen(0);
    } else if (added > 0) {
      setUnseen((current) => current + added);
    }
  }, [count, working, loading]);

  const loadAhead = useReadAhead(scroller, history, atBottom, loading);
  // After a page lands the loaded top may still be within the reader's reach, or the chat may still
  // be too short to scroll: the next page follows without another scroll (`readsAhead`).
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-checked whenever the loaded history changes
  useEffect(() => loadAhead(false), [count, loading, history.hasMore, history.paging, history.pageError]);

  useFollowGrowth(scroller, holding, atBottom);

  return {
    scroller,
    atBottom,
    holding,
    unseen: unseenOf(unseen, history),
    jumpToLatest,
    handlers: {
      onWheel: (event) => {
        inspectingHistory.current = false;
        if (event.deltaY >= 0) return;
        atBottom.current = false;
        // At the loaded top a wheel turn scrolls nothing, so it asks for the next page itself.
        loadAhead(true);
      },
      onPointerDown: (event) => {
        atBottom.current = false;
        inspectingHistory.current = Boolean((event.target as Element).closest("button[aria-expanded],summary"));
        loadAhead(true);
      },
      onKeyDown: (event) => {
        if (["Enter", " "].includes(event.key) && (event.target as Element).closest("button[aria-expanded],summary")) {
          inspectingHistory.current = true;
          atBottom.current = false;
        }
        if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home"].includes(event.key)) {
          atBottom.current = false;
          loadAhead(true);
        }
        if (event.key === "End") backAtLatest();
      },
      onScroll: () => {
        const element = scroller.current;
        if (!element) return;
        // Following, the scroll is the chat keeping up with its newest line, as often as every
        // frame while something opens: there is nothing to learn from it, and reading the
        // scroller's size here would lay the page out once more each time.
        if (atBottom.current) {
          setUnseen(0);
          return;
        }
        if (
          !inspectingHistory.current &&
          element.scrollHeight - element.scrollTop - element.clientHeight < AT_BOTTOM_PX
        )
          atBottom.current = true;
        if (atBottom.current) {
          setUnseen(0);
          history.catchUp?.();
        } else setUnseen((current) => Math.max(1, current));
        // A scroll is also the chat keeping the reader's line when a page lands above it: only the
        // reader's own wheel, pointer or keys let more pages follow (`useReadAhead`).
        loadAhead(false);
      },
    },
  };
}

/**
 * Load the next page of earlier history when it is due (`readsAhead`): `moved` when the reader
 * just turned the wheel, pressed in the chat or used a key, which lets a few more pages follow one
 * another again. A scroll event is not the reader's: keeping their line when a page lands above
 * it scrolls too, and counting that let every page ask for the next.
 */
function useReadAhead(
  scroller: RefObject<HTMLDivElement | null>,
  history: FollowHistory,
  atBottom: RefObject<boolean>,
  loading: boolean,
): (moved: boolean) => void {
  const chained = useRef(0);
  return (moved) => {
    const element = scroller.current;
    if (moved) chained.current = 0;
    if (loading || !element || !readsAhead(element, history, atBottom.current, chained.current)) return;
    chained.current += 1;
    void history.loadEarlier();
  };
}

/**
 * Rich results, image decoding and streaming may grow without a new entry: a following chat keeps
 * its newest line in view, and a chat whose width changes holds the reader's line (`widthHold`).
 */
function useFollowGrowth(
  scroller: RefObject<HTMLDivElement | null>,
  holding: RefObject<boolean>,
  atBottom: RefObject<boolean>,
): void {
  useEffect(() => {
    const element = scroller.current;
    const content = element?.firstElementChild;
    if (!element || !content) return;
    const hold = widthHold(element, holding, () => {
      if (atBottom.current) element.scrollTop = element.scrollHeight;
    });
    const observer = new ResizeObserver(() => {
      // Follow before paint, including decoded media and composer resizing.
      if (hold.keep()) return;
      if (atBottom.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(content);
    observer.observe(element);
    return () => {
      observer.disconnect();
      hold.dispose();
    };
  }, []);
}

/** Where a reading line was held: the element and its top relative to the scroller's top edge. */
interface HeldLine {
  element: Element;
  top: number;
}

/**
 * Holds the reader's line still while the scroller's width changes. `keep` runs on every resize,
 * before paint: on a new width it starts (or extends) the hold, and while holding it moves the
 * scroll so the line stays where it was. Once the width settles, `settled` runs.
 */
function widthHold(
  element: HTMLElement,
  holding: RefObject<boolean>,
  settled: () => void,
): { keep(): boolean; dispose(): void } {
  let width = element.offsetWidth;
  let line: HeldLine | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const release = (): void => {
    holding.current = false;
    line = null;
    settled();
  };
  return {
    keep() {
      const next = element.offsetWidth;
      const resized = resizedWidth(width, next);
      width = next;
      if (resized) {
        holding.current = true;
        clearTimeout(timer);
        timer = setTimeout(release, WIDTH_SETTLE_MS);
      }
      if (!holding.current) {
        line = null;
        return false;
      }
      const viewTop = element.getBoundingClientRect().top;
      if (!line?.element.isConnected) {
        line = readingLineIn(element, viewTop);
        return true;
      }
      const top = line.element.getBoundingClientRect().top - viewTop;
      element.scrollTop = heldScrollTop(element.scrollTop, top, line.top);
      return true;
    },
    dispose() {
      clearTimeout(timer);
      holding.current = false;
    },
  };
}

/** The block at the top of the view: the transcript row there, then the paragraph, item or picture inside it. */
function readingLineIn(element: HTMLElement, viewTop: number): HeldLine | null {
  const placed = (candidate: Element) => {
    const box = candidate.getBoundingClientRect();
    return { item: candidate, top: box.top, bottom: box.bottom };
  };
  const row = readingLine([...element.querySelectorAll("[data-chat-entry]")].map(placed), viewTop);
  if (!row) return null;
  const block = readingLine([...row.item.querySelectorAll(READING_BLOCKS)].map(placed), viewTop);
  const line = block ?? row;
  return { element: line.item, top: line.top };
}
