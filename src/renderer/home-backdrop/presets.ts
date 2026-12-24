/**
 * The live backgrounds Genex ships, each a shader body. Choosing one puts the default colours back
 * and keeps everything else set (strength, speed, size, glow, the effect over it, the picture), so
 * a quiet look stays quiet. Snow is the exception: it was drawn for one look, its own pixels in its
 * own colours with no effect over them, and brings that look whenever it is chosen.
 */
import { readsPicture } from "../../shared/backdrop-shader.ts";
import { t } from "../../shared/i18n.ts";
import type { MadeShader } from "./made-shaders.ts";
import { Scheme } from "../appearance/themes.ts";
import {
  BACKDROP_KEYS,
  BackdropEffect,
  type BackdropSettings,
  BackdropSource,
  DEFAULT_BACKDROP,
  DEFAULT_BACKDROP_SHADER,
  EFFECT_LOOKS,
  sameBackdrop,
} from "./settings.ts";
import { DATAMOSH_SHADER } from "../../shared/backdrop-shaders/datamosh.ts";
import { FLARE_SHADER } from "../../shared/backdrop-shaders/flare.ts";
import { PHOSPHOR_SHADER } from "../../shared/backdrop-shaders/phosphor.ts";
import { PIXEL_SORT_SHADER } from "../../shared/backdrop-shaders/pixel-sort.ts";
import { SNOW_SHADER } from "../../shared/backdrop-shaders/snow.ts";
import { THERMAL_SHADER } from "../../shared/backdrop-shaders/thermal.ts";
import { VHS_SHADER } from "../../shared/backdrop-shaders/vhs.ts";

/** A bundled live background. */
export interface ShaderPreset {
  id: string;
  name: string;
  body: string;
  /** Whether it draws the chosen picture, so the picture picker applies to it. */
  readsPicture: boolean;
  /** The look it was drawn for, put in place whenever it is chosen; without one it keeps what is set. */
  look?: PresetLook;
}

/** The settings a bundled background may bring with it. */
export type PresetLook = Readonly<Partial<Omit<BackdropSettings, "source" | "shader" | "image">>>;

function preset(id: string, name: string, body: string, look?: PresetLook): ShaderPreset {
  return { id: `preset:${id}`, name, body, readsPicture: readsPicture(body), ...(look ? { look } : {}) };
}

/** Snow's id: the background the holiday look starts home behind (`seasonal.ts`). */
export const SNOW_PRESET = "preset:snow";

/**
 * Snow's look: its pixels as it draws them, with no effect over them (an effect would redraw every
 * pixel snowflake as its own marks). Its colours: two blues on a light page, where white would not
 * show (the shader inks them in thinly, so the snow stays quiet), near white and a dim steel blue
 * on a dark one.
 */
const SNOW_LOOK: PresetLook = Object.freeze({
  effect: BackdropEffect.None,
  strength: 1,
  speed: 1,
  scale: 1,
  glow: 0,
  shaderColors: Object.freeze({ [Scheme.Light]: "#5f86e6", [Scheme.Dark]: "#e6ecf7" }),
  shaderAccents: Object.freeze({ [Scheme.Light]: "#6a8ad6", [Scheme.Dark]: "#8698bd" }),
});

/** The bundled live backgrounds, in the gallery's order. */
export const SHADER_PRESETS: readonly ShaderPreset[] = [
  preset("thermal", t("Thermal"), THERMAL_SHADER),
  preset("datamosh", t("Datamosh"), DATAMOSH_SHADER),
  preset("phosphor", t("Phosphor"), PHOSPHOR_SHADER),
  preset("vhs", "VHS", VHS_SHADER),
  preset("flare", t("Flare"), FLARE_SHADER),
  preset("pixel-sort", t("Pixel sort"), PIXEL_SORT_SHADER),
  preset("snow", t("Snow"), SNOW_SHADER, SNOW_LOOK),
];

/** The bundled background `id` names, if it is one. */
export function shaderPreset(id: string): ShaderPreset | undefined {
  return SHADER_PRESETS.find((candidate) => candidate.id === id);
}

/** The default bundled background, drawn when a chosen one is gone. */
const FALLBACK_PRESET: ShaderPreset = shaderPreset(DEFAULT_BACKDROP_SHADER) ?? SHADER_PRESETS[0];

/** The body and name of the shader `id` names, bundled or made; the default when it is gone. */
export function shaderFor(
  id: string,
  made: readonly MadeShader[],
): { body: string; name: string; readsPicture: boolean } {
  const bundled = shaderPreset(id);
  if (bundled) return bundled;
  const own = made.find((entry) => entry.id === id);
  if (own) return { body: own.wgsl, name: own.title, readsPicture: readsPicture(own.wgsl) };
  return FALLBACK_PRESET;
}

/**
 * Settings showing a live background: an effect already over a live one stays over the new one;
 * coming from a picture, it starts with none.
 */
export function withShader(previous: BackdropSettings, shader: string): BackdropSettings {
  const effect = previous.source === BackdropSource.Shader ? previous.effect : BackdropEffect.None;
  return { ...previous, source: BackdropSource.Shader, effect, shader };
}

/** The look the live background on show brought with it, if it is a bundled one that brings one. */
function ownLook(settings: BackdropSettings): PresetLook | undefined {
  return settings.source === BackdropSource.Shader ? shaderPreset(settings.shader)?.look : undefined;
}

function restoreDefault<K extends keyof BackdropSettings>(settings: BackdropSettings, key: K): void {
  settings[key] = DEFAULT_BACKDROP[key];
}

/**
 * `settings` out of the look its background brought, every setting of that look back at the
 * default, when nothing of the look was changed since; as they are otherwise.
 */
function withoutOwnLook(settings: BackdropSettings): BackdropSettings {
  const look = ownLook(settings);
  if (!look || !sameBackdrop(settings, { ...settings, ...look })) return settings;
  const plain = { ...settings };
  for (const key of BACKDROP_KEYS) if (key in look) restoreDefault(plain, key);
  return plain;
}

/**
 * Settings showing a bundled background in the default colours, everything else as it was set;
 * one with a look of its own in that look. A look the background before it brought leaves with
 * it: the next one starts in the look home ships in, not in Snow's.
 */
export function withPreset(previous: BackdropSettings, chosen: ShaderPreset): BackdropSettings {
  const { shaderColors, shaderAccents } = DEFAULT_BACKDROP;
  return { ...withShader(withoutOwnLook(previous), chosen.id), shaderColors, shaderAccents, ...chosen.look };
}

/**
 * Back to the defaults and the effect's tuned look, keeping the source, the effect, the picture and
 * the shader; a bundled background with a look of its own goes back to that look.
 */
export function resetLook(settings: BackdropSettings): BackdropSettings {
  const { source, image, shader } = settings;
  const own = ownLook(settings);
  // The effect the look goes back to decides whose tuning comes with it, not the one being left.
  const effect = own?.effect ?? settings.effect;
  return { ...DEFAULT_BACKDROP, ...EFFECT_LOOKS[effect], source, effect, image, shader, ...own };
}
