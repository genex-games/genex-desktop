/**
 * Snow: a scene of its own, no picture behind it, drawn in pixels. Small marks fall in three
 * depths: single pixels and plus signs far back in the second colour, crosses that turn into
 * saltires and back, and now and then a pixel snowflake, in the main colour. Each moves a whole
 * pixel at a time and sways on its way down. A low drift lies along the foot of the page, its
 * crest stepped and the snow under it dithered away. A pixel is the same size in a small window
 * and a large one, snapped to whole screen pixels so it stays crisp. It is drawn as it is: an
 * effect over it would redraw the snowflakes as its own marks (the Snow look in
 * `home-backdrop/presets.ts`). A body for the shared prelude (`shared/backdrop-shader.ts`).
 */
export const SNOW_SHADER = `// A pixel of the snow is this many points across, snapped to whole screen pixels so it stays crisp.
const SNOW_PIXEL: f32 = 2.0;
// A column's and a row's pattern repeats after this many cells, far outside any window, so a cell's
// number stays small enough to hash well however long the snow has fallen.
const SNOW_WRAP: f32 = 64.0;
// A canvas lower than this many points is a small one, and its snow falls closer together, down
// to this share of the usual spacing; one under half as high (a tile in the gallery) is drawn in
// pixels half the size too. So a tile shows a snowfall, not a corner of the page with one mark in it.
const SNOW_SMALLEST: f32 = 480.0;
const SNOW_CLOSEST: f32 = 0.45;
// How strongly the snow is painted, so it stays quiet behind the page's own words. On a light page
// a colour cannot be made paler than ink (the app darkens one that is), so the ink goes on thin:
// the flakes, the far snow behind them and the drift. On a dark page only the drift is held back.
const SNOW_LIGHT_FLAKES: f32 = 0.7;
const SNOW_LIGHT_FAR: f32 = 0.42;
const SNOW_LIGHT_DRIFT: f32 = 0.3;
const SNOW_DARK_DRIFT: f32 = 0.8;
// The flakes, each as one quarter of its picture, mirrored into the whole: bit a + 6b is the pixel
// a across and b down from the flake's centre. A pixel, a plus, a cross and a saltire five pixels
// across, a star seven across and a snowflake eleven across.
const FLAKE_DOT: u32 = 1u;
const FLAKE_PLUS: u32 = 67u;
const FLAKE_CROSS: u32 = 4167u;
const FLAKE_SALTIRE: u32 = 16513u;
const FLAKE_STAR: u32 = 282831u;
const FLAKE_CRYSTAL: u32 = 1126454527u;

// A cell's number, wrapped.
fn snow_wrap(n: f32) -> f32 {
  return n - SNOW_WRAP * floor(n / SNOW_WRAP);
}

// Is the pixel d away from a flake's centre lit?
fn snow_bit(flake: u32, d: vec2f) -> f32 {
  let a = abs(d.x);
  let b = abs(d.y);
  let n = u32(a + 0.5) + 6u * u32(b + 0.5);
  if (a > 5.5 || b > 5.5 || n > 31u) {
    return 0.0;
  }
  return f32((flake >> n) & 1u);
}

// One depth of falling snow at pixel c: cells size pixels wide, every column falling at its own
// pace (pace.x to pace.y pixels a second) a whole pixel at a time, the depth blown sideways by
// wind, one flake (one or other, reaching reach pixels from its centre) somewhere in each cell,
// swaying sway pixels to either side. With spark, a flake turns from one shape to the other and back.
fn snow_layer(c: vec2f, t: f32, size: f32, pace: vec2f, sway: f32, wind: f32, seed: f32, one: u32, other: u32, reach: f32, spark: f32) -> f32 {
  let x = c.x - floor(wind * t);
  let column = floor(x / size);
  let fall = mix(pace.x, pace.y, bd_hash21(vec2f(snow_wrap(column), seed)));
  let lap = size * SNOW_WRAP;
  let fallen = floor(fall * t);
  let y = c.y - (fallen - lap * floor(fallen / lap));
  let row = floor(y / size);
  let cell = vec2f(snow_wrap(column), snow_wrap(row));
  let place = bd_hash22(cell + seed * 7.31);
  let margin = reach + sway + 1.0;
  let phase = place.x * BD_TAU + seed;
  let swing = floor(sin(t * (0.3 + place.y * 0.6) + phase) * sway + 0.5);
  let centre = floor(vec2f(margin) + place * (size - 2.0 * margin)) + vec2f(swing, 0.0);
  let local = vec2f(x - column * size, y - row * size);
  let pick = bd_hash21(cell + seed * 3.7 + 11.0);
  let turned = step(0.5, fract(t * 0.4 + pick * 13.0));
  let choice = mix(step(0.5, pick), turned, spark);
  var flake = one;
  if (choice > 0.5) {
    flake = other;
  }
  return snow_bit(flake, local - centre);
}

// An ordered dither's threshold at pixel c, 0..1.
fn snow_dither(c: vec2f) -> f32 {
  var bayer = array<f32, 16>(0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
  let x = u32(c.x) & 3u;
  let y = u32(c.y) & 3u;
  return (bayer[x + y * 4u] + 0.5) / 16.0;
}

// The low drift along the foot of a page rows pixels high: x is its stepped crest line, y the snow
// under it, dithered away within a few pixels, z whether c is in the drift at all (no flake is
// drawn over it).
fn snow_drift(c: vec2f, rows: f32) -> vec3f {
  let tread = floor(c.x / 4.0) * 4.0;
  let roll = bd_noise(vec2f(tread * 0.0084 + 3.0, 0.5)) * 0.7 + bd_noise(vec2f(tread * 0.026 + 11.0, 7.5)) * 0.3;
  let rise = min(rows, 410.0);
  let crest = floor(rows - rise * (0.02 + 0.05 * roll));
  let depth = c.y - crest;
  let line = step(0.0, depth) * step(depth, 0.5);
  let fill = clamp(0.42 - depth / 20.0, 0.0, 1.0);
  let body = step(1.0, depth) * step(snow_dither(c), fill);
  return vec3f(line, body, step(0.0, depth));
}

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let t = backdrop.time;
  let points = backdrop.resolution / max(backdrop.density, 0.001);
  let close = clamp(points.y / SNOW_SMALLEST, SNOW_CLOSEST, 1.0);
  let fine = mix(0.5, 1.0, step(SNOW_SMALLEST * 0.5, points.y));
  // A snow pixel in screen pixels, whole; the scene in snow pixels.
  let pixel = max(1.0, floor(SNOW_PIXEL * fine * backdrop.density / backdrop.scale + 0.5));
  let c = floor(uv * backdrop.resolution / pixel);
  let rows = floor(backdrop.resolution.y / pixel);

  let drift = snow_drift(c, rows);
  let air = 1.0 - drift.z;
  let far = snow_layer(c, t, floor(58.0 * close), vec2f(5.0, 9.0), 3.0, 2.0, 1.0, FLAKE_DOT, FLAKE_PLUS, 1.0, 0.0) * air;
  let mid = snow_layer(c, t, floor(96.0 * close), vec2f(11.0, 16.0), 6.0, 4.0, 2.0, FLAKE_CROSS, FLAKE_SALTIRE, 2.0, 1.0) * air;
  let near = snow_layer(c, t, floor(168.0 * close), vec2f(18.0, 25.0), 9.0, 6.0, 3.0, FLAKE_STAR, FLAKE_CRYSTAL, 5.0, 0.0) * air;

  let lying = max(drift.x, drift.y) * mix(SNOW_LIGHT_DRIFT, SNOW_DARK_DRIFT, backdrop.dark);
  let behind = max(far * mix(SNOW_LIGHT_FAR, 1.0, backdrop.dark), lying);
  let flakes = max(mid, near) * mix(SNOW_LIGHT_FLAKES, 1.0, backdrop.dark);

  var color = backdrop.page.rgb;
  color = bd_glow(color, backdrop.accent.rgb, behind);
  color = bd_glow(color, backdrop.ink.rgb, flakes);
  return vec4f(color, 1.0);
}
`;
