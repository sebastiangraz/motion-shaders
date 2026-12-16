// Glass bubbles: its WGSL and renderer, drawn with src/gpu. ./index.ts makes it one of the page's
// shaders.
//
// Clear oil drops floating on water over a lit backdrop, the backdrop being the settings' gradient.
// The drops have no colour of their own: everything in them is the backdrop, seen through them.
// - ./pack.ts lays the drops out; the shader finds which one a pixel is in (the one of least
//   power, so drops that overlap meet on a flat wall, as pressed drops do) and how far it is
//   from that drop's outline. A few small drops float inside bigger ones instead: they take no
//   part in that, and are drawn over their host, seen through it.
// - Smooth noise bends the space the drops are found in, so their outlines aren't perfect
//   circles: big drops wobble, and small ones, which surface tension holds rounder, are spared
//   most of it. Each frame a compute pass finds where the noise puts each small drop's centre,
//   so that it bends round that centre only a little, yet sits where the bent space puts it.
// - A drop is a lens. A big one is a flat pancake with a curved rim `rim` wide: its middle shows
//   the backdrop as it is, and its rim bends the view inwards, so a top edge shows what lies
//   below it and a bottom edge what lies above. A small one is all rim, a dome, and shows the
//   backdrop upside down. With `smoothing` the rim's curvature eases in and out (a squircle's
//   corner rather than a circle's), so neither where it starts nor where it ends shows as a line.
//   Each big drop has its own refractive index, so some bend the view more than others.
// - The water between two pressed drops is different for every pair, anywhere in the gap's range.
//   Where it comes out negative the two don't meet on a wall but overlap across it, one floating a
//   little above the other: the upper one's lens bends the view of the lower one too, and its
//   outline shows through, bent (inter-refraction).
// - Where the oil meets the water the light is bent away: a thin dark line on the outline.
// - Over it all, a fine grain, fixed to the frame, varies the lightness.
// - Every blend is Gaussian: the pixel filter (taps spread as a Gaussian wherever an outline is
//   near; elsewhere everything is smooth, the rims included), the edges' coverage and the
//   rounding where walls meet.
// Each drop orbits its place a whole number of times per cycle (one inside another is carried
// round with its host too), so every frame is a function of the phase alone and the cycle's last
// frame leads straight back into its first.
import {
  clearTarget,
  ComputeKernel,
  defineStruct,
  FullscreenPass,
  linearWorkgroups,
  UniformBuffer,
  type Target,
} from "../../gpu/index.ts";
import { ColorProbes, type RGBA } from "../colors.ts";
import type { ShaderRenderer } from "../types.ts";
import type { GlassBubblesSettings } from "./index.ts";
import {
  BIN_SIZE,
  BINS_PER_SIDE,
  binBubbles,
  packBubbles,
  PERIOD,
  type Bubble,
} from "./pack.ts";

/** The most gradient stops. */
export const MAX_STOPS = 6;

const PARAM_FIELDS = {
  resolution: "vec2f",
  /** Big bubbles across the shorter side. */
  scale: "f32",
  /** Linear: the frame's centre, in pixels. Radial: the gradient's centre. */
  gradientOrigin: "vec2f",
  /** Linear: the gradient's direction over its length, per pixel. Radial: (1 / its radius, 0). */
  gradientAxis: "vec2f",
  radial: "f32",
  /** Where in the world the frame's centre is. */
  view: "vec2f",
  // Each stop's colour in Oklab, and its position along the gradient (0–1), in order; stops past
  // the last repeat it.
  stop0: "vec4f",
  stop1: "vec4f",
  stop2: "vec4f",
  stop3: "vec4f",
  stop4: "vec4f",
  stop5: "vec4f",
  /** The grain's strength (0–1), and its features' size in pixels. */
  grain: "f32",
  grainSize: "f32",
  /** How far through its cycle the animation is, 0–1. */
  time: "f32",
  // Lengths are in world units: the big bubbles' spacing.
  period: "f32",
  binSize: "f32",
  binsPerSide: "f32",
  refraction: "f32",
  rim: "f32",
  /** 0: the rim is a circular arc; 1: its curvature eases in and out. */
  smoothing: "f32",
  /** How far big bubbles' refractive indices stray from 1, either way (0–1), and how far below an
   * overlapping bubble the one beneath it lies, as a fraction of the backdrop's depth. */
  refractionSpread: "f32",
  inter: "f32",
  /** The noise's cells across the period (a whole number, so it wraps with the world), and how
   * far it moves the drops' outlines at most, in world units. */
  noiseCells: "f32",
  noiseAmp: "f32",
  seed: "f32",
  /** The range the water between two bubbles is drawn from, for each pair. */
  gapMin: "f32",
  gapMax: "f32",
  line: "f32",
  outline: "f32",
} as const;

const Params = defineStruct("Params", PARAM_FIELDS);

// The noise moves outlines by up to this many of its cells' widths at a noise of 1: as much as it
// can without folding space over, which would tear the outlines.
const NOISE_AMP = 0.15;
// The most the noise stretches lengths, at a noise of 1: a small bubble, spared most of it, may lie
// this much further (as a fraction of its radius) from where the bent space finds it.
const NOISE_STRETCH = 0.85;
// How much of the noise's bending small bubbles are spared.
const SPARED = 0.8;
// How far below an overlapping bubble the one beneath it lies, at an inter-refraction of 1, as a
// fraction of the backdrop's depth. Floating on the same water, they lie very nearly level: a
// steep rim bends the view of the backdrop by most of a big bubble's width, and even a fiftieth of
// that takes the one beneath out of sight in a narrow overlap.
const INTER_DEPTH = 0.02;

// The pixel filter's taps, for a Gaussian of deviation 1: rings at the radii that split its
// weight equally (Box–Muller over a stratified grid), each ring turned against the last so no
// taps line up. Every tap weighs the same.
const RINGS = 4;
const SPOKES = 6;
const TAPS = Array.from({ length: RINGS * SPOKES }, (_, k) => {
  const ring = Math.floor(k / SPOKES);
  const spoke = k % SPOKES;
  const r = Math.sqrt(-2 * Math.log(1 - (ring + 0.5) / RINGS));
  const a = (2 * Math.PI * (spoke + (ring + 0.5) / RINGS)) / SPOKES;
  return `vec2f(${(r * Math.cos(a)).toFixed(6)}, ${(r * Math.sin(a)).toFixed(6)})`;
});

// What both passes share: the parameters, and the noise that bends the world.
const COMMON = /* wgsl */ `
${Params.wgsl}
@group(0) @binding(0) var<uniform> u: Params;

const TAU = 6.28318530718;

// A gradient at a corner of the noise's lattice, which repeats every \`cells\` cells.
fn latticeGradient(c: vec2i, cells: i32, seed: u32) -> vec2f {
  let w = vec2u(((c % cells) + cells) % cells);
  var h = w.x * 0x8da6b343u + w.y * 0xd8163841u + seed * 0xcb1ab31fu;
  h ^= h >> 16u;
  h *= 0x7feb352du;
  h ^= h >> 15u;
  h *= 0x846ca68bu;
  h ^= h >> 16u;
  let angle = f32(h) * (TAU / 4294967296.0);
  return vec2f(cos(angle), sin(angle));
}

// Gradient noise (quintic) and its derivatives: (value, d/dx, d/dy); it ranges over about ±0.7.
fn noised(p: vec2f, cells: i32, seed: u32) -> vec3f {
  let cell = floor(p);
  let i = vec2i(cell);
  let f = p - cell;
  let s = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let ds = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  let ga = latticeGradient(i, cells, seed);
  let gb = latticeGradient(i + vec2i(1, 0), cells, seed);
  let gc = latticeGradient(i + vec2i(0, 1), cells, seed);
  let gd = latticeGradient(i + vec2i(1, 1), cells, seed);
  let va = dot(ga, f);
  let vb = dot(gb, f - vec2f(1.0, 0.0));
  let vc = dot(gc, f - vec2f(0.0, 1.0));
  let vd = dot(gd, f - vec2f(1.0, 1.0));
  let k = va - vb - vc + vd;
  let value = va + s.x * (vb - va) + s.y * (vc - va) + s.x * s.y * k;
  let grad = ga + s.x * (gb - ga) + s.y * (gc - ga) + s.x * s.y * (ga - gb - gc + gd)
    + ds * (s.yx * k + vec2f(vb - va, vc - va));
  return vec3f(value, grad);
}

// Where the drops are looked for from world point p: p moved by two octaves of noise, which
// bends their outlines; how far it moved; and how that stretches lengths: its Jacobian, by
// columns.
struct Warp {
  q: vec2f,
  moved: vec2f,
  dx: vec2f,
  dy: vec2f,
}

fn warp(p: vec2f) -> Warp {
  if (u.noiseAmp <= 0.0) {
    return Warp(p, vec2f(0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0));
  }
  var moved = vec2f(0.0);
  var dx = vec2f(1.0, 0.0);
  var dy = vec2f(0.0, 1.0);
  var cells = i32(u.noiseCells);
  var frequency = u.noiseCells / u.period;
  var amp = u.noiseAmp;
  let seed = u32(u.seed) * 4u;
  for (var octave = 0u; octave < 2u; octave++) {
    let x = noised(p * frequency, cells, seed + 2u * octave);
    let y = noised(p * frequency, cells, seed + 2u * octave + 1u);
    moved += amp * vec2f(x.x, y.x);
    dx += amp * frequency * vec2f(x.y, y.y);
    dy += amp * frequency * vec2f(x.z, y.z);
    cells *= 2;
    frequency *= 2.0;
    amp *= 0.5;
  }
  return Warp(p + moved, moved, dx, dy);
}
`;

// Once a frame, where every bubble is: each orbits its place, one inside another is carried
// along by its host as well, and a small one's centre is moved most of the way to the world point
// the noise bends there (see \`bubbleAt\` in the fragment shader).
const COMPUTE = /* wgsl */ `
${COMMON}
// Per bubble, two vec4s: (x, y, radius, orbit radius) at rest, and (orbit phase, turns per cycle,
// 1 + its host's index or 0, 1 if it is big).
@group(0) @binding(1) var<storage, read> motion: array<vec4f>;
// Per bubble: (x, y, radius, spared): see the fragment shader.
@group(0) @binding(2) var<storage, read_write> bubbles: array<vec4f>;

const SPARED = ${SPARED};

// Where bubble i's own orbit has taken it.
fn orbiting(i: u32) -> vec2f {
  let rest = motion[2u * i];
  let m = motion[2u * i + 1u];
  let angle = TAU * (m.x + m.y * u.time);
  return rest.xy + rest.w * vec2f(cos(angle), sin(angle));
}

// The world point that the warp takes to q: Newton's method, from where undoing the noise's move
// at q would put it. The warp never folds, so it converges in a few steps.
fn unwarpPoint(q: vec2f) -> vec2f {
  var p = q - warp(q).moved;
  for (var n = 0u; n < 3u; n++) {
    let w = warp(p);
    let r = w.q - q;
    let det = w.dx.x * w.dy.y - w.dy.x * w.dx.y;
    p -= vec2f(w.dy.y * r.x - w.dy.x * r.y, w.dx.x * r.y - w.dx.y * r.x) / det;
  }
  return p;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = id.x + id.y * groups.x * 64u;
  if (i >= arrayLength(&motion) / 2u) {
    return;
  }
  let m = motion[2u * i + 1u];
  var centre = orbiting(i);
  let host = u32(m.z);
  if (host > 0u) {
    centre += orbiting(host - 1u) - motion[2u * (host - 1u)].xy;
  }
  var spared = 0.0;
  if (m.w < 0.5) {
    spared = SPARED;
    if (u.noiseAmp > 0.0) {
      centre = mix(centre, unwarpPoint(centre), SPARED);
    }
  }
  bubbles[i] = vec4f(centre, motion[2u * i].z, spared + select(0.0, 2.0, host > 0u));
}
`;

const FRAGMENT = /* wgsl */ `
${COMMON}
// Per bubble, where it is this frame: (x, y, radius, spared). \`spared\` is how much of the noise's
// bending it is spared (0 for a big one), plus 2 if it floats inside another; (x, y) is its centre
// in the world bent by that much less (see \`bubbleAt\`).
@group(0) @binding(1) var<storage, read> bubbles: array<vec4f>;
// Per bin: where its bubbles start in \`indices\`, and how many there are.
@group(0) @binding(2) var<storage, read> ranges: array<vec2u>;
@group(0) @binding(3) var<storage, read> indices: array<u32>;

const NONE = 0xffffffffu;
// The sine of the angle at which the oil's surface meets the water (about 56°): the steepest its
// rim gets.
const CONTACT_SIN = 0.83;
// The pixel filter, a Gaussian of about half a pixel's deviation: TAPS spread over a Gaussian of
// FILTER_SPREAD pixels, each blurring its own edges by EDGE_BLUR pixels more.
const TAPS = array<vec2f, ${TAPS.length}>(
  ${TAPS.join(",\n  ")}
);
const FILTER_SPREAD = 0.4;
const EDGE_BLUR = 0.3;
// Where walls meet, corners are rounded by a Gaussian of this many times the rounding's reach.
const ROUNDING = 0.5;
// The grain: the deviation of the lightness (Oklab L) it adds at a strength of 1, and what scales
// two layers of gradient noise to a deviation of 1.
const GRAIN = 0.05;
const GRAIN_NORM = 3.285;

fn linearToSrgb(c: vec3f) -> vec3f {
  let lo = c * 12.92;
  let hi = 1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3f(0.0031308), c));
}

fn oklabToLinear(lab: vec3f) -> vec3f {
  let l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  let m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  let s_ = lab.x - 0.0894811769 * lab.y - 1.2914855480 * lab.z;
  let lms = vec3f(l_ * l_ * l_, m_ * m_ * m_, s_ * s_ * s_);
  let invM = mat3x3f(
    4.0767416621, -1.2684380046, -0.0041960863,
    -3.3077115913, 2.6097574011, -0.7034186147,
    0.2309699292, -0.3413193965, 1.7076147010
  );
  return invM * lms;
}

fn linearToOklab(c: vec3f) -> vec3f {
  let lms = mat3x3f(
    0.4122214708, 0.2119034982, 0.0883024619,
    0.5363325363, 0.6806995451, 0.2817188376,
    0.0514459929, 0.1073969566, 0.6299787005
  ) * max(c, vec3f(0.0));
  return mat3x3f(
    0.2104542553, 1.9779984951, 0.0259040371,
    0.7936177850, -2.4285922050, 0.7827717662,
    -0.0040720468, 0.4505937099, -0.8086757660
  ) * pow(lms, vec3f(1.0 / 3.0));
}

// The gradient between stops a and b, if t is past a; else lab, the colour before it.
fn stretch(lab: vec3f, a: vec4f, b: vec4f, t: f32) -> vec3f {
  let along = clamp((t - a.w) / max(b.w - a.w, 1e-6), 0.0, 1.0);
  return select(lab, mix(a.xyz, b.xyz, along), t > a.w);
}

// The backdrop at a pixel (which may lie outside the frame): the gradient, mixed in Oklab, as
// linear sRGB. Every stretch is walked (those past the last stop are that stop throughout), so
// nothing indexes the stops.
fn backdrop(px: vec2f) -> vec3f {
  let rel = px - u.gradientOrigin;
  let t = select(dot(rel, u.gradientAxis) + 0.5, length(rel) * u.gradientAxis.x, u.radial > 0.5);
  var lab = u.stop0.xyz;
  lab = stretch(lab, u.stop0, u.stop1, t);
  lab = stretch(lab, u.stop1, u.stop2, t);
  lab = stretch(lab, u.stop2, u.stop3, t);
  lab = stretch(lab, u.stop3, u.stop4, t);
  lab = stretch(lab, u.stop4, u.stop5, t);
  return max(oklabToLinear(lab), vec3f(0.0));
}

// A random number in [0, 1) for a bubble and a purpose (\`b\`), or for a pair of bubbles; the seed
// picks another set.
fn hash01(a: u32, b: u32) -> f32 {
  var h = a * 0x8da6b343u + b * 0xd8163841u + u32(u.seed) * 0xcb1ab31fu + 0x9e3779b9u;
  h ^= h >> 16u;
  h *= 0x7feb352du;
  h ^= h >> 15u;
  h *= 0x846ca68bu;
  h ^= h >> 16u;
  return f32(h) * (1.0 / 4294967296.0);
}

// The purposes of a bubble's own random numbers.
const FOR_INDEX = 0x68e31da4u;
const FOR_HEIGHT = 0xb5297a4du;

// The water between bubbles i and j, the same seen from either: anywhere in the gap's range, so
// that where the range reaches below 0 some pairs overlap.
fn gapOf(i: u32, j: u32) -> f32 {
  return mix(u.gapMin, u.gapMax, hash01(min(i, j), max(i, j) ^ 0x1b873593u));
}

struct Seen {
  // From the pixel to the bubble's centre, the short way round the world, in the space the
  // bubble is found in.
  delta: vec2f,
  radius: f32,
  // How much of the noise's bending it is spared.
  spared: f32,
  // Whether it floats inside another bubble.
  inside: bool,
}

// Bubble i, as seen from the pixel the warp \`w\` moves. A bubble spared some of the noise is
// found from the world point moved only the rest of the way: with its centre moved most of the
// way back to the world point the warp bends there (by the compute pass), it sits where the
// bent space puts it, but round that centre it bends only as much as it isn't spared.
fn bubbleAt(i: u32, w: Warp) -> Seen {
  let b = bubbles[i];
  let inside = b.w >= 2.0;
  let spared = b.w - select(0.0, 2.0, inside);
  var delta = b.xy - w.q + spared * w.moved;
  delta -= u.period * round(delta / u.period);
  return Seen(delta, b.z, spared, inside);
}

// A distance inside a shape, and its gradient (which points further in).
struct Inside {
  d: f32,
  g: vec2f,
}

// A gradient in the space a bubble spared \`spared\` of the noise is found in, as one in the world:
// v through the transpose of how that space stretches the world's lengths.
fn toWorld(v: vec2f, spared: f32, w: Warp) -> vec2f {
  return mix(vec2f(dot(w.dx, v), dot(w.dy, v)), v, spared);
}

// A distance and gradient found in that space, as lengths in the world.
fn unwarp(x: Inside, spared: f32, w: Warp) -> Inside {
  let g = toWorld(x.g, spared, w);
  let after = length(g);
  if (after < 1e-6) {
    return x;
  }
  let ratio = length(x.g) / after;
  return Inside(x.d * ratio, g * ratio);
}

// How far inside a bubble's circle the pixel is, in the world.
fn circle(b: Seen, w: Warp) -> Inside {
  let toCentre = length(b.delta);
  return unwarp(Inside(b.radius - toCentre, b.delta / max(toCentre, 1e-6)), b.spared, w);
}

// erf, after Abramowitz and Stegun 7.1.26 (within 1.5e-7).
fn erf(x: f32) -> f32 {
  let t = 1.0 / (1.0 + 0.3275911 * abs(x));
  let poly = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t
    + 0.254829592) * t;
  return sign(x) * (1.0 - poly * exp(-x * x));
}

// The standard normal distribution's density and cumulative distribution.
fn normalPdf(x: f32) -> f32 {
  return 0.3989422804 * exp(-0.5 * x * x);
}

fn normalCdf(x: f32) -> f32 {
  return 0.5 + 0.5 * erf(x * 0.7071067812);
}

// Smooth minimum of two distances: min() blurred by a Gaussian of deviation s across their
// difference, so it rounds where they meet with no edge to the rounding. Its gradient is exact.
fn smin(a: Inside, b: Inside, s: f32) -> Inside {
  let sigma = max(s, 1e-7);
  let x = b.d - a.d;
  // How much of b there is in the blend.
  let h = normalCdf(-x / sigma);
  return Inside(a.d + x * h - sigma * normalPdf(x / sigma), mix(a.g, b.g, h));
}

// The lens's slope \`d\` in from the outline of a rim \`rim\` wide: flat inside the rim, then
// curving down to the outline. The sine of its slope runs from 0 to the contact angle's across
// the rim: evenly for a circular arc, or eased in and out (smootherstep) for a squircle's corner,
// which has no visible start or end.
fn slopeAt(d: f32, rim: f32) -> f32 {
  let t = 1.0 - clamp(d / rim, 0.0, 1.0);
  let eased = t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
  let s = mix(t, eased, u.smoothing) * CONTACT_SIN;
  return s / sqrt(1.0 - s * s);
}

// The dark line on an outline \`d\` away, deeper and more saturated than what it darkens: a
// half-Gaussian \`width\` wide, at full strength on the outline and fading inwards.
fn darken(color: vec3f, d: f32, width: f32) -> vec3f {
  let along = max(d, 0.0) / width;
  return mix(color, color * color * 0.12, clamp(u.outline * exp(-along * along), 0.0, 1.0));
}

// Interleaved gradient noise (Jimenez): spreads the last bit of 8-bit output so the gradients
// don't band.
fn dither(px: vec2f) -> f32 {
  return fract(52.9829189 * fract(dot(px, vec2f(0.06711056, 0.00583715)))) - 0.5;
}

// The grain at a pixel, of deviation about 1: two layers of gradient noise with features
// \`grainSize\` pixels across, turned against the pixel grid and each other, so that no lattice
// shows and none lines up with the pixels. It doesn't move, so it costs a video's encoder little.
fn grainAt(px: vec2f) -> f32 {
  let p = px / max(u.grainSize, 0.05);
  let a = mat2x2f(0.8775826, 0.4794255, -0.4794255, 0.8775826) * p;
  let b = mat2x2f(-0.5048461, 0.8632094, -0.8632094, -0.5048461) * p + vec2f(517.0, 173.0);
  return (noised(a, 65536, 7u).x + noised(b, 65536, 11u).x) * GRAIN_NORM;
}

// The colour at a point of the frame (in pixels), and whether an outline is near enough that the
// pixel filter needs all its taps there. A rim needs none: however hard it bends the backdrop, it
// stays smooth.
struct Shaded {
  color: vec3f,
  near: bool,
}

// The height of a layer that doesn't show.
const HIDDEN = -1.0;
// How far outside an outline, in pixels, a pixel can see it: the filter's taps reach less than a
// pixel from it, and blur an edge by EDGE_BLUR pixels.
const REACH = 2.5;
// The steepest a rim gets.
const STEEPEST = CONTACT_SIN / sqrt(1.0 - CONTACT_SIN * CONTACT_SIN);

// A bubble as a layer over the backdrop, at the pixel.
struct Layer {
  i: u32,
  // From the pixel to its centre, and its radius, in the space it is found in (see \`Seen\`).
  delta: vec2f,
  radius: f32,
  power: f32,
  // Half the gradient of its power, negated, in the world.
  g: vec2f,
  // How far in from its outline the pixel is (negative outside), and the same with rounder
  // corners, for the lens; both in the world.
  edge: Inside,
  shape: Inside,
  // Its rim's width: all of a small bubble, which makes it a dome.
  rim: f32,
  // How far it bends the view: the backdrop's depth below it, times its own refractive index.
  refraction: f32,
  // Which lies above which where they overlap; HIDDEN if it doesn't show.
  height: f32,
}

fn hidden() -> Layer {
  var l: Layer;
  l.height = HIDDEN;
  return l;
}

fn layerOf(i: u32, b: Seen, power: f32, w: Warp, px: f32) -> Layer {
  let own = circle(b, w);
  // Big bubbles' indices are spread; the small ones' aren't.
  let index = select(1.0, 1.0 + u.refractionSpread * (2.0 * hash01(i, FOR_INDEX) - 1.0),
    b.spared == 0.0);
  return Layer(
    i, b.delta, b.radius, power, toWorld(b.delta, b.spared, w), own, own,
    max(min(u.rim, b.radius), px), u.refraction * index, hash01(i, FOR_HEIGHT),
  );
}

// A layer cut by its wall with bubble j (seen as b), if they press together. Each pair's water
// is shared between them as the smaller gives way, so a big bubble keeps its round outline beside
// a small one; negative water takes each past the wall instead, by the same shares. A wall that
// misses the bubble's circle is no wall at all, and a shallow cut gets corners only as round as it
// is deep, so it doesn't pull in the outline beside it.
fn cut(l: Layer, j: u32, b: Seen, w: Warp) -> Layer {
  let apart = length(l.delta - b.delta);
  if (apart < 1e-6 || l.height == HIDDEN || j == l.i) {
    return l;
  }
  // (Most of a bin's bubbles are nowhere near, even taken past their walls as far as the gap's
  // range allows, which is quicker to see.)
  let axis = (apart * apart - b.radius * b.radius + l.radius * l.radius) / (2.0 * apart);
  if (l.radius - axis + max(-min(u.gapMin, u.gapMax), 0.0) <= 0.0) {
    return l;
  }
  let share = gapOf(l.i, j) * b.radius / (l.radius + b.radius);
  let depth = l.radius - (axis - share);
  if (depth <= 0.0) {
    return l;
  }
  // The wall: where the two powers are equal, found by its distance over its gradient, which
  // holds as well for two bubbles found in differently bent spaces.
  let grad = l.g - toWorld(b.delta, b.spared, w);
  let len = max(length(grad), 1e-6);
  let wall = Inside(
    0.5 * (dot(b.delta, b.delta) - b.radius * b.radius - l.power) / len - share,
    grad / len,
  );
  var c = l;
  c.edge = smin(l.edge, wall, ROUNDING * min(0.3 * l.rim, depth));
  c.shape = smin(l.shape, wall, ROUNDING * min(l.rim, 2.0 * depth));
  return c;
}

// The layer of a bubble other than the owner (of power \`power\`, seen as \`mine\`), cut by its wall
// with the owner, if it reaches across that wall to within \`reach\` of the pixel. Where the wall
// cuts it, the pixel lies beyond the wall by at least a quarter of their difference in power over
// how far apart they are (as far as the noise can stretch it), and its water besides; most are
// further than that, and need no more.
fn other(i: u32, pw: f32, owner: u32, mine: Seen, power: f32, w: Warp, px: f32, reach: f32)
  -> Layer {
  if (i == NONE || i == owner) {
    return hidden();
  }
  let b = bubbleAt(i, w);
  let apart = length(b.delta - mine.delta);
  let share = gapOf(owner, i) * mine.radius / (b.radius + mine.radius);
  let depth = b.radius - ((apart * apart - mine.radius * mine.radius + b.radius * b.radius)
    / (2.0 * apart) - share);
  if (apart > 1e-6 && depth > 0.0 && (pw - power) / (4.0 * apart) + share >= reach) {
    return hidden();
  }
  let l = cut(layerOf(i, b, pw, w, px), owner, mine, w);
  if (l.edge.d <= -reach) {
    return hidden();
  }
  return l;
}

// The layers at a pixel: its owner's, the two others' of least power that reach across their
// walls to it (three hardly ever do), and the one of a bubble floating inside another. A struct
// and not an array, so that they stay in registers.
struct Stack {
  a: Layer,
  b: Layer,
  c: Layer,
  d: Layer,
}

// The stack topmost first, and the layers that don't show last (a sorting network).
fn sorted(s: Stack) -> Stack {
  var t = s;
  if (t.a.height < t.b.height) {
    let x = t.a;
    t.a = t.b;
    t.b = x;
  }
  if (t.c.height < t.d.height) {
    let x = t.c;
    t.c = t.d;
    t.d = x;
  }
  if (t.a.height < t.c.height) {
    let x = t.a;
    t.a = t.c;
    t.c = x;
  }
  if (t.b.height < t.d.height) {
    let x = t.b;
    t.b = t.d;
    t.d = x;
  }
  if (t.b.height < t.c.height) {
    let x = t.b;
    t.b = t.c;
    t.c = x;
  }
  return t;
}

// How far a layer's lens bends the view of the backdrop, in the world, at the point \`shift\` from
// the pixel (near enough to step its shape there): inwards by its slope, and where walls meet
// (and so the gradient fades) less.
fn bendOf(l: Layer, shift: vec2f) -> vec2f {
  return l.refraction * slopeAt(l.shape.d + dot(l.shape.g, shift), l.rim) * l.shape.g;
}

// The view down through the layers, from the top: how likely it is that the pixel is covered as
// supposed so far, and how far the layers that cover it bend the view of the next layer down and
// of the backdrop. Also whether any outline is near enough to need the pixel filter.
struct View {
  weight: f32,
  shift: vec2f,
  bend: vec2f,
  near: bool,
}

// Passes the view through a layer that covers the pixel (\`over\`) or doesn't; and if it does, how
// far in from its outline the pixel is seen.
fn through(l: Layer, over: bool, view: ptr<function, View>, px: f32, band: f32) -> f32 {
  if (l.height == HIDDEN || (*view).weight < 1e-6) {
    return -1e9;
  }
  let d = l.edge.d + dot(l.edge.g, (*view).shift);
  (*view).near = (*view).near || (d > -REACH * px && d < band);
  let covers = normalCdf(d / (EDGE_BLUR * px));
  if (!over) {
    (*view).weight *= 1.0 - covers;
    return -1e9;
  }
  (*view).weight *= covers;
  let bend = bendOf(l, (*view).shift);
  (*view).bend += bend;
  (*view).shift += u.inter * bend;
  return d;
}

// Darkens a colour by a covering layer's outline (not by one that doesn't cover the pixel).
fn lined(color: vec3f, d: f32, width: f32) -> vec3f {
  if (d < -1e8) {
    return color;
  }
  return darken(color, d, width);
}

// Pixels per world unit.
fn pixelsPerUnit() -> f32 {
  return min(u.resolution.x, u.resolution.y) / max(u.scale, 0.1);
}

// The colour at \`pos\` (in pixels), whose world point the warp \`w\` moves.
fn shade(pos: vec2f, w: Warp) -> Shaded {
  let unit = pixelsPerUnit();
  let px = 1.0 / unit;
  let q = w.q - u.period * floor(w.q / u.period);
  let bins = u32(u.binsPerSide);
  let bin = min(vec2u(q / u.binSize), vec2u(bins - 1u));
  let range = ranges[bin.y * bins + bin.x];
  let lineWidth = max(u.line, px);
  let band = 3.0 * lineWidth + 3.0 * px;
  // How far outside its outline a layer can show: a pixel sees REACH pixels across, and the layer
  // above bends its view of the one beneath by up to \`inter\` of its steepest bend.
  let reach = REACH * px + u.inter * u.refraction * (1.0 + u.refractionSpread) * STEEPEST;

  // The bubble the point is in: the one of least power, |q − c|² − r². Overlapping bubbles meet
  // on their radical axis, a straight wall, and a small bubble pressed against a big one is
  // flattened while the big one is barely dented. Also the three whose circles reach the point
  // (within a few pixels, however the noise stretches them) of least power, the owner among
  // them if it does, as any may reach across its wall into another; and the bubble floating
  // inside another that the point is nearest the middle of.
  var owner = NONE;
  var power = 1e9;
  let nobody = Seen(vec2f(1e3), 0.0, 0.0, false);
  var mine = nobody;
  var f0 = NONE;
  var f1 = NONE;
  var f2 = NONE;
  var p0 = 1e9;
  var p1 = 1e9;
  var p2 = 1e9;
  var floater = nobody;
  var floaterIn = -1e9;
  for (var k = 0u; k < range.y; k++) {
    let i = indices[range.x + k];
    let b = bubbleAt(i, w);
    let inside = b.radius - length(b.delta);
    if (b.inside) {
      if (inside > floaterIn) {
        floaterIn = inside;
        floater = b;
      }
      continue;
    }
    let pw = dot(b.delta, b.delta) - b.radius * b.radius;
    if (pw < power) {
      power = pw;
      owner = i;
      mine = b;
    }
    if (inside > -2.0 * reach && pw < p2) {
      if (pw < p1) {
        f2 = f1;
        p2 = p1;
        if (pw < p0) {
          f1 = f0;
          p1 = p0;
          f0 = i;
          p0 = pw;
        } else {
          f1 = i;
          p1 = pw;
        }
      } else {
        f2 = i;
        p2 = pw;
      }
    }
  }

  // Each as a layer: its circle cut by its walls. The owner's first, as it is nearly always the
  // only one.
  var stack = Stack(hidden(), hidden(), hidden(), hidden());
  if (owner != NONE) {
    stack.a = layerOf(owner, mine, power, w, px);
    for (var k = 0u; k < range.y; k++) {
      let i = indices[range.x + k];
      let b = bubbleAt(i, w);
      if (!b.inside) {
        stack.a = cut(stack.a, i, b, w);
      }
    }
  }
  // Then the others; most are cut away by their wall with the owner alone, and need no more.
  var o1 = f0;
  var q1 = p0;
  var o2 = f1;
  var q2 = p1;
  if (f0 == owner) {
    o1 = f1;
    q1 = p1;
    o2 = f2;
    q2 = p2;
  } else if (f1 == owner) {
    o2 = f2;
    q2 = p2;
  }
  stack.b = other(o1, q1, owner, mine, power, w, px, reach);
  stack.c = other(o2, q2, owner, mine, power, w, px, reach);
  if (stack.b.height != HIDDEN || stack.c.height != HIDDEN) {
    for (var k = 0u; k < range.y; k++) {
      let i = indices[range.x + k];
      if (i == owner) {
        continue;
      }
      let b = bubbleAt(i, w);
      if (!b.inside) {
        stack.b = cut(stack.b, i, b, w);
        stack.c = cut(stack.c, i, b, w);
      }
    }
  }
  // A bubble floating inside another: its own lens, over its host's (it keeps clear of the
  // others).
  if (floaterIn > -1e8) {
    let f = circle(floater, w);
    if (f.d > -REACH * px) {
      stack.d = Layer(
        NONE, floater.delta, floater.radius, 0.0, vec2f(0.0), f, f,
        max(min(u.rim, floater.radius), px), u.refraction, 2.0,
      );
    }
  }
  if (stack.a.edge.d <= -reach) {
    stack.a.height = HIDDEN;
  }
  if (stack.b.edge.d <= -reach) {
    stack.b.height = HIDDEN;
  }
  if (stack.c.edge.d <= -reach) {
    stack.c.height = HIDDEN;
  }
  if (stack.b.height != HIDDEN || stack.c.height != HIDDEN || stack.d.height != HIDDEN) {
    stack = sorted(stack);
  }
  var shown = 0u;
  shown += select(0u, 1u, stack.a.height != HIDDEN);
  shown += select(0u, 1u, stack.b.height != HIDDEN);
  shown += select(0u, 1u, stack.c.height != HIDDEN);
  shown += select(0u, 1u, stack.d.height != HIDDEN);

  // Seen from above, each layer bends the view of all beneath it: of the backdrop by all of its
  // bend, and of the layers between, which lie only a little below it, by \`inter\` of it, so their
  // outlines show through it, bent. Each layer either covers the point or not (or, along its
  // outline, partly), and what is seen beneath it differs as it does: so every way the layers
  // can cover it is weighed by how likely it is, of which near every point only one counts.
  var color = vec3f(0.0);
  var near = false;
  for (var covering = 0u; covering < (1u << shown); covering++) {
    var view = View(1.0, vec2f(0.0), vec2f(0.0), false);
    let la = through(stack.a, (covering & 1u) != 0u, &view, px, band);
    let lb = through(stack.b, (covering & 2u) != 0u, &view, px, band);
    let lc = through(stack.c, (covering & 4u) != 0u, &view, px, band);
    let ld = through(stack.d, (covering & 8u) != 0u, &view, px, band);
    near = near || view.near;
    if (view.weight < 1e-6) {
      continue;
    }
    // The backdrop, with the dark lines of the layers that cover it, the upper over the lower.
    let seen = lined(lined(lined(lined(
      backdrop(pos + view.bend * unit), ld, lineWidth), lc, lineWidth), lb, lineWidth), la,
      lineWidth);
    color += view.weight * seen;
  }
  return Shaded(color, near);
}

@fragment
fn fs(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let px = 1.0 / pixelsPerUnit();
  let world = u.view + (position.xy - 0.5 * u.resolution) * px;
  let w = warp(world - u.period * floor(world / u.period));
  // Away from outlines everything is smooth and one sample is the filtered colour; near them,
  // the filter's every tap.
  let centre = shade(position.xy, w);
  var color = centre.color;
  if (centre.near) {
    var taps = TAPS;
    color = vec3f(0.0);
    for (var k = 0u; k < ${TAPS.length}u; k++) {
      // Over a pixel the warp is as good as linear (a first-order step is off by a thousandth of
      // a pixel), so the taps step it rather than evaluate the noise again.
      let o = FILTER_SPREAD * taps[k];
      let shift = (w.dx * o.x + w.dy * o.y) * px;
      let tap = Warp(w.q + shift, w.moved + shift - o * px, w.dx, w.dy);
      color += shade(position.xy + o, tap).color;
    }
    color /= ${TAPS.length}.0;
  }
  if (u.grain > 0.0) {
    var lab = linearToOklab(color);
    lab.x += u.grain * GRAIN * grainAt(position.xy);
    color = oklabToLinear(lab);
  }
  let rgb = linearToSrgb(clamp(color, vec3f(0.0), vec3f(1.0))) + dither(position.xy) / 255.0;
  return vec4f(rgb, 1.0);
}
`;

const STOP_KEYS = Array.from(
  { length: MAX_STOPS },
  (_, i) => `stop${i}` as const,
);
type StopKey = (typeof STOP_KEYS)[number];

// sRGB (0–1) to Oklab (Björn Ottosson).
const toOklab = ([r, g, b]: RGBA): [number, number, number] => {
  const lin = (c: number) =>
    c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  const [lr, lg, lb] = [lin(r), lin(g), lin(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};

/** Draws the glass bubbles into any target; one instance per device. */
export class GlassBubbles implements ShaderRenderer<GlassBubblesSettings> {
  readonly #device: GPUDevice;
  readonly #uniforms: UniformBuffer<typeof PARAM_FIELDS>;
  readonly #pass: FullscreenPass;
  readonly #layout: GPUBindGroupLayout;
  // Where every bubble is this frame, from how each moves (see COMPUTE).
  readonly #place: ComputeKernel;
  readonly #placeLayout: GPUBindGroupLayout;
  #bindGroup: GPUBindGroup | null = null;
  #placeGroup: GPUBindGroup | null = null;
  #storage: GPUBuffer[] = [];
  #count = 0;
  // The browser parses each stop's colour (any CSS colour) into a probe's computed style.
  readonly #probes = new ColorProbes(STOP_KEYS);
  #settings: GlassBubblesSettings | null = null;
  #bubbles: Bubble[] = [];
  #packed = "";
  #binned = "";

  constructor(device: GPUDevice) {
    const label = "glass bubbles";
    this.#device = device;
    const storage = { type: "read-only-storage" } as const;
    this.#layout = device.createBindGroupLayout({
      label,
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: storage },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: storage },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, buffer: storage },
      ],
    });
    this.#uniforms = new UniformBuffer(device, Params, label);
    this.#uniforms.set({
      period: PERIOD,
      binSize: BIN_SIZE,
      binsPerSide: BINS_PER_SIDE,
      view: [PERIOD / 2, PERIOD / 2],
    });
    this.#pass = new FullscreenPass(device, {
      label,
      code: FRAGMENT,
      bindGroupLayouts: [this.#layout],
    });
    this.#placeLayout = device.createBindGroupLayout({
      label: `${label} placing`,
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: storage },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
      ],
    });
    this.#place = new ComputeKernel(device, {
      label: `${label} placing`,
      code: COMPUTE,
      bindGroupLayouts: [this.#placeLayout],
    });
  }

  update(settings: GlassBubblesSettings) {
    this.#settings = settings;
    const {
      scale,
      size,
      fill,
      seed,
      drift,
      noise,
      noiseScale,
      refraction,
      rim,
      smoothing,
      refractionSpread,
      interRefraction,
      gapMin,
      gapMax,
      line,
      outline,
      grain,
    } = settings;

    // Lay the bubbles out again only when their layout changes, and bin them again only when
    // what a bin must reach does.
    const packed = JSON.stringify([size, fill, seed]);
    if (packed !== this.#packed) {
      this.#bubbles = packBubbles({ size, fill, seed });
      this.#packed = packed;
      this.#binned = "";
    }
    // A bin must hold every bubble whose walls can shape a lens there: within two rims of its
    // outline (which water, or an overlap, may move by as much as the gap's range reaches either
    // way), or for a small bubble, whose walls cut no deeper than it is wide, within a few of its
    // radii, and further by as much as the noise can stretch it, since it is spared most of that.
    const gap = Math.max(Math.abs(gapMin), Math.abs(gapMax));
    const stretch = Math.max(noise, 0) * NOISE_STRETCH;
    const binned = JSON.stringify([this.#packed, drift, rim, gap, line, stretch]);
    if (binned !== this.#binned) {
      this.#upload(
        binBubbles(
          this.#bubbles,
          drift,
          (b) => gap + line + Math.min(2 * rim, 5 * b.r + 2 * gap) + (b.big ? 0 : stretch * b.r),
        ),
      );
      this.#binned = binned;
    }

    // A whole number of noise cells across the world, so it wraps with it.
    const noiseCells = Math.max(1, Math.round(PERIOD / Math.max(noiseScale, 1e-3)));
    this.#uniforms.set({
      scale,
      refraction,
      rim,
      smoothing: Math.min(Math.max(smoothing, 0), 1),
      refractionSpread: Math.min(Math.max(refractionSpread, 0), 1),
      inter: Math.max(interRefraction, 0) * INTER_DEPTH,
      noiseCells,
      noiseAmp: Math.max(noise, 0) * NOISE_AMP * (PERIOD / noiseCells),
      seed: Math.abs(Math.round(seed)) % 65536,
      gapMin,
      gapMax,
      line,
      outline,
      grain: Math.max(grain, 0),
    });
    this.#probes.set(
      Object.fromEntries(
        STOP_KEYS.map((key, i) => [key, settings.stops[i]?.color ?? "transparent"]),
      ) as Record<StopKey, string>,
    );
  }

  #upload({ bubbles, ranges, indices }: ReturnType<typeof binBubbles>) {
    for (const buffer of this.#storage) buffer.destroy();
    this.#count = bubbles.length / 8;
    // How each bubble moves; where each is this frame, which the compute pass writes (one vec4
    // each); and the bins. Storage bindings can't be empty.
    const [motion, placed, bins, binned] = [
      bubbles,
      new Float32Array(Math.max(this.#count * 4, 4)),
      ranges,
      indices,
    ].map((data, i) => {
      const buffer = this.#device.createBuffer({
        label: `glass bubbles ${["motion", "bubbles", "bins", "indices"][i]}`,
        size: Math.max(data.byteLength, 16),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.#device.queue.writeBuffer(buffer, 0, data);
      return buffer;
    });
    this.#storage = [motion, placed, bins, binned];
    const uniforms = { binding: 0, resource: { buffer: this.#uniforms.buffer } };
    this.#placeGroup = this.#device.createBindGroup({
      label: "glass bubbles placing",
      layout: this.#placeLayout,
      entries: [
        uniforms,
        { binding: 1, resource: { buffer: motion } },
        { binding: 2, resource: { buffer: placed } },
      ],
    });
    this.#bindGroup = this.#device.createBindGroup({
      label: "glass bubbles",
      layout: this.#layout,
      entries: [
        uniforms,
        ...[placed, bins, binned].map((buffer, i) => ({ binding: i + 1, resource: { buffer } })),
      ],
    });
  }

  /**
   * The stops as the shader gets them, sorted, with their colours as the browser parsed them;
   * null while any of them is invalid. Read every frame, to follow CSS variables.
   */
  #stops() {
    const stops = this.#settings?.stops.slice(0, MAX_STOPS) ?? [];
    const colors = this.#probes.read();
    const parsed = stops.map((stop, i) => ({
      color: colors[STOP_KEYS[i]],
      position: Math.min(Math.max(stop.position / 100, 0), 1),
    }));
    if (parsed.length === 0 || parsed.some((s) => !s.color)) return null;
    return (parsed as { color: RGBA; position: number }[]).sort(
      (a, b) => a.position - b.position,
    );
  }

  draw(encoder: GPUCommandEncoder, target: Target, phase: number) {
    const stops = this.#stops();
    const settings = this.#settings;
    if (!stops || !settings || !this.#bindGroup || !this.#placeGroup) {
      clearTarget(encoder, target);
      return false;
    }
    const { width, height } = target;
    const lab = Object.fromEntries(
      STOP_KEYS.map((key, i) => {
        const stop = stops[Math.min(i, stops.length - 1)];
        return [key, [...toOklab(stop.color), stop.position]];
      }),
    ) as Record<StopKey, number[]>;

    let gradientOrigin: [number, number];
    let gradientAxis: [number, number];
    if (settings.gradient === "radial") {
      gradientOrigin = [(settings.centerX / 100) * width, (settings.centerY / 100) * height];
      const radius = (Math.max(settings.radius, 0.1) / 100) * Math.min(width, height);
      gradientAxis = [1 / radius, 0];
    } else {
      // As CSS's linear-gradient(): 0° points up, 90° right, and the gradient runs between the
      // corners it points from and to.
      const angle = (settings.angle * Math.PI) / 180;
      const [dx, dy] = [Math.sin(angle), -Math.cos(angle)];
      const length = Math.abs(width * dx) + Math.abs(height * dy);
      gradientOrigin = [width / 2, height / 2];
      gradientAxis = [dx / length, dy / length];
    }

    this.#uniforms.set({
      ...lab,
      radial: settings.gradient === "radial" ? 1 : 0,
      gradientOrigin,
      gradientAxis,
      resolution: [width, height],
      // The grain's size is given for a frame 1080 pixels on its shorter side, so a larger
      // frame has the same grain, only sharper.
      grainSize: (Math.max(settings.grainSize, 0) * Math.min(width, height)) / 1080,
      // Wrapped, so phase 1 draws exactly what phase 0 does.
      time: phase - Math.floor(phase),
    });
    this.#uniforms.upload();

    // Where every bubble is, once a frame rather than for every bubble a pixel looks at.
    this.#place.dispatch(
      encoder,
      [this.#placeGroup],
      linearWorkgroups(this.#device, this.#count, 64),
    );
    this.#pass.draw(encoder, target, [this.#bindGroup]);
    return true;
  }

  /** The stops as the shader got them: sorted, with the browser's parse of each colour. */
  resolved() {
    return { stops: this.#stops(), bubbles: this.#bubbles.length };
  }

  destroy() {
    this.#uniforms.destroy();
    for (const buffer of this.#storage) buffer.destroy();
    this.#probes.remove();
  }
}
