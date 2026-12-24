/**
 * Home's background over the holidays (`holiday/season.ts` says when): while the holiday look is
 * on, home starts behind Snow in place of its default background. Nothing is written for it: a
 * background a person chose is shown as they set it, and the season's own look is never kept as
 * theirs, so when the season ends, or the look is switched off, home is as it was. The default
 * background picked over the snow is a choice too, remembered for that season.
 */
import { SNOW_PRESET, shaderPreset, withPreset } from "./presets.ts";
import { type BackdropSettings, DEFAULT_BACKDROP, sameBackdrop } from "./settings.ts";

const snow = shaderPreset(SNOW_PRESET);
/** What home starts behind while the holiday look is on: Snow, in its own look. */
export const SEASON_BACKDROP: Readonly<BackdropSettings> = Object.freeze(
  snow ? withPreset(DEFAULT_BACKDROP, snow) : DEFAULT_BACKDROP,
);

/**
 * What home shows for the saved settings: the season's look while they are still the default.
 * `seasonal` is whether the season's look stands in at all: the holiday look on, and the standard
 * background not picked over it.
 */
export function shownBackdrop(saved: BackdropSettings, seasonal: boolean): BackdropSettings {
  return seasonal && sameBackdrop(saved, DEFAULT_BACKDROP) ? SEASON_BACKDROP : saved;
}

/** What a change made while the holiday look is on keeps. */
export interface SeasonSave {
  saved: BackdropSettings;
  /** Whether the person now has the standard background by choice, so the snow no longer stands in for it. */
  standard: boolean;
}

/**
 * What to keep for a change made while the holiday look is on. The season's own look is kept as the
 * default it stands in for (a Reset on it, say), so it still leaves with the season; the default
 * itself, arrived at by a change, is the person's choice over the snow; anything else is theirs as set.
 */
export function seasonSave(next: BackdropSettings): SeasonSave {
  if (sameBackdrop(next, SEASON_BACKDROP)) return { saved: DEFAULT_BACKDROP, standard: false };
  return { saved: next, standard: sameBackdrop(next, DEFAULT_BACKDROP) };
}
