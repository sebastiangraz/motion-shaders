// Chromatography: its WGSL and renderer, drawn with src/gpu. ./index.ts makes it one of the page's
// shaders.
//
// Pigment carried through very wet paper by the water it was dropped in, as in paper
// chromatography: a drop lands and blooms out round (sphere), or a front climbs from one edge of
// the frame (linear).
// - The paper is uneven: some of it wicks faster than the rest. A fixed field over the frame says
//   how much further than straight the water must go to reach each point (lobes, a ragged edge
//   and streaks where fibres channel it), and the front is where that distance equals how far
//   the water has got. So the outline's shape comes from the paper and grows out of it as the
//   front advances; nothing in the field moves.
// - The front advances as capillary flow through paper does (Washburn): its distance goes as
//   time^spread, fast at first and ever slower at 0.5.
// - Behind the front the pigments have separated into bands: the stops' colours, from the centre
//   to the front, each a share of the distance travelled. Smooth noise makes the bands stray.
// - Pigment absorbs light (Beer–Lambert): each stop's colour is what it leaves of white light on
//   white paper, its absorbance the log of that, and pigments in the same place add their
//   absorbances. Pigment piles up where the water stops, so absorbance rises sharply at the front:
//   a dark tide line, each colour darkening to its own deep shade (orange to brown, blue to navy).
// - With separation, the pigments absorbing red, green and blue travel at slightly different
//   rates, so the bands and the tide line split into colours.
// - Paint wicks along the paper's fibres (feathering), so the bands' boundaries fray into hairs
//   that run with the flow and a tangle of short fibres at every angle. The water's front frays
//   too, mostly outwards and along the hairs, and its tide line follows it only loosely.
// - The paper has a tooth, lit from the top left, and pigment settles in its hollows.
// Each cycle a new drop lands where the last did, while the last bloom fades and, where the new
// one spreads, is washed out. A bloom's every frame is a function of its age alone, and the
// newest at the cycle's end is the last at its start, so the cycle loops seamlessly.
import {
  clearTarget,
  defineStruct,
  FullscreenPass,
  UniformBuffer,
  type Target,
} from "../../gpu/index.ts";
import { ColorProbes, type RGBA } from "../colors.ts";
import type { ShaderRenderer } from "../types.ts";
import type { ChromatographySettings } from "./index.ts";

/** The most pigment stops. */
export const MAX_STOPS = 6;

// Lengths are in shorter sides of the frame, from its centre, y down.
const PARAM_FIELDS = {
  resolution: "vec2f",
  /** Sphere: where the drop lands. Linear: a point on the line the front starts from. */
  origin: "vec2f",
  /** Linear: the direction the front travels. */
  axis: "vec2f",
  linear: "f32",
  /** How far the front has travelled at the end of its first cycle. */
  reach: "f32",
  // Each stop's absorbance (red, green, blue) and its position from the centre to the front
  // (0–1), in order; stops past the last repeat it.
  stop0: "vec4f",
  stop1: "vec4f",
  stop2: "vec4f",
  stop3: "vec4f",
  stop4: "vec4f",
  stop5: "vec4f",
  /** The paper, linear sRGB. */
  paper: "vec3f",
  /** How far through its cycle the animation is, 0–1. */
  time: "f32",
  /** How fast the pigments absorbing red, green and blue travel, as shares of the water's speed. */
  lag: "vec3f",
  spread: "f32",
  fade: "f32",
  wash: "f32",
  wobble: "f32",
  wobbleScale: "f32",
  roughness: "f32",
  bleed: "f32",
  bleedScale: "f32",
  streaks: "f32",
  /** Feathering's strength, the width of a fibre, and (sphere) how many fibres' widths go round
   * the circle the bloom reaches, a whole number so they meet up. */
  feather: "f32",
  featherSize: "f32",
  featherCells: "f32",
  edge: "f32",
  edgeWidth: "f32",
  texture: "f32",
  /** The paper's tooth: features per shorter side. */
  textureFreq: "f32",
  granulation: "f32",
  seed: "f32",
} as const;

const Params = defineStruct("Params", PARAM_FIELDS);

// How far the pigments absorbing red, green and blue lag behind each other at a separation of
// ±1: the slowest travels this much less far than the fastest.
const SEPARATION = 0.5;
// The least absorbance a stop's colour stands for is that of 0.1% of the light.
const MIN_LEFT = 1e-3;

const FRAGMENT = /* wgsl */ `
${Params.wgsl}
@group(0) @binding(0) var<uniform> u: Params;

const TAU = 6.28318530718;
// Each octave of noise turns by this much, so no two line up.
const TURN = mat2x2f(0.8, 0.6, -0.6, 0.8);
// Scales gradient noise, whose values stay within about ±0.7, to about ±1.
const NOISE_NORM = 1.4;

// How much the lobes change with where a point is, besides the way round or across it lies.
const LOBE_DRIFT = 0.5;
// A climbing front starts below the frame by this many times the furthest its unevenness reaches.
const LEAD_MARGIN = 1.1;
// The ragged edge: its finest features' frequency (per shorter side), and how far it moves the
// outline at a roughness of 1, as a share of the distance travelled.
const RAGGED_FREQ = 28.0;
const RAGGED = 0.05;
// Streaks: their frequency round a drop (on a circle of this radius in the noise) and across a
// climbing front (per shorter side), and at a strength of 1, how far they push the outline and
// the bands out (shares of the distance travelled) and how much more pigment they carry.
const STREAK_ROUND = 11.0;
const STREAK_CENTRE = 0.15;
const STREAK_ACROSS = 24.0;
const STREAK_OUTLINE = 0.012;
const STREAK_BANDS = 0.05;
const STREAK_DENSITY = 0.35;
// Feathering, paint wicking along the paper's fibres so the bands' boundaries fray:
// - hairs that run with the flow, this many fibres' widths long, wavering sideways by up to
//   FEATHER_WAVER fibres over features FEATHER_WAVER_SCALE fibres across, and faded out where a
//   hair round a drop's centre would be narrower than FEATHER_MIN_PX pixels;
// - a tangle of fibres at every angle, ridges of noise with features FEATHER_TANGLE_SCALE fibres
//   across, stretched FEATHER_FIBRE times along their length and thinned to lines by the power
//   FEATHER_TANGLE_SHARP, and bent by up to FEATHER_BEND of the tangle's features by noise
//   1 / FEATHER_BEND_SCALE of them across, weighed against the hairs; FEATHER_TANGLE_MEAN is a
//   layer's mean (found numerically), taken off so the tangle frays the bands without moving them;
// - at a feathering of 1, how far it carries the bands, in fibres' widths, and how much more or
//   less pigment the fibres hold.
const FEATHER_HAIR = 6.0;
const FEATHER_WAVER = 1.5;
const FEATHER_WAVER_SCALE = 10.0;
const FEATHER_MIN_PX = 1.5;
const FEATHER_TANGLE_SCALE = 3.0;
const FEATHER_FIBRE = 3.0;
const FEATHER_BEND = 1.2;
const FEATHER_BEND_SCALE = 0.35;
const FEATHER_TANGLE_SHARP = 6.0;
const FEATHER_TANGLE_MEAN = 0.316;
const FEATHER_TANGLE = 0.5;
const FEATHER_REACH = 10.0;
// The water's front frays as fully as the bands once a bloom has reached this far (shorter sides),
// and where the fibres hold the paint back, it holds back only this share as much.
const FEATHER_GROW = 0.1;
const FEATHER_INWARD = 0.25;
// How much the tangle frays the front, against FEATHER_TANGLE for the bands.
const FEATHER_FRONT_TANGLE = 0.15;
const FEATHER_DENSITY = 0.1;
// The tide line: at an edge of 1, how many times the pigment's absorbance it adds at the front,
// falling away inwards over the edge's width, and a broader rise in the last band, over
// EDGE_BAND_WIDTH times that; the grey absorbance the piled-up pigment adds, so that even pale
// colours darken; its least width, in pixels; and the age (in cycles) by which it has built up.
const EDGE_SETTLE = 0.6;
const EDGE_LINE = 5.0;
const EDGE_BAND = 0.6;
const EDGE_BAND_WIDTH = 8.0;
const EDGE_NEUTRAL = 0.5;
const EDGE_MIN_PX = 1.2;
// How much of the front's fraying the tide line follows, and how many times faster it falls away
// outside it than inside.
const EDGE_FRAY = 0.3;
const EDGE_OUTSIDE = 3.0;
// Where the newest bloom has spread, it washes out the last over this share of its own reach.
const WASH_SOFT = 0.08;
// The last bloom's bands fade in this share of the time its tide line takes, so for a while a
// faint ring is all that is left of it.
const BANDS_FADE = 0.5;
// The paper: how much its relief lightens and darkens it at a texture of 1, how much pigment
// settles in its hollows at a granulation of 1, and its formation, a faint cloudiness.
const RELIEF = 0.09;
const GRANULATION = 0.8;
const CLOUD_FREQ = 5.0;
const CLOUD = 0.02;
// Towards the light, in pixels (y down): the top left.
const TO_LIGHT = vec2f(-0.7071068, -0.7071068);

fn hash(x: u32) -> u32 {
  var h = x * 747796405u + 2891336453u;
  h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
  return (h >> 22u) ^ h;
}

// A unit gradient at a corner of the noise's lattice.
fn lattice(c: vec2i, seed: u32) -> vec2f {
  let a = f32(hash(bitcast<u32>(c.x) ^ hash(bitcast<u32>(c.y) + seed))) * (TAU / 4294967296.0);
  return vec2f(cos(a), sin(a));
}

// Gradient noise (quintic) and its gradient: (value, d/dx, d/dy).
fn noised(p: vec2f, seed: u32) -> vec3f {
  let c = vec2i(floor(p));
  let f = p - floor(p);
  let s = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let ds = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  let ga = lattice(c, seed);
  let gb = lattice(c + vec2i(1, 0), seed);
  let gc = lattice(c + vec2i(0, 1), seed);
  let gd = lattice(c + vec2i(1, 1), seed);
  let va = dot(ga, f);
  let vb = dot(gb, f - vec2f(1.0, 0.0));
  let vc = dot(gc, f - vec2f(0.0, 1.0));
  let vd = dot(gd, f - vec2f(1.0, 1.0));
  let k = va - vb - vc + vd;
  return vec3f(
    va + s.x * (vb - va) + s.y * (vc - va) + s.x * s.y * k,
    ga + s.x * (gb - ga) + s.y * (gc - ga) + s.x * s.y * (ga - gb - gc + gd)
      + ds * (s.yx * k + vec2f(vb, vc) - va),
  );
}

// Gradient noise (quintic) whose lattice repeats every \`period\` cells along x (none at 0), so it
// can go round a circle.
fn noiseAround(p: vec2f, period: i32, seed: u32) -> f32 {
  let c = vec2i(floor(p));
  let f = p - floor(p);
  let s = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let n = max(period, 1);
  let x0 = select(c.x, ((c.x % n) + n) % n, period > 0);
  let x1 = select(c.x + 1, ((c.x + 1) % n + n) % n, period > 0);
  let va = dot(lattice(vec2i(x0, c.y), seed), f);
  let vb = dot(lattice(vec2i(x1, c.y), seed), f - vec2f(1.0, 0.0));
  let vc = dot(lattice(vec2i(x0, c.y + 1), seed), f - vec2f(0.0, 1.0));
  let vd = dot(lattice(vec2i(x1, c.y + 1), seed), f - vec2f(1.0, 1.0));
  return mix(mix(va, vb, s.x), mix(vc, vd, s.x), s.y);
}

// Octaves of noise, the first at p's own frequency, each half as strong as the last; about ±1.
fn fbm(p: vec2f, octaves: u32, seed: u32) -> f32 {
  var sum = 0.0;
  var amp = 1.0;
  var q = p;
  for (var k = 0u; k < octaves; k++) {
    sum += amp * noised(q, seed + k).x;
    q = TURN * q * 2.0 + vec2f(13.7, 5.3);
    amp *= 0.5;
  }
  return sum * NOISE_NORM / (2.0 - 2.0 * amp);
}

// How much further than its band the paint has wicked along the paper's fibres here, about ±1
// (further where positive): along hairs that run with the flow, and along the tangle. \`way\` (round
// a drop), \`across\` (across a front) and \`straight\` say where the point lies in the flow; \`side\`
// is the frame's shorter side in pixels.
fn feathering(p: vec2f, way: vec2f, across: f32, straight: f32, linear: bool, side: f32,
    seed: u32) -> vec2f {
  let fibre = u.featherSize;
  // Hairs: noise stretched along the flow, wavering sideways. Round a drop they are counted in
  // whole fibres' widths, so the last meets the first, and they narrow towards its centre, where
  // they fade before they get finer than a pixel or so.
  let cells = u.featherCells;
  let waver = FEATHER_WAVER * fbm(p / (FEATHER_WAVER_SCALE * fibre), 2u, seed);
  let x = select(atan2(way.y, way.x) / TAU * cells, across / fibre, linear) + waver;
  let y = straight / (FEATHER_HAIR * fibre);
  let period = select(i32(cells), 0, linear);
  let hairPx = TAU * straight / max(cells, 1.0) * side;
  let hairs = (noiseAround(vec2f(x, y), period, seed + 2u)
    + 0.5 * noiseAround(vec2f(2.0 * x, 2.0 * y + 17.0), 2 * period, seed + 3u))
    * NOISE_NORM / 1.5
    * select(smoothstep(FEATHER_MIN_PX, 2.0 * FEATHER_MIN_PX, hairPx), 1.0, linear);
  // The tangle: paint runs along fibres lying every which way. Each layer is thin ridges of noise
  // stretched along one direction, so they come out as short fibres; three layers cross at about
  // 60°, and smooth noise bends them all, so none is quite straight.
  let q0 = p / (FEATHER_TANGLE_SCALE * fibre);
  let bendAt = FEATHER_BEND_SCALE * q0;
  let q = q0 + FEATHER_BEND * NOISE_NORM
    * vec2f(noised(bendAt, seed + 7u).x, noised(bendAt + vec2f(31.0, 17.0), seed + 8u).x);
  let tangle = fibresAlong(q, 0.4, seed + 4u) + fibresAlong(q, 1.45, seed + 5u)
    + fibresAlong(q, 2.5, seed + 6u) - 3.0 * FEATHER_TANGLE_MEAN;
  return vec2f(hairs, tangle);
}

// One layer of the tangle: ridges of noise stretched FEATHER_FIBRE times along \`angle\`, thinned
// to lines; 1 on a fibre, falling to 0 off it.
fn fibresAlong(q: vec2f, angle: f32, seed: u32) -> f32 {
  let c = cos(angle);
  let s = sin(angle);
  let r = vec2f(c * q.x + s * q.y, c * q.y - s * q.x);
  let ridge = max(1.0 - abs(NOISE_NORM * noised(vec2f(r.x / FEATHER_FIBRE, r.y), seed).x), 0.0);
  return pow(ridge, FEATHER_TANGLE_SHARP);
}

// The pigments' absorbance where each of red, green and blue is \`t\` of the way from the centre to
// its front: the stops' absorbances, each channel walked along them on its own.
fn stretch(acc: vec3f, a: vec4f, b: vec4f, t: vec3f) -> vec3f {
  let along = clamp((t - a.w) / max(b.w - a.w, 1e-6), vec3f(0.0), vec3f(1.0));
  return select(acc, mix(a.xyz, b.xyz, along), t > vec3f(a.w));
}

fn pigment(t: vec3f) -> vec3f {
  var acc = u.stop0.xyz;
  acc = stretch(acc, u.stop0, u.stop1, t);
  acc = stretch(acc, u.stop1, u.stop2, t);
  acc = stretch(acc, u.stop2, u.stop3, t);
  acc = stretch(acc, u.stop3, u.stop4, t);
  acc = stretch(acc, u.stop4, u.stop5, t);
  return acc;
}

struct Bloom {
  // The pigment's absorbance in the bands, and in the tide line.
  bands: vec3f,
  line: vec3f,
  // How far the water has soaked the paper here: 0 outside, 1 well inside.
  wet: f32,
}

// A bloom \`age\` cycles after its drop landed, at a point the water must go \`dist\` to reach,
// starting \`lead\` before the frame (a climbing front), where the bands stray by \`bands\` and the
// paint has wicked \`wicked\` further along the fibres (in the bands, and at the front); \`px\` is a
// pixel's width in \`dist\` and in the front's wicking.
fn bloom(age: f32, dist: f32, lead: f32, bands: f32, wicked: vec2f, px2: vec2f) -> Bloom {
  // How far the water has got, and how far in from its front the point is. The water wicks along
  // the fibres too, so its front frays as the bands do; but the fibres are as long as they are, so
  // a drop that has just landed, smaller than they reach, frays only as it grows past them.
  // Its edge is smoothed over a pixel of the frayed front; everything else is measured in pixels of
  // \`dist\`, as the fibres' steepness is only estimated over 2 × 2 pixels and would show as blocks.
  // The water runs out along fibres more than it holds back from them, so the front frays mostly
  // outwards.
  let reach = (u.reach + lead) * pow(max(age, 1e-6), u.spread);
  let frays = smoothstep(0.0, FEATHER_GROW, reach)
    * (max(wicked.y, 0.0) + FEATHER_INWARD * min(wicked.y, 0.0));
  let soaked = reach - (dist - frays);
  let px = px2.x;
  let wet = clamp(soaked / (px + smoothstep(0.0, FEATHER_GROW, reach) * px2.y) + 0.5, 0.0, 1.0);
  // How far each channel's pigment has got (the fastest keeps up with the water), and where the
  // point lies in its bands. A pigment that lags thins out on its way to the water's front, over
  // twice as far as it lags, so its edge is a soft gradient rather than a band of pure colour.
  let fronts = reach * u.lag;
  let lags = 2.0 * (reach - fronts);
  let cover = wet * clamp(soaked / max(lags, vec3f(1e-6)), vec3f(0.0), vec3f(1.0));
  // Feathering frays the bands, the paint inside them carried out along the fibres. The bands are
  // laid out from where the water comes into the frame.
  let banded = dist - wicked.x - lead;
  let pig = pigment(banded / max(fronts - lead, vec3f(1e-6)) + bands);
  // The tide line, where the water stops: no wider than a small bloom can hold, no narrower than
  // a pixel or so, and built up as the front slows, so a drop that has just landed has hardly any.
  // Every pigment piles up there, lagging or not. It runs along the front frayed only a little,
  // falling away inwards over its width and faster outwards, so the fibres that reach past it show
  // the outer band's colour rather than each being outlined.
  let width = max(min(u.edgeWidth, 0.2 * reach), EDGE_MIN_PX * px);
  let lined = reach - (dist - EDGE_FRAY * frays);
  let depth = select(lined, -EDGE_OUTSIDE * lined, lined < 0.0);
  let ring = u.edge * smoothstep(0.0, EDGE_SETTLE, age) * (EDGE_LINE * exp(-depth / width)
    + EDGE_BAND * exp(-depth / (EDGE_BAND_WIDTH * width)));
  let piled = pigment(vec3f(banded / max(reach - lead, 1e-6) + bands));
  return Bloom(
    cover * pig,
    wet * ring * (piled + EDGE_NEUTRAL),
    clamp(soaked / (WASH_SOFT * reach + px), 0.0, 1.0),
  );
}

struct Paper {
  // How the relief lights it, about 1.
  shade: f32,
  // Its height, about ±1.
  height: f32,
}

// The paper's tooth: two layers of bumps and a broader swell, and how the top-left light falls
// on their slopes.
fn paperAt(p: vec2f, seed: u32) -> Paper {
  let q = p * u.textureFreq;
  let a = noised(q, seed);
  let b = noised(TURN * q * 2.3 + vec2f(31.0, 17.0), seed + 1u);
  let c = noised(transpose(TURN) * q * 0.45 + vec2f(7.0, 53.0), seed + 2u);
  let height = (a.x + 0.5 * b.x + 0.7 * c.x) * NOISE_NORM / 2.2;
  // The height's gradient, per feature: each layer's, turned back and scaled by its frequency.
  let slope = a.yz + 0.5 * 2.3 * (transpose(TURN) * b.yz) + 0.7 * 0.45 * (TURN * c.yz);
  let lit = dot(slope, TO_LIGHT) * NOISE_NORM / 2.2;
  let cloud = CLOUD * fbm(p * CLOUD_FREQ, 2u, seed + 3u);
  return Paper(max(1.0 + u.texture * RELIEF * lit + cloud, 0.0), height);
}

fn linearToSrgb(c: vec3f) -> vec3f {
  let lo = c * 12.92;
  let hi = 1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3f(0.0031308), c));
}

// Interleaved gradient noise (Jimenez): spreads the last bit of 8-bit output so the gradients
// don't band.
fn dither(px: vec2f) -> f32 {
  return fract(52.9829189 * fract(dot(px, vec2f(0.06711056, 0.00583715)))) - 0.5;
}

@fragment
fn fs(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let side = min(u.resolution.x, u.resolution.y);
  let p = (position.xy - 0.5 * u.resolution) / side;
  let seed = u32(u.seed) * 16u;
  let linear = u.linear > 0.5;

  // How far straight from where the water comes in, and which way round a drop it lies (a unit
  // vector) or how far across a climbing front.
  let rel = p - u.origin;
  let round = length(rel);
  let straight = select(round, dot(rel, u.axis), linear);
  let way = rel / max(round, 1e-6);
  let across = dot(rel, vec2f(-u.axis.y, u.axis.x));
  let streakAt = select(STREAK_ROUND * way, vec2f(STREAK_ACROSS * across, 0.5), linear);
  // Round a drop the streaks fade towards its centre, where they would all meet.
  let streak = fbm(streakAt, 2u, seed + 4u)
    * select(smoothstep(0.0, STREAK_CENTRE, round), 1.0, linear);

  // How far the water must go through the uneven paper to get here. The lobes depend mostly on
  // the way round a drop (on a circle as big as the bloom gets) or the way across a front, so a
  // young bloom has the shape it grows into, and only partly on where the point is, so the shape
  // changes a little as it grows.
  let lobesAt = select(u.reach * way, vec2f(across, 0.0), linear) + LOBE_DRIFT * p;
  let lobes = fbm(lobesAt / u.wobbleScale, 3u, seed);
  let ragged = fbm(p * RAGGED_FREQ, 3u, seed + 8u);
  let uneven = 1.0 + u.wobble * lobes + u.roughness * RAGGED * ragged
    + u.streaks * STREAK_OUTLINE * streak;
  // Round a drop the unevenness grows with the distance travelled, so a young bloom is the shape
  // it grows into, only smaller; it grows past its smallest in a few frames. A climbing front
  // would come in flat that way and stay flat for long, so there it is as strong everywhere as
  // at the end of the front's reach, and the front starts \`lead\` below the frame, further than
  // the unevenness can reach either way: each front comes in as rough as the last, and none shows
  // the moment it starts.
  let lead = select(0.0, LEAD_MARGIN * u.reach
    * (u.wobble + u.roughness * RAGGED + u.streaks * STREAK_OUTLINE), linear);
  let dist = select(straight * max(uneven, 0.1), straight + lead + u.reach * (uneven - 1.0), linear);

  let bands = u.bleed * fbm(p / u.bleedScale, 3u, seed + 12u) + u.streaks * STREAK_BANDS * streak;
  // How far the paint has wicked along the fibres: in the bands, and at the water's front, which
  // the tangle's fibres at every angle would break into specks, so it frays mostly along hairs.
  let strands = u.feather * feathering(p, way, across, straight, linear, side, seed + 10u);
  let fibres = strands.x + FEATHER_TANGLE * strands.y;
  let wicked = FEATHER_REACH * u.featherSize
    * vec2f(fibres, strands.x + FEATHER_FRONT_TANGLE * strands.y);
  // A pixel's width in \`dist\` and in the front's fraying, so a bloom can smooth its edge over one.
  let px = vec2f(max(fwidth(dist), 1e-6), fwidth(wicked.y));
  let paper = paperAt(p, seed + 5u);
  let settled = max(1.0 - u.granulation * GRANULATION * paper.height, 0.0)
    * max(1.0 + u.streaks * STREAK_DENSITY * streak, 0.0)
    * max(1.0 + FEATHER_DENSITY * fibres, 0.0);

  // The newest bloom, and the last, which fades as the newest spreads, its bands first and its
  // tide line after, and is washed out where the newest has spread.
  let newest = bloom(u.time, dist, lead, bands, wicked, px);
  let last = bloom(u.time + 1.0, dist, lead, bands, wicked, px);
  let fading = vec2f(BANDS_FADE, 1.0) * max(u.fade, 1e-4);
  let f = clamp(u.time / fading, vec2f(0.0), vec2f(1.0));
  let left = 1.0 - f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let absorbance = settled * (newest.bands + newest.line
    + (last.bands * left.x + last.line * left.y) * (1.0 - u.wash * newest.wet));

  let color = u.paper * paper.shade * exp(-absorbance);
  let rgb = linearToSrgb(clamp(color, vec3f(0.0), vec3f(1.0))) + dither(position.xy) / 255.0;
  return vec4f(rgb, 1.0);
}
`;

const STOP_KEYS = Array.from(
  { length: MAX_STOPS },
  (_, i) => `stop${i}` as const,
);
const COLOR_KEYS = [...STOP_KEYS, "paper"] as const;
type ColorKey = (typeof COLOR_KEYS)[number];

const toLinear = (c: number) =>
  c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;

// What a colour on white paper absorbs of each channel.
const absorbance = ([r, g, b]: RGBA) =>
  [r, g, b].map((c) => -Math.log(Math.max(toLinear(c), MIN_LEFT)));

/** Draws the chromatography into any target; one instance per device. */
export class Chromatography implements ShaderRenderer<ChromatographySettings> {
  readonly #uniforms: UniformBuffer<typeof PARAM_FIELDS>;
  readonly #pass: FullscreenPass;
  readonly #bindGroup: GPUBindGroup;
  // The browser parses each colour (any CSS colour) into a probe's computed style.
  readonly #probes = new ColorProbes(COLOR_KEYS);
  #settings: ChromatographySettings | null = null;

  constructor(device: GPUDevice) {
    const label = "chromatography";
    const layout = device.createBindGroupLayout({
      label,
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
      ],
    });
    this.#uniforms = new UniformBuffer(device, Params, label);
    this.#pass = new FullscreenPass(device, {
      label,
      code: FRAGMENT,
      bindGroupLayouts: [layout],
    });
    this.#bindGroup = device.createBindGroup({
      label,
      layout,
      entries: [{ binding: 0, resource: { buffer: this.#uniforms.buffer } }],
    });
  }

  update(settings: ChromatographySettings) {
    this.#settings = settings;
    const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1);
    // Positive separation lets the pigment absorbing blue (a yellow) run furthest, negative the one
    // absorbing red (a blue); the one absorbing green runs between them.
    const lag = Math.min(Math.abs(settings.separation), 1) * SEPARATION;
    const order = settings.separation >= 0 ? [1, 0.5, 0] : [0, 0.5, 1];
    // A fibre's width, given (like the tooth's size) for a frame 1080 pixels on its shorter side;
    // round a drop, a whole number of them go round the circle it reaches.
    const fibre = Math.max(settings.featherSize, 0.1) / 1080;
    const featherCells =
      settings.shape === "linear"
        ? 0
        : Math.max(1, Math.round((2 * Math.PI * Math.max(settings.size, 1)) / 100 / fibre));
    this.#uniforms.set({
      lag: order.map((k) => 1 - lag * k),
      spread: Math.max(settings.spread, 0.05),
      fade: clamp01(settings.fade),
      wash: clamp01(settings.wash),
      wobble: Math.max(settings.wobble, 0),
      wobbleScale: Math.max(settings.wobbleScale, 0.01),
      roughness: Math.max(settings.roughness, 0),
      bleed: Math.max(settings.bleed, 0),
      bleedScale: Math.max(settings.bleedScale, 0.01),
      streaks: Math.max(settings.streaks, 0),
      feather: Math.max(settings.feather, 0),
      featherSize: fibre,
      featherCells,
      edge: Math.max(settings.edge, 0),
      edgeWidth: Math.max(settings.edgeWidth, 0) / 100,
      texture: Math.max(settings.texture, 0),
      // The tooth's size is given for a frame 1080 pixels on its shorter side, so a larger frame
      // has the same paper, only sharper.
      textureFreq: 1080 / Math.max(settings.textureSize, 0.1),
      granulation: Math.max(settings.granulation, 0),
      seed: Math.abs(Math.round(settings.seed)) % 65536,
    });
    this.#probes.set({
      ...(Object.fromEntries(
        STOP_KEYS.map((key, i) => [key, settings.stops[i]?.color ?? "transparent"]),
      ) as Record<(typeof STOP_KEYS)[number], string>),
      paper: settings.paper,
    });
  }

  /**
   * The stops as the shader gets them, sorted, and the paper, with their colours as the browser
   * parsed them; null while any of them is invalid. Read every frame, to follow CSS variables.
   */
  #colors() {
    const stops = this.#settings?.stops.slice(0, MAX_STOPS) ?? [];
    const colors: Record<ColorKey, RGBA | null> = this.#probes.read();
    const parsed = stops.map((stop, i) => ({
      color: colors[STOP_KEYS[i]],
      position: Math.min(Math.max(stop.position / 100, 0), 1),
    }));
    if (!colors.paper || parsed.length === 0 || parsed.some((s) => !s.color)) return null;
    return {
      stops: (parsed as { color: RGBA; position: number }[]).sort(
        (a, b) => a.position - b.position,
      ),
      paper: colors.paper,
    };
  }

  draw(encoder: GPUCommandEncoder, target: Target, phase: number) {
    const colors = this.#colors();
    const settings = this.#settings;
    if (!colors || !settings) {
      clearTarget(encoder, target);
      return false;
    }
    const { width, height } = target;
    const side = Math.min(width, height);
    const [w, h] = [width / side, height / side];

    let origin: [number, number];
    let axis: [number, number] = [0, -1];
    let reach: number;
    if (settings.shape === "linear") {
      // As CSS's linear-gradient(): 0° points up, 90° right, and the front starts from the line
      // through the corner it travels away from.
      const angle = (settings.angle * Math.PI) / 180;
      axis = [Math.sin(angle), -Math.cos(angle)];
      const length = Math.abs(w * axis[0]) + Math.abs(h * axis[1]);
      origin = [(-axis[0] * length) / 2, (-axis[1] * length) / 2];
      reach = (Math.max(settings.reach, 0) / 100) * length;
    } else {
      origin = [(settings.centerX / 100 - 0.5) * w, (settings.centerY / 100 - 0.5) * h];
      reach = Math.max(settings.size, 0) / 100;
    }

    this.#uniforms.set({
      ...(Object.fromEntries(
        STOP_KEYS.map((key, i) => {
          const stop = colors.stops[Math.min(i, colors.stops.length - 1)];
          return [key, [...absorbance(stop.color), stop.position]];
        }),
      ) as Record<(typeof STOP_KEYS)[number], number[]>),
      paper: colors.paper.slice(0, 3).map(toLinear),
      resolution: [width, height],
      origin,
      axis,
      linear: settings.shape === "linear" ? 1 : 0,
      reach,
      // Wrapped, so phase 1 draws exactly what phase 0 does.
      time: phase - Math.floor(phase),
    });
    this.#uniforms.upload();
    this.#pass.draw(encoder, target, [this.#bindGroup]);
    return true;
  }

  /** The stops and paper as the shader got them: sorted, with the browser's parse of each colour. */
  resolved() {
    return { colors: this.#colors() };
  }

  destroy() {
    this.#uniforms.destroy();
    this.#probes.remove();
  }
}
