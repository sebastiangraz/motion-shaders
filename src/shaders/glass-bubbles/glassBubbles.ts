// Glass bubbles: its WGSL and renderer, drawn with src/gpu. ./index.ts makes it one of the page's
// shaders.
//
// Each Voronoi cell holds a bubble: a circle around the cell's point, sized from the cell (so
// neighbours touch and, when large, press flat against each other into foam). Each is shaded as a
// tinted glass dome over the background, with a bright film round its outline, light gathered on
// its far side and a specular glint. Each cell's point sits at a fixed anchor and orbits it a
// whole number of times per cycle, so every frame is a function of the phase alone and the
// cycle's last frame leads straight back into its first.
import {
  clearTarget,
  defineStruct,
  FullscreenPass,
  UniformBuffer,
  type Target,
} from "../../gpu/index.ts";
import { ColorProbes } from "../colors.ts";
import type { ShaderRenderer } from "../types.ts";
import type { GlassBubblesSettings } from "./index.ts";

const PARAM_FIELDS = {
  resolution: "vec2f",
  /** The phase of the cycle, 0–1 (never 1: it wraps to 0). */
  time: "f32",
  scale: "f32",
  // sRGB channels and straight alpha, 0–1.
  tint: "vec4f",
  highlight: "vec4f",
  background: "vec4f",
  size: "f32",
  rimWidth: "f32",
  drift: "f32",
} as const;

const Params = defineStruct("Params", PARAM_FIELDS);

const FRAGMENT = /* wgsl */ `
${Params.wgsl}
@group(0) @binding(0) var<uniform> u: Params;

const TAU = 6.28318530718;
// Where the light comes from: the upper left (y points down the screen) and towards the viewer.
const LIGHT = vec3f(-0.45, -0.55, 0.7);
const GLINT = 0.9;

// PCG3D (Jarzynski and Olano, 2020): three well-mixed u32s from three.
fn pcg3d(seed: vec3u) -> vec3u {
  var v = seed * 1664525u + 1013904223u;
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  v ^= v >> vec3u(16u);
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  return v;
}

// The random bits of the cell whose corner is at \`cell\` (whole numbers, possibly negative).
fn cellHash(cell: vec2f) -> vec3u {
  return pcg3d(vec3u(bitcast<vec2u>(vec2i(cell)), 0x2545F491u));
}

// A cell's point at u.time, in the cell's own coordinates. It orbits an anchor, turning a whole
// number of times (±1 or ±2) per cycle, so it is back where it started when the cycle ends. The
// anchor's jitter and the orbit's radius together stay within half a cell, so the point never
// leaves its cell (or even reaches its corners) and the usual 3 × 3 search below finds the
// nearest one.
fn cellPoint(h: vec3u) -> vec2f {
  let drift = clamp(u.drift, 0.0, 0.5);
  let jitter = vec2f(h.xy >> vec2u(8u)) / 16777216.0 - 0.5;
  let anchor = 0.5 + jitter * (1.0 - 2.0 * drift);
  let turns = select(-1.0, 1.0, (h.z & 1u) == 1u) * f32(1u + ((h.z >> 1u) & 1u));
  let radius = drift * (0.6 + 0.4 * f32((h.z >> 2u) & 255u) / 255.0);
  let angle = TAU * (f32(h.z >> 16u) / 65536.0 + turns * u.time);
  return anchor + radius * vec2f(cos(angle), sin(angle));
}

struct Cell {
  // Distance from the pixel to the nearest wall of its cell, in cells.
  edge: f32,
  // From the pixel to the cell's point.
  offset: vec2f,
  // Distance from the cell's point to its nearest wall: the same for every pixel of the cell.
  radius: f32,
  hash: vec3u,
}

// Which cell p is in, and how far it is from that cell's walls (Inigo Quilez's two passes).
fn voronoi(p: vec2f) -> Cell {
  let base = floor(p);
  let f = p - base;

  var best = 8.0;
  var near = vec2f(0.0);
  var nearCell = vec2f(0.0);
  var nearHash = vec3u(0u);
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let g = vec2f(f32(i), f32(j));
      let h = cellHash(base + g);
      let r = g + cellPoint(h) - f;
      let d = dot(r, r);
      if (d < best) {
        best = d;
        near = r;
        nearCell = g;
        nearHash = h;
      }
    }
  }

  // The distance to each neighbour's bisector; the nearest is the wall. The cells searched are
  // the same for every pixel of the cell (they are placed around its point's cell), so the
  // nearest neighbour, and with it the cell's radius, is too.
  var edge = 8.0;
  var neighbour = 64.0;
  for (var j = -2; j <= 2; j++) {
    for (var i = -2; i <= 2; i++) {
      let g = nearCell + vec2f(f32(i), f32(j));
      let r = g + cellPoint(cellHash(base + g)) - f;
      let toR = r - near;
      let apart = dot(toR, toR);
      if (apart > 1e-5) {
        edge = min(edge, dot(0.5 * (near + r), normalize(toR)));
        neighbour = min(neighbour, apart);
      }
    }
  }
  return Cell(edge, near, 0.5 * sqrt(neighbour), nearHash);
}

// \`rgb\` at coverage \`a\` laid over the premultiplied \`under\`; premultiplied.
fn over(under: vec4f, rgb: vec3f, a: f32) -> vec4f {
  let k = clamp(a, 0.0, 1.0);
  return vec4f(rgb * k, k) + under * (1.0 - k);
}

@fragment
fn fs(@builtin(position) position: vec4f) -> @location(0) vec4f {
  // \`scale\` cells across the shorter side, centred, so the cells keep their shape at any aspect.
  let side = min(u.resolution.x, u.resolution.y);
  let scale = max(u.scale, 0.5);
  let p = (position.xy - 0.5 * u.resolution) / side * scale;
  // One pixel, in cells: the outlines' antialiasing.
  let px = scale / side;
  let c = voronoi(p);

  // The bubble: a circle round the cell's point, \`size\` times the cell's radius, flattened by the
  // cell's walls where it presses against a neighbour. \`inside\` is the distance in from its
  // outline (negative outside it, where the background shows).
  let radial = length(c.offset);
  let bubble = max(c.radius * u.size, 1e-5);
  let inside = min(bubble - radial, c.edge);
  let coverage = clamp(inside / px + 0.5, 0.0, 1.0);

  // The bubble as a glass dome: s runs from 0 at its point to 1 at its circle.
  let s = min(radial / bubble, 1.0);
  let outward = -c.offset / max(radial, 1e-5);
  let n = vec3f(outward * s, sqrt(max(1.0 - s * s, 0.0)));
  let light = normalize(LIGHT);
  let halfway = normalize(light + vec3f(0.0, 0.0, 1.0));
  let lambert = max(dot(n, light), 0.0);
  let edgeOn = (1.0 - n.z) * (1.0 - n.z);
  // A little brightness variation from bubble to bubble.
  let shade = 0.88 + 0.24 * f32(c.hash.y & 255u) / 255.0;

  let bg = u.background;
  var color = vec4f(bg.rgb * bg.a, bg.a);

  // Tinted glass: clear face-on, denser where it is seen edge-on.
  let body = clamp(u.tint.rgb * shade * (0.7 + 0.45 * lambert), vec3f(0.0), vec3f(1.0));
  color = over(color, body, coverage * u.tint.a * mix(0.3, 0.85, edgeOn));

  // Light that passed through the bubble, gathered on its side away from the light.
  let away = max(dot(n.xy, -normalize(light.xy)), 0.0);
  let caustic = 0.45 * away * away * (1.0 - smoothstep(0.8, 1.0, s));
  color = over(color, u.highlight.rgb, coverage * u.highlight.a * caustic);

  // The bright film round the outline.
  let film = 1.0 - smoothstep(0.0, max(u.rimWidth, 0.0) + px, inside);
  color = over(color, u.highlight.rgb, coverage * u.highlight.a * film * film);

  // The glint.
  let glint = GLINT * pow(max(dot(n, halfway), 0.0), 48.0);
  color = over(color, u.highlight.rgb, coverage * u.highlight.a * glint);

  // Premultiplied, as the canvas (alphaMode "premultiplied") expects; opaque over an opaque
  // background.
  return color;
}
`;

const COLOR_KEYS = ["tint", "highlight", "background"] as const;

/** Draws the glass bubbles into any target; one instance per device. */
export class GlassBubbles implements ShaderRenderer<GlassBubblesSettings> {
  readonly #uniforms: UniformBuffer<typeof PARAM_FIELDS>;
  readonly #pass: FullscreenPass;
  readonly #bindGroup: GPUBindGroup;
  // The browser parses each colour setting (any CSS colour) into a probe's computed style.
  readonly #probes = new ColorProbes(COLOR_KEYS);

  constructor(device: GPUDevice) {
    const label = "glass bubbles";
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

  update(settings: GlassBubblesSettings) {
    const { scale, size, rimWidth, drift } = settings;
    this.#uniforms.set({ scale, size, rimWidth, drift });
    this.#probes.set(settings);
  }

  /**
   * The colours as the shader gets them, or null while the tint or highlight is invalid (the
   * background may be transparent). Read every frame, to follow CSS variables.
   */
  #colors() {
    const { tint, highlight, background } = this.#probes.read();
    if (!tint || !highlight) return null;
    // Premultiplied later, in the shader; all zero when transparent.
    return { tint, highlight, background: background ?? [0, 0, 0, 0] };
  }

  draw(encoder: GPUCommandEncoder, target: Target, phase: number) {
    const colors = this.#colors();
    if (!colors) {
      clearTarget(encoder, target);
      return false;
    }
    this.#uniforms.set({
      ...colors,
      resolution: [target.width, target.height],
      // Wrapped, so phase 1 draws exactly what phase 0 does.
      time: phase - Math.floor(phase),
    });
    this.#uniforms.upload();
    this.#pass.draw(encoder, target, [this.#bindGroup]);
    return true;
  }

  /** The colours as the shader got them: the browser's parse of the settings, sRGB channels 0–1. */
  resolved() {
    return { colors: this.#colors() };
  }

  destroy() {
    this.#uniforms.destroy();
    this.#probes.remove();
  }
}
