// Clear oil drops floating on water over a gradient backdrop: everything they show, they take
// from the backdrop.
import type { ShaderDefinition, ShaderSettings } from "../types.ts";
import { GlassBubblesControls } from "./Controls.tsx";
import { GlassBubbles } from "./glassBubbles.ts";

export interface GradientStop {
  /** Any CSS colour; its alpha is ignored. */
  color: string;
  /** Along the gradient, 0–100 (%). */
  position: number;
}

export interface GlassBubblesSettings extends ShaderSettings {
  /** The backdrop's colours, 2–6 of them; the bubbles take every colour they show from it. */
  stops: GradientStop[];
  gradient: "linear" | "radial";
  /** Linear: the direction, as CSS's (0° to the top, 90° to the right, 180° to the bottom). */
  angle: number;
  /** Radial: the centre, in % of the frame's width and height (may lie outside it). */
  centerX: number;
  centerY: number;
  /** Radial: where the last stop is, in % of the frame's shorter side. */
  radius: number;
  /** A fine grain over the frame, fixed to it, that varies the lightness: its strength (0–1), and
   * its features' size in pixels of a frame 1080 pixels on its shorter side (larger frames get the
   * same grain, only sharper). It breaks up banding, before and after a video's compression. */
  grain: number;
  grainSize: number;
  /** Big bubbles across the shorter side: zooms the whole scene. */
  scale: number;
  /** The big bubbles' size: 1 just touches the nearest neighbour; larger ones press flat. */
  size: number;
  /** How thoroughly smaller bubbles fill the gaps between big ones, 0–1; now and then one floats
   * inside a big one instead. */
  fill: number;
  /** Picks the arrangement. */
  seed: number;
  /** How far each bubble wanders over a cycle, in its own radii. */
  drift: number;
  /** How much smooth noise bends the outlines, 0–1, and the size of its features. Small bubbles
   * are spared most of it, as surface tension keeps them round. */
  noise: number;
  noiseScale: number;
  // The rest are lengths in world units (a unit being the big bubbles' spacing) or strengths.
  /** How far the rims bend the view: the backdrop's depth below the drops. */
  refraction: number;
  /** The curved rim's width: bubbles smaller than it are domes. */
  rim: number;
  /** The rim's profile, 0–1: a circular arc at 0; at 1 its curvature eases in and out, like a
   * squircle's corner, so neither where it starts nor where it ends shows. */
  smoothing: number;
  /** How far each big bubble's refractive index strays from the rest's, either way (0–1), so
   * some bend the view more than others. */
  refractionSpread: number;
  /** Where two bubbles overlap, how far below the upper one the lower one lies (0–1): how far the
   * upper one's lens bends the view of the lower one. */
  interRefraction: number;
  /** The range the water between two pressed bubbles is drawn from, for each pair. Where it comes
   * out negative they overlap instead, one a little above the other. */
  gapMin: number;
  gapMax: number;
  /** The dark outline's width and strength (0–1). */
  line: number;
  outline: number;
}

export const glassBubbles: ShaderDefinition<GlassBubblesSettings> = {
  id: "glass-bubbles",
  label: "Glass Bubbles",
  defaults: {
    stops: [
      { color: "#E6E68E", position: 0 },
      { color: "#C9CB45", position: 25 },
      { color: "#8FAB0A", position: 50 },
      { color: "#4E7A02", position: 72 },
      { color: "#163F00", position: 100 },
    ],
    gradient: "radial",
    angle: 180,
    centerX: 50,
    centerY: 110,
    radius: 130,
    grain: 0.2,
    grainSize: 1.25,
    cycle: 16,
    scale: 2,
    size: 1.2,
    fill: 0.06,
    seed: 1,
    drift: 0.08,
    noise: 0.5,
    noiseScale: 1,
    refraction: 0.72,
    rim: 0.24,
    smoothing: 0.2,
    refractionSpread: 0.3,
    interRefraction: 0.2,
    gapMin: -0.05,
    gapMax: 0.02,
    line: 0.004,
    outline: 0.85,
  },
  create: (device) => new GlassBubbles(device),
  Controls: GlassBubblesControls,
};
