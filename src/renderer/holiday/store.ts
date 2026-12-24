/**
 * The holiday look as the app shows it now (`season.ts` says when it is on): read once, again when
 * its switch moves, and again now and then, so an app left open sees the season start and end.
 */
import { useSyncExternalStore } from "react";
import { HOUR_MS } from "../../shared/duration.ts";
import { holidayLookOn, holidayLookSaved, inHolidaySeason, saveHolidayLook } from "./season.ts";

/** How often an open app looks at the calendar again. */
const CALENDAR_CHECK_MS = HOUR_MS;

let shown: boolean | null = null;
const listeners = new Set<() => void>();
let calendar: ReturnType<typeof setInterval> | null = null;

/** Read the look again and tell whoever follows it when it changed. */
function refresh(): void {
  const next = holidayLookOn(new Date());
  if (next === shown) return;
  shown = next;
  for (const listener of listeners) listener();
}

/** Hear when the holiday look comes or goes; returns the unsubscribe. */
export function subscribeHolidayLook(listener: () => void): () => void {
  listeners.add(listener);
  calendar ??= setInterval(refresh, CALENDAR_CHECK_MS);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0 || calendar === null) return;
    clearInterval(calendar);
    calendar = null;
  };
}

/** Is the holiday look showing now? */
export function holidayLookNow(): boolean {
  shown ??= holidayLookOn(new Date());
  return shown;
}

/** Whether the holiday look shows, kept up to date. */
export function useHolidayLook(): boolean {
  return useSyncExternalStore(subscribeHolidayLook, holidayLookNow);
}

/** Switch the holiday look on or off on this computer. */
export function setHolidayLook(on: boolean): void {
  saveHolidayLook(on);
  refresh();
}

/** The switch as Settings shows it: whether it is offered (only in season), and where it stands. */
export function useHolidaySwitch(): { offered: boolean; on: boolean } {
  // Following the look redraws the row whenever the switch moves or the season turns.
  useHolidayLook();
  return { offered: inHolidaySeason(new Date()), on: holidayLookSaved() };
}
