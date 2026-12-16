// Glass bubbles: its WGSL and renderer, drawn with src/gpu. ./index.ts makes it one of the page's
// shaders.
//
// Clear oil drops floating on water over a lit backdrop, the backdrop being the settings' gradient.
// The drops have no colour of their own: everything in them is the backdrop, seen through them.
// - ./pack.ts lays the drops out; the shader finds which one a pixel is in (the one of least
//   power, so drops that overlap meet on a flat wall, as pressed drops do) and how far it is
//   from that drop's outline.
// - A drop is a lens. A big one is a flat pancake with a curved rim `rim` wide: its middle shows
//   the backdrop as it is, and its rim bends the view inwards, so a top edge shows what lies
//   below it and a bottom edge what lies above. A small one is all rim, a dome, and shows the
//   backdrop upside down.
// - Where the oil meets the water the light is bent away: a thin dark line on the outline.
//   Just outside it, the water's meniscus gathers light: a bright fringe, which fills the narrow
//   gaps between pressed drops.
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
  /** The phase of the cycle, 0–1 (never 1: it wraps to 0). */
  time: "f32",
  /** Big bubbles across the shorter side. */
  scale: "f32",
  /** Linear: the frame's centre, in pixels. Radial: the gradient's centre. */
  gradientOrigin: "vec2f",
  /** Linear: the gradient's direction over its length, per pixel. Radial: (1 / its radius, 0). */
  gradientAxis: "vec2f",
  radial: "f32",
  stopCount: "f32",
  /** Where in the world the frame's centre is. */
  view: "vec2f",
  // Each stop's colour in Oklab, and its position along the gradient (0–1), in order.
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
  gap: "f32",
  line: "f32",
  outline: "f32",
  glow: "f32",
  glowWidth: "f32",
} as const;

const Params = defineStruct("Params", PARAM_FIELDS);

// The fringe fades over this many glowWidths; bins reach this far past each bubble's outline.
const GLOW_REACH = 5;

const FRAGMENT = /* wgsl */ `
${Params.wgsl}
@group(0) @binding(0) var<uniform> u: Params;
// Two vec4s per bubble: (x, y, radius, orbit radius) at rest, and (orbit phase, turns, 0, 0).
@group(0) @binding(1) var<storage, read> bubbles: array<vec4f>;
// Per bin: where its bubbles start in \`indices\`, and how many there are.
@group(0) @binding(2) var<storage, read> ranges: array<vec2u>;
@group(0) @binding(3) var<storage, read> indices: array<u32>;

const TAU = 6.28318530718;
const NONE = 0xffffffffu;
// The sine of the angle at which the oil's surface meets the water (about 56°): the steepest its
// rim gets.
const CONTACT_SIN = 0.83;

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

// The backdrop at a pixel (which may lie outside the frame): the gradient, mixed in Oklab, as
// linear sRGB.
fn backdrop(px: vec2f) -> vec3f {
  let rel = px - u.gradientOrigin;
  let t = select(dot(rel, u.gradientAxis) + 0.5, length(rel) * u.gradientAxis.x, u.radial > 0.5);
  var stops = array<vec4f, 6>(u.stop0, u.stop1, u.stop2, u.stop3, u.stop4, u.stop5);
  let count = u32(u.stopCount);
  var lab = stops[0].xyz;
  for (var i = 1u; i < count; i++) {
    let a = stops[i - 1u];
    let b = stops[i];
    if (t > a.w) {
      lab = mix(a.xyz, b.xyz, clamp((t - a.w) / max(b.w - a.w, 1e-6), 0.0, 1.0));
    }
  }
  return max(oklabToLinear(lab), vec3f(0.0));
}

struct Seen {
  // From the pixel to the bubble's centre, the short way round the world.
  delta: vec2f,
  radius: f32,
}

// Bubble i at u.time, as seen from p.
fn bubbleAt(i: u32, p: vec2f) -> Seen {
  let rest = bubbles[2u * i];
  let motion = bubbles[2u * i + 1u];
  let angle = TAU * (motion.x + motion.y * u.time);
  let centre = rest.xy + rest.w * vec2f(cos(angle), sin(angle));
  var delta = centre - p;
  delta -= u.period * round(delta / u.period);
  return Seen(delta, rest.z);
}

// A distance inside a shape, and its gradient (which points further in).
struct Inside {
  d: f32,
  g: vec2f,
}

// Polynomial smooth minimum of two distances (Inigo Quilez), rounding where they meet over k;
// its gradient is exact.
fn smin(a: Inside, b: Inside, k: f32) -> Inside {
  let h = clamp(0.5 + 0.5 * (b.d - a.d) / k, 0.0, 1.0);
  return Inside(mix(b.d, a.d, h) - k * h * (1.0 - h), mix(b.g, a.g, h));
}

fn sminValue(a: f32, b: f32, k: f32) -> f32 {
  let h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

// Interleaved gradient noise (Jimenez): spreads the last bit of 8-bit output so the gradients
// don't band.
fn dither(px: vec2f) -> f32 {
  return fract(52.9829189 * fract(dot(px, vec2f(0.06711056, 0.00583715)))) - 0.5;
}

@fragment
fn fs(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let side = min(u.resolution.x, u.resolution.y);
  // Pixels per world unit, and a pixel in world units.
  let unit = side / max(u.scale, 0.1);
  let px = 1.0 / unit;
  let world = u.view + (position.xy - 0.5 * u.resolution) * px;
  let p = world - u.period * floor(world / u.period);
  let bins = u32(u.binsPerSide);
  let bin = min(vec2u(p / u.binSize), vec2u(bins - 1u));
  let range = ranges[bin.y * bins + bin.x];

  // The bubble the pixel is in: the one of least power, |p − c|² − r². Overlapping bubbles meet on
  // their radical axis, a straight wall, and a small bubble pressed against a big one is
  // flattened while the big one is barely dented. Also the distance to the nearest outline.
  var owner = NONE;
  var power = 1e9;
  var mine = Seen(vec2f(1e3), 0.0);
  var nearest = 1e9;
  for (var k = 0u; k < range.y; k++) {
    let i = indices[range.x + k];
    let b = bubbleAt(i, p);
    let pw = dot(b.delta, b.delta) - b.radius * b.radius;
    if (pw < power) {
      power = pw;
      owner = i;
      mine = b;
    }
    nearest = min(nearest, length(b.delta) - b.radius);
  }

  let here = backdrop(position.xy);
  var drop = here;
  // How far in from its bubble's outline the pixel is (negative outside); \`shape\` is the same
  // with rounder corners, for the lens.
  var outline = -nearest;
  if (owner != NONE) {
    let radius = mine.radius;
    let toCentre = length(mine.delta);
    // The rim's width: all of a small bubble, which makes it a dome.
    let rim = max(min(u.rim, radius), px);
    var shape = Inside(radius - toCentre, mine.delta / max(toCentre, 1e-6));
    outline = shape.d;
    for (var k = 0u; k < range.y; k++) {
      let i = indices[range.x + k];
      if (i == owner) {
        continue;
      }
      let b = bubbleAt(i, p);
      let between = mine.delta - b.delta;
      let apart = length(between);
      if (apart < 1e-6) {
        continue;
      }
      // The wall shared with bubble i, less this bubble's share of the water between them: the
      // smaller bubble gives way, so a big one keeps its round outline beside a small one.
      let share = u.gap * b.radius / (radius + b.radius);
      let wall = (dot(b.delta, b.delta) - b.radius * b.radius - power) / (2.0 * apart) - share;
      // How deep the wall cuts into this bubble's circle. One that misses it is no wall at all,
      // and a shallow cut gets corners only as round as it is deep, so it doesn't pull in the
      // outline beside it.
      let depth = radius - ((apart * apart - b.radius * b.radius + radius * radius) / (2.0 * apart)
        - share);
      if (depth <= 0.0) {
        continue;
      }
      outline = sminValue(outline, wall, min(0.3 * rim, depth));
      shape = smin(shape, Inside(wall, between / apart), min(rim, 2.0 * depth));
    }
    // Outside every bubble, the nearest outline may be another's.
    if (power >= 0.0) {
      outline = -nearest;
    }

    if (outline > -px) {
      // The lens: flat inside the rim, then curving down to the outline, where it is steepest.
      // Its slope bends the view inwards; where walls meet (and so the gradient fades) it flattens.
      let s = (1.0 - clamp(shape.d / rim, 0.0, 1.0)) * CONTACT_SIN;
      let slope = s / sqrt(1.0 - s * s);
      drop = backdrop(position.xy + u.refraction * slope * shape.g * unit);

      // The dark line on the outline, deeper and more saturated than what it darkens: full
      // strength for most of its width, then fading.
      let lineWidth = max(u.line, px);
      let along = max(outline, 0.0) / lineWidth;
      let edge = exp(-along * along);
      drop = mix(drop, drop * drop * 0.12, clamp(u.outline * edge, 0.0, 1.0));
    }
  }

  // The meniscus' bright fringe just outside every outline, and the gaps between pressed drops.
  let away = max(-outline, 0.0);
  let fringe = u.glow * exp(-away / max(u.glowWidth, px));
  let water = here * (1.0 + 1.5 * fringe) + 0.02 * fringe;
  let color = mix(water, drop, clamp(outline / px + 0.5, 0.0, 1.0));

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
    const { scale, size, fill, seed, drift, refraction, rim, gap, line, outline, glow, glowWidth } =
      settings;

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

    this.#uniforms.set({ scale, refraction, rim, gap, line, outline, glow, glowWidth });
    this.#probes.set(
      Object.fromEntries(
        STOP_KEYS.map((key, i) => [key, settings.stops[i]?.color ?? "transparent"]),
      ) as Record<StopKey, string>,
    );
  }

  #upload({ bubbles, ranges, indices }: ReturnType<typeof binBubbles>) {
    for (const buffer of this.#storage) buffer.destroy();
    this.#storage = [bubbles, ranges, indices].map((data, i) => {
      const buffer = this.#device.createBuffer({
        label: `glass bubbles ${["bubbles", "bins", "indices"][i]}`,
        // Storage bindings can't be empty.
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
      stopCount: stops.length,
      radial: settings.gradient === "radial" ? 1 : 0,
      gradientOrigin,
      gradientAxis,
      resolution: [width, height],
      // Wrapped, so phase 1 draws exactly what phase 0 does.
      time: phase - Math.floor(phase),
    });
    this.#uniforms.upload();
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
