// Glass bubbles: its WGSL and renderer, drawn with src/gpu. ./index.ts makes it one of the page's
// shaders.
//
// Clear oil drops floating on water over a lit backdrop, the backdrop being the settings' gradient.
// The drops have no colour of their own: everything in them is the backdrop, seen through them.
// - ./pack.ts lays the drops out; the shader finds which one a pixel is in (the one of least
//   power, so drops that overlap meet on a flat wall, as pressed drops do) and how far it is
//   from that drop's outline.
// - Smooth noise bends the space the drops are found in, so their outlines aren't perfect
//   circles: big drops wobble, small ones (smaller than the noise) stay nearly round.
// - A drop is a lens. A big one is a flat pancake with a curved rim `rim` wide: its middle shows
//   the backdrop as it is, and its rim bends the view inwards, so a top edge shows what lies
//   below it and a bottom edge what lies above. A small one is all rim, a dome, and shows the
//   backdrop upside down. With `smoothing` the rim's curvature eases in and out (a squircle's
//   corner rather than a circle's), so neither where it starts nor where it ends shows as a line.
// - Where the oil meets the water the light is bent away: a thin dark line on the outline.
//   Just outside it, the water's meniscus gathers light: a bright fringe, which fills the narrow
//   gaps between pressed drops.
// - Every blend is Gaussian: the pixel filter (taps spread as a Gaussian wherever an outline is
//   near; elsewhere everything is smooth, the rims included), the edges' coverage and the
//   rounding where walls meet.
// Each drop orbits its place a whole number of times per cycle, so every frame is a function of
// the phase alone and the cycle's last frame leads straight back into its first.
import {
  clearTarget,
  defineStruct,
  FullscreenPass,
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
  // Lengths are in world units: the big bubbles' spacing.
  period: "f32",
  binSize: "f32",
  binsPerSide: "f32",
  refraction: "f32",
  rim: "f32",
  /** 0: the rim is a circular arc; 1: its curvature eases in and out. */
  smoothing: "f32",
  /** The noise's cells across the period (a whole number, so it wraps with the world), and how
   * far it moves the drops' outlines at most, in world units. */
  noiseCells: "f32",
  noiseAmp: "f32",
  seed: "f32",
  gap: "f32",
  line: "f32",
  outline: "f32",
  glow: "f32",
  glowWidth: "f32",
} as const;

const Params = defineStruct("Params", PARAM_FIELDS);

// The fringe fades over this many glowWidths; bins reach this far past each bubble's outline.
const GLOW_REACH = 5;

// The noise moves outlines by up to this many of its cells' widths at a noise of 1: as much as it
// can without folding space over, which would tear the outlines.
const NOISE_AMP = 0.15;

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

const FRAGMENT = /* wgsl */ `
${Params.wgsl}
@group(0) @binding(0) var<uniform> u: Params;
// Per bubble: (x, y, radius, 0), where it is this frame.
@group(0) @binding(1) var<storage, read> bubbles: array<vec4f>;
// Per bin: where its bubbles start in \`indices\`, and how many there are.
@group(0) @binding(2) var<storage, read> ranges: array<vec2u>;
@group(0) @binding(3) var<storage, read> indices: array<u32>;

const TAU = 6.28318530718;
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

struct Seen {
  // From the pixel to the bubble's centre, the short way round the world.
  delta: vec2f,
  radius: f32,
}

// Bubble i, as seen from p.
fn bubbleAt(i: u32, p: vec2f) -> Seen {
  let b = bubbles[i];
  var delta = b.xy - p;
  delta -= u.period * round(delta / u.period);
  return Seen(delta, b.z);
}

// A distance inside a shape, and its gradient (which points further in).
struct Inside {
  d: f32,
  g: vec2f,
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
// bends their outlines. Also how that stretches lengths: its Jacobian, by columns.
struct Warp {
  q: vec2f,
  dx: vec2f,
  dy: vec2f,
}

fn warp(p: vec2f) -> Warp {
  if (u.noiseAmp <= 0.0) {
    return Warp(p, vec2f(1.0, 0.0), vec2f(0.0, 1.0));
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
  return Warp(p + moved, dx, dy);
}

// A distance and gradient found in the warped space, as lengths in the world.
fn unwarp(x: Inside, w: Warp) -> Inside {
  let g = vec2f(dot(w.dx, x.g), dot(w.dy, x.g));
  let after = length(g);
  if (after < 1e-6) {
    return x;
  }
  let ratio = length(x.g) / after;
  return Inside(x.d * ratio, g * ratio);
}

// Interleaved gradient noise (Jimenez): spreads the last bit of 8-bit output so the gradients
// don't band.
fn dither(px: vec2f) -> f32 {
  return fract(52.9829189 * fract(dot(px, vec2f(0.06711056, 0.00583715)))) - 0.5;
}

// The colour at a point of the frame (in pixels), and whether an outline is near enough that the
// pixel filter needs all its taps there. A rim needs none: however hard it bends the backdrop, it
// stays smooth.
struct Shaded {
  color: vec3f,
  near: bool,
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

  // The bubble the point is in: the one of least power, |q − c|² − r². Overlapping bubbles meet
  // on their radical axis, a straight wall, and a small bubble pressed against a big one is
  // flattened while the big one is barely dented. Also the nearest outline, seen from outside.
  var owner = NONE;
  var power = 1e9;
  var mine = Seen(vec2f(1e3), 0.0);
  var nearest = Inside(-1e9, vec2f(0.0));
  for (var k = 0u; k < range.y; k++) {
    let i = indices[range.x + k];
    let b = bubbleAt(i, q);
    let pw = dot(b.delta, b.delta) - b.radius * b.radius;
    if (pw < power) {
      power = pw;
      owner = i;
      mine = b;
    }
    let toCentre = length(b.delta);
    if (b.radius - toCentre > nearest.d) {
      nearest = Inside(b.radius - toCentre, b.delta / max(toCentre, 1e-6));
    }
  }

  let here = backdrop(pos);
  var drop = here;
  // How far in from its bubble's outline the point is (negative outside); \`shape\` is the same
  // with rounder corners, for the lens.
  var outline = nearest;
  var shape = nearest;
  var rim = max(u.rim, px);
  if (owner != NONE) {
    let radius = mine.radius;
    let toCentre = length(mine.delta);
    // The rim's width: all of a small bubble, which makes it a dome.
    rim = max(min(u.rim, radius), px);
    shape = Inside(radius - toCentre, mine.delta / max(toCentre, 1e-6));
    var edge = shape;
    for (var k = 0u; k < range.y; k++) {
      let i = indices[range.x + k];
      if (i == owner) {
        continue;
      }
      let b = bubbleAt(i, q);
      let between = mine.delta - b.delta;
      let apart = length(between);
      if (apart < 1e-6) {
        continue;
      }
      // The wall shared with bubble i, less this bubble's share of the water between them: the
      // smaller bubble gives way, so a big one keeps its round outline beside a small one.
      let share = u.gap * b.radius / (radius + b.radius);
      let wall = Inside(
        (dot(b.delta, b.delta) - b.radius * b.radius - power) / (2.0 * apart) - share,
        between / apart,
      );
      // How deep the wall cuts into this bubble's circle. One that misses it is no wall at all,
      // and a shallow cut gets corners only as round as it is deep, so it doesn't pull in the
      // outline beside it.
      let depth = radius - ((apart * apart - b.radius * b.radius + radius * radius) / (2.0 * apart)
        - share);
      if (depth <= 0.0) {
        continue;
      }
      edge = smin(edge, wall, ROUNDING * min(0.3 * rim, depth));
      shape = smin(shape, wall, ROUNDING * min(rim, 2.0 * depth));
    }
    // Outside every bubble, the nearest outline may be another's.
    if (power < 0.0) {
      outline = edge;
    }
  }
  outline = unwarp(outline, w);
  shape = unwarp(shape, w);

  let lineWidth = max(u.line, px);
  if (owner != NONE && outline.d > -4.0 * px) {
    // The lens: flat inside the rim, then curving down to the outline. The sine of its slope
    // runs from 0 to the contact angle's across the rim: evenly for a circular arc, or eased in
    // and out (smootherstep) for a squircle's corner, which has no visible start or end. The
    // slope bends the view inwards; where walls meet (and so the gradient fades) it flattens.
    let t = 1.0 - clamp(shape.d / rim, 0.0, 1.0);
    let eased = t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
    let s = mix(t, eased, u.smoothing) * CONTACT_SIN;
    let slope = s / sqrt(1.0 - s * s);
    drop = backdrop(pos + u.refraction * slope * shape.g * unit);

    // The dark line on the outline, deeper and more saturated than what it darkens: a
    // half-Gaussian, at full strength on the outline and fading inwards.
    let along = max(outline.d, 0.0) / lineWidth;
    let dark = exp(-along * along);
    drop = mix(drop, drop * drop * 0.12, clamp(u.outline * dark, 0.0, 1.0));
  }

  // The meniscus' bright fringe just outside every outline, and the gaps between pressed drops.
  let away = max(-outline.d, 0.0);
  let fringe = u.glow * exp(-away / max(u.glowWidth, px));
  let water = here * (1.0 + 1.5 * fringe) + 0.02 * fringe;
  let color = mix(water, drop, normalCdf(outline.d / (EDGE_BLUR * px)));

  let near = outline.d > -4.0 * px && outline.d < 3.0 * lineWidth + 3.0 * px;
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
      let q = w.q + (w.dx * o.x + w.dy * o.y) * px;
      color += shade(position.xy + o, Warp(q, w.dx, w.dy)).color;
    }
    color /= ${TAPS.length}.0;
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
  #bindGroup: GPUBindGroup | null = null;
  #storage: GPUBuffer[] = [];
  // Per bubble, two vec4s: (x, y, radius, orbit radius) at rest, and (orbit phase, turns, 0, 0);
  // and where each is this frame, (x, y, radius, 0), which the shader reads.
  #motion = new Float32Array(0);
  #centres = new Float32Array(4);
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
      gap,
      line,
      outline,
      glow,
      glowWidth,
    } = settings;

    // Lay the bubbles out again only when their layout changes, and bin them again only when
    // what a bin must reach does.
    const packed = JSON.stringify([size, fill, seed]);
    if (packed !== this.#packed) {
      this.#bubbles = packBubbles({ size, fill, seed });
      this.#packed = packed;
      this.#binned = "";
    }
    // A bin must hold every bubble whose fringe can reach it, or whose walls can shape a lens
    // there: within two rims of its outline, or for a small bubble, whose walls cut no deeper
    // than it is wide, within a few of its radii.
    const margin = GLOW_REACH * glowWidth + gap + line;
    const binned = JSON.stringify([this.#packed, drift, rim, gap, margin]);
    if (binned !== this.#binned) {
      this.#upload(
        binBubbles(this.#bubbles, drift, (r) => margin + Math.min(2 * rim, 5 * r + 2 * gap)),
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
      noiseCells,
      noiseAmp: Math.max(noise, 0) * NOISE_AMP * (PERIOD / noiseCells),
      seed: Math.abs(Math.round(seed)) % 65536,
      gap,
      line,
      outline,
      glow,
      glowWidth,
    });
    this.#probes.set(
      Object.fromEntries(
        STOP_KEYS.map((key, i) => [key, settings.stops[i]?.color ?? "transparent"]),
      ) as Record<StopKey, string>,
    );
  }

  #upload({ bubbles, ranges, indices }: ReturnType<typeof binBubbles>) {
    for (const buffer of this.#storage) buffer.destroy();
    this.#motion = bubbles;
    // Storage bindings can't be empty.
    this.#centres = new Float32Array(Math.max(bubbles.length / 2, 4));
    this.#storage = [this.#centres, ranges, indices].map((data, i) => {
      const buffer = this.#device.createBuffer({
        label: `glass bubbles ${["bubbles", "bins", "indices"][i]}`,
        size: Math.max(data.byteLength, 16),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.#device.queue.writeBuffer(buffer, 0, data);
      return buffer;
    });
    this.#bindGroup = this.#device.createBindGroup({
      label: "glass bubbles",
      layout: this.#layout,
      entries: [
        { binding: 0, resource: { buffer: this.#uniforms.buffer } },
        ...this.#storage.map((buffer, i) => ({ binding: i + 1, resource: { buffer } })),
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
    if (!stops || !settings || !this.#bindGroup) {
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
    });
    this.#uniforms.upload();

    // Where every bubble is: each orbits its place a whole number of times a cycle. Once a frame
    // here rather than for every bubble a pixel looks at. The phase is wrapped, so phase 1 draws
    // exactly what phase 0 does.
    const time = phase - Math.floor(phase);
    const motion = this.#motion;
    const centres = this.#centres;
    for (let i = 0, j = 0; i < motion.length; i += 8, j += 4) {
      const angle = 2 * Math.PI * (motion[i + 4] + motion[i + 5] * time);
      centres[j] = motion[i] + motion[i + 3] * Math.cos(angle);
      centres[j + 1] = motion[i + 1] + motion[i + 3] * Math.sin(angle);
      centres[j + 2] = motion[i + 2];
    }
    this.#device.queue.writeBuffer(this.#storage[0], 0, centres);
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
