/**
 * Snow: a scene of its own, no picture behind it. Soft flakes fall in three depths, the near ones
 * larger and faster, each swaying on its way down; now and then a veil of fine snow drifts across,
 * and a low drift lies along the foot of the page. Flakes are the main colour, veils and the drift
 * the second. Sizes are in points, so a flake is the same size in a small window and a large one.
 * It was made to sit under large dots (the Snow look in `home-backdrop/presets.ts`), where a flake
 * reads as one dot or a few: larger flakes came out as balls of dots. A body for the shared prelude
 * (`shared/backdrop-shader.ts`).
 */
export const SNOW_SHADER = `// How much the veils show beside the flakes.
const SNOW_VEIL: f32 = 0.31;
// A column's and a row's pattern repeats after this many cells, far outside any window, so a cell's
// number stays small enough to hash well however long the snow has fallen.
const SNOW_WRAP: f32 = 64.0;
// An effect reads the scene as its distance from the page, and light on a dark page is further from
// it than ink on a light one: on a dark page the flakes and the veils are held back by these, on a
// light one the veils and the drift are pressed in by this, so the marks over them come out alike.
const SNOW_DARK_FLAKES: f32 = 0.7;
const SNOW_DARK_VEILS: f32 = 0.8;
const SNOW_LIGHT_LYING: f32 = 1.3;
// A canvas lower than this many points (a tile in the gallery) shows the whole scene in small, not
// a corner of it with one flake in it.
const SNOW_SMALLEST: f32 = 480.0;

// A flake across its radius (d from 0 at its heart to 1 at its edge): most of it still there half
// way out, gone at the edge.
fn snow_flake(d: f32) -> f32 {
  return clamp(min(1.0 - d * 0.44, (1.0 - d) * 1.56), 0.0, 1.0);
}

// A cell's number, wrapped.
fn snow_wrap(n: f32) -> f32 {
  return n - SNOW_WRAP * floor(n / SNOW_WRAP);
}

// One depth of falling snow at p (points): cells size wide, every column falling at its own pace
// (pace.x to pace.y points a second) and the whole depth blown sideways by wind, one flake of
// radius.x to radius.y somewhere in each cell, swaying sway to either side as it falls.
fn snow_layer(p: vec2f, t: f32, size: f32, radius: vec2f, pace: vec2f, sway: f32, wind: f32, seed: f32) -> f32 {
  let x = p.x - wind * t;
  let column = floor(x / size);
  let fall = mix(pace.x, pace.y, bd_hash21(vec2f(snow_wrap(column), seed)));
  let lap = size * SNOW_WRAP;
  let fallen = fall * t;
  let y = p.y - (fallen - lap * floor(fallen / lap));
  let row = floor(y / size);
  let cell = vec2f(snow_wrap(column), snow_wrap(row));
  let place = bd_hash22(cell + seed * 7.31);
  let r = mix(radius.x, radius.y, bd_hash21(cell + seed * 3.7 + 11.0));
  // A flake keeps inside its cell, sway and all, so a cell never has to draw a neighbour's.
  let margin = r + sway;
  let phase = place.x * BD_TAU + seed;
  let swing = sin(t * (0.3 + place.y * 0.6) + phase) * sway;
  let centre = vec2f(margin) + place * (size - 2.0 * margin) + vec2f(swing, 0.0);
  let local = vec2f(x - column * size, y - row * size);
  let shimmer = 0.8 + 0.2 * sin(t * 0.9 + phase * 3.0);
  return snow_flake(length(local - centre) / r) * shimmer;
}

// Veils of fine snow at p (points): wide, slow, drifting across and a little up.
fn snow_veils(p: vec2f, t: f32) -> f32 {
  let g = p / vec2f(20.0, 23.0);
  let wide = bd_noise(vec2f(g.x * 0.16 + t * 0.07, g.y * 0.22 - t * 0.03));
  let fine = bd_noise(vec2f(g.x * 0.41 + t * 0.11 + 9.0, g.y * 0.5 + 4.0));
  return smoothstep(0.5, 0.82, wide * 0.65 + fine * 0.35) * SNOW_VEIL;
}

// The drift along the foot of a page size points large: a low rolling crest, deeper and whiter
// below it, grainy so its edge dissolves. It keeps its height once a window is taller than most.
fn snow_drift(p: vec2f, size: vec2f) -> f32 {
  let rise = min(size.y, 820.0);
  let roll = bd_noise(vec2f(p.x * 0.0042 + 3.0, 0.5)) * 0.7 + bd_noise(vec2f(p.x * 0.013 + 11.0, 7.5)) * 0.3;
  let crest = size.y - rise * (0.05 + 0.1 * roll);
  let depth = clamp((p.y - crest) / (rise * 0.06), 0.0, 1.0);
  return pow(depth, 0.6) * (0.5 + 0.5 * bd_noise(p * vec2f(0.045, 0.07))) * 1.05;
}

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let t = backdrop.time;
  let canvas = backdrop.resolution / max(backdrop.density, 0.001);
  let size = canvas * max(1.0, SNOW_SMALLEST / canvas.y);
  let p = uv * size;
  let q = p * backdrop.scale;

  var flakes = snow_layer(q, t, 100.0, vec2f(3.0, 4.5), vec2f(12.0, 20.0), 7.0, 4.0, 1.0) * 0.62;
  flakes = max(flakes, snow_layer(q, t, 125.0, vec2f(4.5, 7.0), vec2f(24.0, 36.0), 13.0, 8.0, 2.0) * 0.9);
  flakes = max(flakes, snow_layer(q, t, 190.0, vec2f(7.0, 10.5), vec2f(44.0, 62.0), 22.0, 13.0, 3.0));
  let veils = snow_veils(p, t) * mix(SNOW_LIGHT_LYING, SNOW_DARK_VEILS, backdrop.dark);
  let drift = snow_drift(p, size) * mix(SNOW_LIGHT_LYING, 1.0, backdrop.dark);

  var color = backdrop.page.rgb;
  color = bd_glow(color, backdrop.accent.rgb, max(veils, drift));
  color = bd_glow(color, backdrop.ink.rgb, flakes * mix(1.0, SNOW_DARK_FLAKES, backdrop.dark));
  return vec4f(color, 1.0);
}
`;
