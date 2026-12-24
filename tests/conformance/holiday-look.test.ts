/**
 * The holiday look: for a few weeks around New Year home starts behind the Snow background in place
 * of its default one, on by itself and off by a switch; a background a person chose is never
 * replaced (the default one included, once they pick it over the snow), and the season's look is
 * never kept as theirs, so it leaves when the season does.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  holidayLookOn,
  holidayLookSaved,
  holidaySeason,
  inHolidaySeason,
  keepStandardBackground,
  saveHolidayLook,
  standardBackgroundKept,
} from "../../src/renderer/holiday/season.ts";
import { resetLook, SNOW_PRESET, shaderPreset, withPreset } from "../../src/renderer/home-backdrop/presets.ts";
import { SEASON_BACKDROP, seasonSave, shownBackdrop } from "../../src/renderer/home-backdrop/seasonal.ts";
import {
  BackdropEffect,
  BackdropSource,
  DEFAULT_BACKDROP,
  EFFECT_LOOKS,
  normalizeBackdrop,
} from "../../src/renderer/home-backdrop/settings.ts";
import type { KeyValueStorage } from "../../src/renderer/storage.ts";

const storage = (): KeyValueStorage => {
  const kept = new Map<string, string>();
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => void kept.set(key, value),
    removeItem: (key) => void kept.delete(key),
  };
};

const IN_SEASON = new Date(2026, 11, 31, 20, 0);
const OUT_OF_SEASON = new Date(2027, 5, 21, 12, 0);

describe("the holiday season", () => {
  const days: Array<[string, Date, boolean]> = [
    ["the evening before it starts", new Date(2026, 11, 19, 23, 59), false],
    ["its first minute", new Date(2026, 11, 20, 0, 0), true],
    ["Christmas Day", new Date(2026, 11, 25, 9, 30), true],
    ["New Year's Eve", IN_SEASON, true],
    ["New Year's Day", new Date(2027, 0, 1, 0, 0), true],
    ["its last minute", new Date(2027, 0, 14, 23, 59), true],
    ["the morning after it ends", new Date(2027, 0, 15, 0, 0), false],
    ["midsummer", OUT_OF_SEASON, false],
    ["late November", new Date(2027, 10, 30, 12, 0), false],
    ["a December years on", new Date(2031, 11, 24, 18, 0), true],
  ];
  for (const [name, day, expected] of days)
    it(`${expected ? "holds" : "leaves out"} ${name}`, () => {
      assert.equal(inHolidaySeason(day), expected);
    });

  it("is one season across New Year, named by its December's year", () => {
    assert.equal(holidaySeason(IN_SEASON), 2026);
    assert.equal(holidaySeason(new Date(2027, 0, 14, 23, 59)), 2026);
    assert.equal(holidaySeason(new Date(2027, 11, 20, 0, 0)), 2027);
    assert.equal(holidaySeason(OUT_OF_SEASON), null);
  });
});

describe("the holiday look's switch", () => {
  it("is on by itself in season and off out of it", () => {
    const mac = storage();
    assert.equal(holidayLookOn(IN_SEASON, mac), true);
    assert.equal(holidayLookOn(OUT_OF_SEASON, mac), false);
  });

  it("stays off once switched off on this computer, and comes back when switched on", () => {
    const mac = storage();
    saveHolidayLook(false, mac);
    assert.equal(holidayLookSaved(mac), false);
    assert.equal(holidayLookOn(IN_SEASON, mac), false);
    saveHolidayLook(true, mac);
    assert.equal(holidayLookOn(IN_SEASON, mac), true);
    assert.equal(holidayLookOn(OUT_OF_SEASON, mac), false);
  });

  it("is on where nothing can be remembered, and reads anything unexpected as on", () => {
    assert.equal(holidayLookOn(IN_SEASON, null), true);
    const mac = storage();
    for (const hostile of ["", "0", "false", "OFF", "{}"]) {
      mac.setItem("studio.holidayLook", hostile);
      assert.equal(holidayLookSaved(mac), true, JSON.stringify(hostile));
    }
  });
});

describe("home's background over the holidays", () => {
  const phosphor = normalizeBackdrop({ ...DEFAULT_BACKDROP, shader: "preset:phosphor" });

  it("starts behind Snow while the default one was never changed", () => {
    const shown = shownBackdrop(DEFAULT_BACKDROP, true);
    assert.equal(shown.source, BackdropSource.Shader);
    assert.equal(shown.shader, SNOW_PRESET);
    assert.equal(shown, SEASON_BACKDROP);
  });

  it("counts settings saved as the default (opened, then Reset) as never changed", () => {
    const saved = normalizeBackdrop(JSON.parse(JSON.stringify(DEFAULT_BACKDROP)));
    assert.equal(shownBackdrop(saved, true), SEASON_BACKDROP);
  });

  const own: Array<[string, Record<string, unknown>]> = [
    ["another bundled background", { shader: "preset:phosphor" }],
    ["a background a model made", { shader: "custom:5b1e-9f" }],
    ["a picture", { source: BackdropSource.Picture }],
    ["no background", { source: BackdropSource.Off }],
    ["the default one with another effect", { effect: BackdropEffect.Ascii }],
    ["the default one moved by a slider", { strength: 0.3 }],
    ["the default one in other colours", { shaderColors: { light: "#ff00aa", dark: "#ffffff" } }],
  ];
  for (const [name, change] of own)
    it(`leaves ${name} as the person set it`, () => {
      const saved = normalizeBackdrop({ ...DEFAULT_BACKDROP, ...change });
      assert.equal(shownBackdrop(saved, true), saved);
    });

  it("shows what is saved out of season, or with the look switched off", () => {
    assert.equal(shownBackdrop(DEFAULT_BACKDROP, false), DEFAULT_BACKDROP);
    assert.equal(shownBackdrop(phosphor, false), phosphor);
  });

  it("never keeps the season's own look as a person's: saved, it is the default, so it leaves with the season", () => {
    assert.deepEqual(seasonSave(SEASON_BACKDROP), { saved: DEFAULT_BACKDROP, standard: false });
    const reread = normalizeBackdrop(JSON.parse(JSON.stringify(SEASON_BACKDROP)));
    assert.deepEqual(seasonSave(reread), { saved: DEFAULT_BACKDROP, standard: false });
    assert.equal(shownBackdrop(seasonSave(SEASON_BACKDROP).saved, false).shader, DEFAULT_BACKDROP.shader);
  });

  it("keeps a change made to the season's look, and any other background, as the person's", () => {
    const quieter = normalizeBackdrop({ ...SEASON_BACKDROP, strength: 0.4 });
    assert.deepEqual(seasonSave(quieter), { saved: quieter, standard: false });
    assert.equal(shownBackdrop(quieter, false), quieter);
    assert.deepEqual(seasonSave(phosphor), { saved: phosphor, standard: false });
  });

  it("takes the default background, picked over the snow, as a choice: it is shown, not the snow again", () => {
    const snow = shaderPreset(SNOW_PRESET);
    const datamosh = shaderPreset(DEFAULT_BACKDROP.shader);
    assert.ok(snow && datamosh);
    const picked = normalizeBackdrop(withPreset(SEASON_BACKDROP, datamosh));
    assert.deepEqual(seasonSave(picked), { saved: picked, standard: true });
    // The store shows the saved background as it is once the standard one is kept.
    assert.equal(shownBackdrop(picked, false), picked);
    // Picking Snow again is the season's look again, and no longer a choice of the standard one.
    assert.deepEqual(seasonSave(normalizeBackdrop(withPreset(picked, snow))), {
      saved: DEFAULT_BACKDROP,
      standard: false,
    });
  });
});

describe("the standard background kept over the snow", () => {
  it("is remembered for the season it was chosen in, across New Year", () => {
    const mac = storage();
    assert.equal(standardBackgroundKept(IN_SEASON, mac), false);
    keepStandardBackground(true, IN_SEASON, mac);
    assert.equal(standardBackgroundKept(IN_SEASON, mac), true);
    assert.equal(standardBackgroundKept(new Date(2027, 0, 10, 8, 0), mac), true);
  });

  it("is forgotten by the next season, so the snow comes back each year", () => {
    const mac = storage();
    keepStandardBackground(true, IN_SEASON, mac);
    assert.equal(standardBackgroundKept(new Date(2027, 11, 24, 18, 0), mac), false);
    assert.equal(standardBackgroundKept(OUT_OF_SEASON, mac), false);
  });

  it("is dropped when the person goes back to the snow", () => {
    const mac = storage();
    keepStandardBackground(true, IN_SEASON, mac);
    keepStandardBackground(false, IN_SEASON, mac);
    assert.equal(standardBackgroundKept(IN_SEASON, mac), false);
    assert.equal(mac.getItem("studio.holidayBackground"), null);
  });

  it("is not kept out of season, where nothing can be remembered, or from anything unexpected", () => {
    const mac = storage();
    keepStandardBackground(true, OUT_OF_SEASON, mac);
    assert.equal(mac.getItem("studio.holidayBackground"), null);
    assert.equal(standardBackgroundKept(IN_SEASON, null), false);
    for (const hostile of ["", "1", "true", "2025", "2026.0", " 2026", "{}"]) {
      mac.setItem("studio.holidayBackground", hostile);
      assert.equal(standardBackgroundKept(IN_SEASON, mac), false, JSON.stringify(hostile));
    }
  });
});

describe("the Snow background", () => {
  const snow = shaderPreset(SNOW_PRESET);

  it("is bundled, a scene of its own that needs no picture", () => {
    assert.ok(snow);
    assert.equal(snow.readsPicture, false);
  });

  it("brings its own look when chosen: its pixels as drawn, no effect over them, in colours for each page", () => {
    assert.ok(snow);
    const chosen = withPreset(normalizeBackdrop({ ...DEFAULT_BACKDROP, source: BackdropSource.Picture }), snow);
    assert.equal(chosen.source, BackdropSource.Shader);
    assert.equal(chosen.shader, SNOW_PRESET);
    assert.equal(chosen.effect, BackdropEffect.None, "an effect would redraw the pixel snowflakes as its own marks");
    assert.equal(chosen.strength, 1);
    assert.notEqual(chosen.shaderColors.light, chosen.shaderColors.dark);
    assert.deepEqual(withPreset(DEFAULT_BACKDROP, snow), SEASON_BACKDROP);
  });

  it("keeps its look on the sliders' steps, so saving and reading it back changes nothing", () => {
    assert.deepEqual(normalizeBackdrop(JSON.parse(JSON.stringify(SEASON_BACKDROP))), SEASON_BACKDROP);
  });

  it("goes back to its own look on Reset, whatever was moved, and the others to the effect's", () => {
    const moved = normalizeBackdrop({ ...SEASON_BACKDROP, effect: BackdropEffect.Lines, strength: 0.2, dotStep: 3 });
    assert.deepEqual(resetLook(moved), SEASON_BACKDROP);
    assert.deepEqual(seasonSave(normalizeBackdrop(resetLook(moved))).saved, DEFAULT_BACKDROP);
    // An effect put over the snow leaves nothing of its own tuning behind either.
    for (const effect of [BackdropEffect.Dots, BackdropEffect.Ascii]) {
      const under = normalizeBackdrop({ ...SEASON_BACKDROP, ...EFFECT_LOOKS[effect], effect });
      assert.deepEqual(resetLook(under), SEASON_BACKDROP, effect);
    }
    const lines = normalizeBackdrop({ ...DEFAULT_BACKDROP, strength: 0.9, shader: "preset:thermal" });
    assert.deepEqual(resetLook(lines), { ...DEFAULT_BACKDROP, shader: "preset:thermal" });
    const picture = normalizeBackdrop({ ...SEASON_BACKDROP, source: BackdropSource.Picture, strength: 0.2 });
    assert.equal(
      resetLook(picture).strength,
      DEFAULT_BACKDROP.strength,
      "a picture takes the default look, not Snow's",
    );
  });

  it("takes its look away with it: the next background starts in the look home ships in", () => {
    const datamosh = shaderPreset(DEFAULT_BACKDROP.shader);
    const thermal = shaderPreset("preset:thermal");
    assert.ok(datamosh && thermal);
    assert.deepEqual(withPreset(SEASON_BACKDROP, datamosh), DEFAULT_BACKDROP);
    assert.deepEqual(withPreset(SEASON_BACKDROP, thermal), { ...DEFAULT_BACKDROP, shader: "preset:thermal" });
    // What the look never set stays as the person had it.
    const withPicture = normalizeBackdrop({ ...SEASON_BACKDROP, asciiColumns: DEFAULT_BACKDROP.asciiColumns + 20 });
    assert.equal(withPreset(withPicture, thermal).asciiColumns, withPicture.asciiColumns);
  });

  it("leaves a look the person changed in place when another background is chosen", () => {
    const thermal = shaderPreset("preset:thermal");
    assert.ok(thermal);
    const quieter = normalizeBackdrop({ ...SEASON_BACKDROP, strength: 0.4 });
    const chosen = withPreset(quieter, thermal);
    assert.equal(chosen.strength, 0.4);
    assert.equal(chosen.effect, BackdropEffect.None);
  });

  it("leaves the other bundled backgrounds as they were: they keep what is set", () => {
    const thermal = shaderPreset("preset:thermal");
    assert.ok(thermal);
    const chosen = withPreset(normalizeBackdrop({ ...DEFAULT_BACKDROP, strength: 0.4, dotStep: 9 }), thermal);
    assert.equal(chosen.strength, 0.4);
    assert.equal(chosen.dotStep, 9);
    assert.equal(chosen.effect, DEFAULT_BACKDROP.effect);
  });
});
