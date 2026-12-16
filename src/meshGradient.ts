// The mesh gradient: its WGSL, tuning and colour inputs, drawn with ./gpu. `Shader.tsx` shows it
// on a canvas; the dev-only video export draws it offscreen.
//
// The WGSL is the WebGL version's GLSL, ported line for line, with two changes:
// - its pixel coordinates are WebGL's (origin at the bottom left), so the image is unchanged;
// - every drift that moved in a straight line with time (warp, blend noise, grain, blob orbits)
//   now goes round a circle at the same speed, closing once per cycle (`drift()`), so the
//   animation loops seamlessly once per `speed`. Each frame is drawn as before: at the cycle's
//   start the image is the WebGL version's at time 0, to within float rounding (±1 in 255).
import {
  defineStruct,
  FullscreenPass,
  UniformBuffer,
  type Target,
} from "./gpu/index.ts";

export const COLOR_MIX_SPACE = {
  /** Mix raw sRGB channels (legacy; can look muddy / too dark mid-blend). */
  SRGB: 0,
  /** Hue shortest-arc + S/L linear — vivid, hue-preserving (not perceptually uniform). */
  HSL: 1,
  /** Linear-light sRGB — better than gamma mix, still not hue-stable. */
  LINEAR_RGB: 2,
  /** Oklab (Björn Ottosson) — perceptually even blends for UI gradients. */
  OKLAB: 3,
} as const;

export type ColorMixSpaceId =
  (typeof COLOR_MIX_SPACE)[keyof typeof COLOR_MIX_SPACE];

/**
 * Central place to tune the mesh gradient. Edit here — no need to touch WGSL literals.
 * (Each value is a uniform of the same name; the `tuning` prop overrides any of them live.)
 */
export const SHADER_TUNING = {
  /** Multiplies time from the `speed` prop (higher = faster motion / drift). */
  animationTimeScale: 1,

  /** Domain warp: UV frequency inside simplex (higher = smaller / finer warp cells). */
  warpUvScale: 1.2, // default: 1.1
  /** How strongly UV is pushed by warp noise (mesh “liquidity”). */
  warpStrength: 0.24, // default: 0.24
  /** Time drift on warp noise (x+, y+, x−, y− channels). */
  warpTimeX1: 0.14, // default: 0.14
  warpTimeY1: 0.09, // default: 0.09
  warpTimeX2: 0.11, // default: 0.11
  warpTimeY2: 0.5, // default: 0.13
  /** Second warp pass: scales and offsets time (extra smear / complexity). */
  warpSecondPassTimeScale: 0.1, // default: 0.72
  warpSecondPassPhase: 5, // default: 1.7

  /** Blob anchor orbit speed (higher = faster drifting blobs). */
  blobDriftScale: 0.11, // default: 0.11
  /** Keep blobs away from UV edges [0–0.5]. */
  blobAreaInset: 0.5, // default: 0.12
  /** Orbit radius in UV space [0–1]. */
  blobAreaRadius: 0.0, // default: 0.76
  /** Gaussian tightness `exp(-k * d²)` — higher = smaller, sharper blobs. */
  blobGaussianTightness: 5, // default: 3.8

  /** Mesh color stops: mix factors toward color2 for the two in-between samples. */
  meshMixTowardColor2A: 0.5, // default: 0.32
  meshMixTowardColor2B: 0.5, // default: 0.68
  /** Bright “core” tint: multiply midpoint RGB (highlights). */
  highlightIntensity: 0.1, // default: 1.14
  /** How much highlight is mixed in near strongest blobs [0–1]. */
  highlightMix: 0.001, // default: 0.12

  /** Organic intermix noise: UV scale (higher = finer grain in the blend). */
  blendNoiseScale: 1.65, // default: 5.5
  blendNoiseTimeX: 0.18, // default: 0.18
  blendNoiseTimeY: 0.4, // default: 0.14
  /** How much blend noise replaces the weighted mesh [0–1] (“complexity”). */
  blendNoiseMix: 1.1, // default: 0.38 // good: 0.2

  /** Film grain: screen-space frequency. */
  grainScale: 0.45, // default: 3.1
  grainTimeX: 3.7, // default: 3.7
  grainTimeY: 2.9, // default: 2.9
  /** Grain RGB offset strength. */
  grainStrength: 0.05, // default: 0.055

  /**
   * Linear exposure multiplier applied before premultiplying (1 = neutral, >1 = brighter).
   * Useful to restore brightness lost when correcting premultiplied alpha output.
   */
  colorExposure: 1.1, // default: 1.0
  /**
   * Saturation multiplier in linear-light space (1 = neutral, >1 = more vivid, 0 = greyscale).
   * Restores vibrancy without affecting overall luminance.
   */
  colorSaturation: 1.3, // default: 1.0

  /** Alpha blob: floor + range * peak^power (shape of opaque regions). */
  alphaBlobFloor: 0.3, // default: 0.2
  alphaBlobRange: 0.8, // default: 0.8
  alphaPeakPower: 0.12, // default: 0.52
  /** Fade alpha when far from all blobs (smoothstep edges). */
  alphaTroughFadeStart: 0.2, // default: 0.08
  alphaTroughFadeEnd: 0.9, // default: 0.58

  /** Blending space for all color mixes — see `COLOR_MIX_SPACE`. */
  colorMixSpace: COLOR_MIX_SPACE.OKLAB,
} as const;

export type ShaderTuning = Record<keyof typeof SHADER_TUNING, number>;

const TUNING_FIELDS = Object.fromEntries(
  Object.keys(SHADER_TUNING).map((key) => [
    key,
    key === "colorMixSpace" ? "i32" : "f32",
  ]),
) as { [K in keyof ShaderTuning]: K extends "colorMixSpace" ? "i32" : "f32" };

const PARAM_FIELDS = {
  resolution: "vec2f",
  // (sin θ, 1 − cos θ) for the angle θ the cycle has turned through.
  orbit: "vec2f",
  color1: "vec3f",
  inputAlpha: "f32",
  color2: "vec3f",
  background: "vec4f",
  ...TUNING_FIELDS,
} as const;

const Params = defineStruct("Params", PARAM_FIELDS);

const FRAGMENT = /* wgsl */ `
${Params.wgsl}
@group(0) @binding(0) var<uniform> u: Params;

const MIX_SRGB = 0;
const MIX_HSL = 1;
const MIX_LINEAR = 2;
const TAU = 6.28318530718;

// GLSL's mod(), which floors; WGSL's % truncates.
fn glslMod(x: f32, y: f32) -> f32 {
  return x - y * floor(x / y);
}

fn srgbToLinear(c: vec3f) -> vec3f {
  let lo = c * (1.0 / 12.92);
  let hi = pow((c + 0.055) * (1.0 / 1.055), vec3f(2.4));
  return mix(lo, hi, step(vec3f(0.04045), c));
}

fn linearToSrgb(c: vec3f) -> vec3f {
  let lo = c * 12.92;
  let hi = 1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3f(0.0031308), c));
}

fn linearToOklab(c: vec3f) -> vec3f {
  let m1 = mat3x3f(
    0.4122214708, 0.2119034982, 0.0883024619,
    0.5363325363, 0.6806995451, 0.2817188376,
    0.0514459929, 0.1073969566, 0.6299787005
  );
  let lms = pow(max(m1 * c, vec3f(1e-8)), vec3f(0.3333333));
  let m2 = mat3x3f(
    0.2104542553, 1.9779984951, 0.0259040371,
    0.7936177850, -2.4285922050, 0.7827717662,
    -0.0040720468, 0.4505937099, -0.8086757660
  );
  return m2 * lms;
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

fn hueToRgb(p: f32, q: f32, t: f32) -> f32 {
  let tt = glslMod(glslMod(t, 1.0) + 1.0, 1.0);
  if (tt < 1.0 / 6.0) { return p + (q - p) * 6.0 * tt; }
  if (tt < 0.5) { return q; }
  if (tt < 2.0 / 3.0) { return p + (q - p) * (2.0 / 3.0 - tt) * 6.0; }
  return p;
}

fn linearToHsl(c: vec3f) -> vec3f {
  let maxc = max(c.r, max(c.g, c.b));
  let minc = min(c.r, min(c.g, c.b));
  let L = (maxc + minc) * 0.5;
  var H = 0.0;
  var S = 0.0;
  let d = maxc - minc;
  if (d > 1e-8) {
    if (L > 0.5) { S = d / (2.0 - maxc - minc); } else { S = d / (maxc + minc); }
    if (maxc == c.r) { H = glslMod((c.g - c.b) / d + 6.0, 6.0) / 6.0; }
    else if (maxc == c.g) { H = ((c.b - c.r) / d + 2.0) / 6.0; }
    else { H = ((c.r - c.g) / d + 4.0) / 6.0; }
  }
  return vec3f(H, S, L);
}

fn hslToLinear(hsl: vec3f) -> vec3f {
  let s = hsl.y;
  let l = hsl.z;
  if (s < 1e-8) { return vec3f(l); }
  var q: f32;
  if (l < 0.5) { q = l * (1.0 + s); } else { q = l + s - l * s; }
  let p = 2.0 * l - q;
  let h = hsl.x;
  return vec3f(
    hueToRgb(p, q, h + 1.0 / 3.0),
    hueToRgb(p, q, h),
    hueToRgb(p, q, h - 1.0 / 3.0)
  );
}

fn mixHueHsl(ha: vec3f, hb: vec3f, t: f32) -> vec3f {
  let a = ha.x * TAU;
  let b = hb.x * TAU;
  let va = vec2f(cos(a), sin(a));
  let vb = vec2f(cos(b), sin(b));
  let vm = mix(va, vb, t);
  var hx = atan2(vm.y, vm.x) / TAU;
  if (hx < 0.0) { hx += 1.0; }
  return vec3f(hx, mix(ha.yz, hb.yz, t));
}

fn mixPair(sCa: vec3f, sCb: vec3f, t: f32) -> vec3f {
  if (u.colorMixSpace == MIX_SRGB) { return mix(sCa, sCb, t); }
  if (u.colorMixSpace == MIX_HSL) {
    let ha = linearToHsl(srgbToLinear(sCa));
    let hb = linearToHsl(srgbToLinear(sCb));
    return linearToSrgb(hslToLinear(mixHueHsl(ha, hb, t)));
  }
  if (u.colorMixSpace == MIX_LINEAR) {
    return linearToSrgb(mix(srgbToLinear(sCa), srgbToLinear(sCb), t));
  }
  let oa = linearToOklab(srgbToLinear(sCa));
  let ob = linearToOklab(srgbToLinear(sCb));
  return linearToSrgb(oklabToLinear(mix(oa, ob, t)));
}

fn combine4(sc0: vec3f, sc1: vec3f, sc2: vec3f, sc3: vec3f, w0: f32, w1: f32, w2: f32, w3: f32) -> vec3f {
  if (u.colorMixSpace == MIX_SRGB) {
    return sc0 * w0 + sc1 * w1 + sc2 * w2 + sc3 * w3;
  }
  if (u.colorMixSpace == MIX_HSL) {
    let h0 = linearToHsl(srgbToLinear(sc0));
    let h1 = linearToHsl(srgbToLinear(sc1));
    let h2 = linearToHsl(srgbToLinear(sc2));
    let h3 = linearToHsl(srgbToLinear(sc3));
    var hv = vec2f(0.0);
    hv += w0 * vec2f(cos(h0.x * TAU), sin(h0.x * TAU));
    hv += w1 * vec2f(cos(h1.x * TAU), sin(h1.x * TAU));
    hv += w2 * vec2f(cos(h2.x * TAU), sin(h2.x * TAU));
    hv += w3 * vec2f(cos(h3.x * TAU), sin(h3.x * TAU));
    var h = atan2(hv.y, hv.x) / TAU;
    if (h < 0.0) { h += 1.0; }
    let S = h0.y * w0 + h1.y * w1 + h2.y * w2 + h3.y * w3;
    let L = h0.z * w0 + h1.z * w1 + h2.z * w2 + h3.z * w3;
    return linearToSrgb(hslToLinear(vec3f(h, S, L)));
  }
  if (u.colorMixSpace == MIX_LINEAR) {
    return linearToSrgb(
      srgbToLinear(sc0) * w0 +
      srgbToLinear(sc1) * w1 +
      srgbToLinear(sc2) * w2 +
      srgbToLinear(sc3) * w3
    );
  }
  let ok =
    linearToOklab(srgbToLinear(sc0)) * w0 +
    linearToOklab(srgbToLinear(sc1)) * w1 +
    linearToOklab(srgbToLinear(sc2)) * w2 +
    linearToOklab(srgbToLinear(sc3)) * w3;
  return linearToSrgb(oklabToLinear(ok));
}

fn mod289_3(x: vec3f) -> vec3f { return x - floor(x * (1.0 / 289.0)) * 289.0; }
fn mod289_2(x: vec2f) -> vec2f { return x - floor(x * (1.0 / 289.0)) * 289.0; }
fn permute(x: vec3f) -> vec3f { return mod289_3(((x * 34.0) + 1.0) * x); }

fn snoise(v: vec2f) -> f32 {
  const C = vec4f(
    0.211324865405187,
    0.366025403784439,
   -0.577350269189626,
    0.024390243902439
  );
  var i = floor(v + dot(v, C.yy));
  let x0 = v - i + dot(i, C.xx);
  let i1 = select(vec2f(0.0, 1.0), vec2f(1.0, 0.0), x0.x > x0.y);
  var x12 = x0.xyxy + C.xxzz;
  x12 = vec4f(x12.xy - i1, x12.zw);
  i = mod289_2(i);
  let p = permute(permute(i.y + vec3f(0.0, i1.y, 1.0)) + i.x + vec3f(0.0, i1.x, 1.0));
  var m = max(0.5 - vec3f(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), vec3f(0.0));
  m = m * m;
  m = m * m;
  let x = 2.0 * fract(p * C.www) - 1.0;
  let h = abs(x) - 0.5;
  let ox = floor(x + 0.5);
  let a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  let g = vec3f(a0.x * x0.x + h.x * x0.y, a0.yz * x12.xz + h.yz * x12.yw);
  return 130.0 * dot(m, g);
}

// Where a drift with velocity v (per radian of the cycle) has got to. It goes round a circle at
// speed |v|, starting at 0 heading along v, and is back at 0, heading along v again, when the
// cycle ends, so everything that drifts loops seamlessly. (The WebGL version drifted in a straight
// line, t * v, which never comes back.)
fn drift(v: vec2f) -> vec2f {
  return v * u.orbit.x + vec2f(-v.y, v.x) * u.orbit.y;
}

// The WebGL version's warpUv(uv, t) at t = t0 + rate * time.
fn warpUv(uv: vec2f, t0: f32, rate: f32) -> vec2f {
  let w1 = vec2f(u.warpTimeX1, u.warpTimeY1);
  let w2 = vec2f(u.warpTimeX2, u.warpTimeY2);
  let q = vec2f(
    snoise(uv * u.warpUvScale + (t0 * w1 + drift(rate * w1))),
    snoise(uv * u.warpUvScale - (t0 * w2 + drift(rate * w2)))
  );
  return uv + q * u.warpStrength;
}

// A blob anchor: x follows sin, y follows cos, of angles that start at phase and drift at
// freq * rate.
fn blob(freq: vec2f, phase: vec2f, rate: f32) -> vec2f {
  let a = phase + drift(rate * freq);
  return u.blobAreaInset + u.blobAreaRadius * vec2f(0.5 + 0.5 * sin(a.x), 0.5 + 0.5 * cos(a.y));
}

@fragment
fn fs(@builtin(position) position: vec4f) -> @location(0) vec4f {
  // WebGL's gl_FragCoord, whose origin is the bottom left.
  let fragCoord = vec2f(position.x, u.resolution.y - position.y);
  let uv = fragCoord / u.resolution;
  let flow = u.animationTimeScale;

  let p = warpUv(warpUv(uv, 0.0, flow), u.warpSecondPassPhase, flow * u.warpSecondPassTimeScale);

  let blobRate = flow * u.blobDriftScale;
  let b0 = blob(vec2f(1.07, 0.93), vec2f(0.0, 0.0), blobRate);
  let b1 = blob(vec2f(0.88, 1.15), vec2f(2.1, 1.4), blobRate);
  let b2 = blob(vec2f(0.96, 0.84), vec2f(4.3, 3.2), blobRate);
  let b3 = blob(vec2f(1.02, 0.79), vec2f(5.6, 2.0), blobRate);

  let d0 = length(p - b0);
  let d1 = length(p - b1);
  let d2 = length(p - b2);
  let d3 = length(p - b3);

  let k = u.blobGaussianTightness;
  var w0 = exp(-k * d0 * d0);
  var w1 = exp(-k * d1 * d1);
  var w2 = exp(-k * d2 * d2);
  var w3 = exp(-k * d3 * d3);
  let ws = w0 + w1 + w2 + w3 + 1e-4;
  w0 /= ws; w1 /= ws; w2 /= ws; w3 /= ws;

  let cMixA = mixPair(u.color1, u.color2, u.meshMixTowardColor2A);
  let cMixB = mixPair(u.color1, u.color2, u.meshMixTowardColor2B);
  let cHiS = mixPair(u.color1, u.color2, 0.5);
  let cHi = linearToSrgb(min(srgbToLinear(cHiS) * u.highlightIntensity, vec3f(1.0)));

  var rgb = combine4(u.color1, u.color2, cMixA, cMixB, w0, w1, w2, w3);
  let blendDrift = drift(flow * vec2f(u.blendNoiseTimeX, u.blendNoiseTimeY));
  let nBlend = snoise(p * u.blendNoiseScale + blendDrift) * 0.5 + 0.5;
  rgb = mix(rgb, mixPair(u.color1, u.color2, nBlend), u.blendNoiseMix);
  rgb = mix(rgb, cHi, u.highlightMix * (w0 + w1));

  let grainDrift = drift(flow * vec2f(u.grainTimeX, u.grainTimeY));
  let grain = snoise(fragCoord * u.grainScale + grainDrift);
  rgb += (grain - 0.5) * u.grainStrength;

  // Exposure and saturation in linear-light space for perceptual accuracy.
  var linRgb = srgbToLinear(clamp(rgb, vec3f(0.0), vec3f(1.0)));
  linRgb *= u.colorExposure;
  let linLuma = dot(linRgb, vec3f(0.2126, 0.7152, 0.0722));
  linRgb = mix(vec3f(linLuma), linRgb, u.colorSaturation);
  rgb = linearToSrgb(clamp(linRgb, vec3f(0.0), vec3f(1.0)));

  let peak = max(max(w0, w1), max(w2, w3));
  let trough = min(min(d0, d1), min(d2, d3));
  var aBlob = u.alphaBlobFloor + u.alphaBlobRange * pow(peak, u.alphaPeakPower);
  aBlob *= 1.0 - smoothstep(u.alphaTroughFadeStart, u.alphaTroughFadeEnd, trough);
  let a = u.inputAlpha * clamp(aBlob, 0.0, 1.0);

  // Premultiplied output, as the canvas (alphaMode "premultiplied") expects: straight alpha
  // would make the saturated edge colours bleed as a bright fringe. The mesh then goes over the
  // background as the browser would composite it over the page (premultiplied "over", sRGB);
  // a transparent background leaves it as is.
  let bg = vec4f(u.background.rgb * u.background.a, u.background.a);
  return vec4f(rgb * a, a) + bg * (1.0 - a);
}
`;

type RGB = readonly [number, number, number];

/** The colour props, resolved to sRGB channels in 0–1. */
export interface MeshColors {
  color1: RGB;
  color2: RGB;
  /** Alpha of the mesh: the geometric mean of the two colours' alphas. */
  inputAlpha: number;
  /** Premultiplied later, in the shader; all zero when transparent. */
  background: readonly [number, number, number, number];
}

/** Draws the mesh gradient into any target; one instance per device. */
export class MeshGradient {
  readonly #uniforms: UniformBuffer<typeof PARAM_FIELDS>;
  readonly #pass: FullscreenPass;
  readonly #bindGroup: GPUBindGroup;

  constructor(device: GPUDevice) {
    const label = "mesh gradient";
    const layout = device.createBindGroupLayout({
      label,
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: "uniform" },
        },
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

  setTuning(tuning: ShaderTuning) {
    this.#uniforms.set(tuning);
  }

  setColors({ color1, color2, inputAlpha, background }: MeshColors) {
    this.#uniforms.set({ color1, color2, inputAlpha, background });
  }

  /**
   * Records the frame at `phase` of the cycle (0 at its start, 1 back at the start) into
   * `target`, replacing what was there. Set the tuning and colours first.
   */
  draw(encoder: GPUCommandEncoder, target: Target, phase: number) {
    const theta = phase * 2 * Math.PI;
    this.#uniforms.set({
      resolution: [target.width, target.height],
      orbit: [Math.sin(theta), 1 - Math.cos(theta)],
    });
    this.#uniforms.upload();
    this.#pass.draw(encoder, target, [this.#bindGroup]);
  }

  destroy() {
    this.#uniforms.destroy();
  }
}

/** Seconds per cycle from a `speed` such as "35s" or "800ms". */
export const parseSpeed = (speed: string): number => {
  const match = speed.match(/([\d.]+)\s*(ms|s)?/);
  if (!match) return 60;
  const value = parseFloat(match[1]);
  if (match[2] === "ms") return value / 1000;
  return value;
};

const PROBE_STYLE =
  "visibility:hidden;position:fixed;top:0;left:0;width:1px;height:1px;overflow:hidden;pointer-events:none";

type ParsedColor = { rgb: RGB; a: number };

const parseBgColor = (raw: string): ParsedColor | null => {
  if (!raw || raw === "transparent" || raw === "rgba(0, 0, 0, 0)") {
    return null;
  }
  const match = raw.match(/[\d.]+/g);
  if (!match || match.length < 3) return null;
  const rgb: RGB = [
    parseFloat(match[0]) / 255,
    parseFloat(match[1]) / 255,
    parseFloat(match[2]) / 255,
  ];
  const a = match.length >= 4 ? parseFloat(match[3]) : 1;
  return { rgb, a: Number.isFinite(a) ? Math.min(1, Math.max(0, a)) : 1 };
};

export interface ColorProps {
  color: string;
  color2: string;
  /** Shows wherever the mesh fades out; may be transparent. */
  background: string;
}

const COLOR_KEYS = ["color", "color2", "background"] as const;

/**
 * Resolves the colour props (any CSS colour) through the browser, as the computed background
 * colours of hidden probe elements. Reading them again picks up CSS variables that changed.
 */
export class ColorProbes {
  readonly #probes = COLOR_KEYS.map(() => {
    const probe = document.createElement("div");
    probe.style.cssText = PROBE_STYLE;
    document.body.appendChild(probe);
    return probe;
  });
  #props: Partial<ColorProps> = {};
  #raw = "";
  #colors: MeshColors | null = null;

  set(props: ColorProps) {
    COLOR_KEYS.forEach((key, i) => {
      if (props[key] !== this.#props[key]) {
        this.#probes[i].style.backgroundColor = props[key];
        this.#props[key] = props[key];
      }
    });
  }

  /** The current colours, or null while either mesh colour is invalid (the background may be transparent). */
  read(): MeshColors | null {
    const raw = this.#probes.map((probe) => getComputedStyle(probe).backgroundColor);
    const key = raw.join("|");
    if (key === this.#raw) return this.#colors;
    this.#raw = key;

    const [c1, c2, bg] = raw.map(parseBgColor);
    this.#colors =
      c1 && c2
        ? {
            color1: c1.rgb,
            color2: c2.rgb,
            inputAlpha: Math.sqrt(c1.a * c2.a),
            background: bg ? [...bg.rgb, bg.a] : [0, 0, 0, 0],
          }
        : null;
    return this.#colors;
  }

  remove() {
    for (const probe of this.#probes) probe.remove();
  }
}
