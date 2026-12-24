/**
 * The holiday look: for a few weeks around New Year home starts behind falling snow
 * (`home-backdrop/seasonal.ts`), and the wordmark and home's composer carry a little of it. It is
 * on by itself in season, every year, by the computer's own calendar; Settings → Appearance
 * switches it off on this computer. This is when the season is and what was switched; `store.ts`
 * keeps the app up to date with it.
 */
import { browserStorage, type KeyValueStorage, readText, removeKey, STORAGE_KEYS, writeText } from "../storage.ts";

/** A month as `Date` numbers it. */
const DECEMBER = 11;
const JANUARY = 0;
/** The season runs from this day of December to this day of January, both included. */
const SEASON_FIRST_DAY = 20;
const SEASON_LAST_DAY = 14;

/** What the switch saves: only "off" is kept as a choice, so anything else reads as on. */
const HolidayLookChoice = { On: "on", Off: "off" } as const;

/**
 * The season `now` falls in by the computer's own calendar, named by its December's year (the
 * days of January belong to the December before them), or null outside one.
 */
export function holidaySeason(now: Date): number | null {
  const month = now.getMonth();
  const day = now.getDate();
  if (month === DECEMBER && day >= SEASON_FIRST_DAY) return now.getFullYear();
  if (month === JANUARY && day <= SEASON_LAST_DAY) return now.getFullYear() - 1;
  return null;
}

/** Is `now` in the holiday season? */
export function inHolidaySeason(now: Date): boolean {
  return holidaySeason(now) !== null;
}

/** Whether the look is left on, on this computer: on until it is switched off. */
export function holidayLookSaved(storage: KeyValueStorage | null = browserStorage()): boolean {
  return readText(STORAGE_KEYS.holidayLook, storage) !== HolidayLookChoice.Off;
}

/** Remember the switch. */
export function saveHolidayLook(on: boolean, storage: KeyValueStorage | null = browserStorage()): void {
  writeText(STORAGE_KEYS.holidayLook, on ? HolidayLookChoice.On : HolidayLookChoice.Off, storage);
}

/** Is the holiday look showing at `now`: in season, and not switched off? */
export function holidayLookOn(now: Date, storage: KeyValueStorage | null = browserStorage()): boolean {
  return inHolidaySeason(now) && holidayLookSaved(storage);
}

/**
 * Did the person pick home's standard background over the snow this season? Remembered as the
 * season it was picked in, so the snow is back the next year.
 */
export function standardBackgroundKept(now: Date, storage: KeyValueStorage | null = browserStorage()): boolean {
  const season = holidaySeason(now);
  return season !== null && readText(STORAGE_KEYS.holidayBackground, storage) === String(season);
}

/** Remember, for this season, whether the person keeps home's standard background over the snow. */
export function keepStandardBackground(
  kept: boolean,
  now: Date,
  storage: KeyValueStorage | null = browserStorage(),
): void {
  const season = holidaySeason(now);
  if (kept && season !== null) writeText(STORAGE_KEYS.holidayBackground, String(season), storage);
  else removeKey(STORAGE_KEYS.holidayBackground, storage);
}
