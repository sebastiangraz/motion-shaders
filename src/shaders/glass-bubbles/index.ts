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
  /** Big bubbles across the shorter side: zooms the whole scene. */
  scale: number;
  /** The big bubbles' size: 1 just touches the nearest neighbour; larger ones press flat. */
  size: number;
  /** How thoroughly smaller bubbles fill the gaps between big ones, 0–1. */
  fill: number;
  /** Picks the arrangement. */
  seed: number;
  /** How far each bubble wanders over a cycle, in its own radii. */
  drift: number;
  /** How much smooth noise bends the outlines, 0–1, and the size of its features. */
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
  /** The water between pressed bubbles. */
  gap: number;
  /** The dark outline's width and strength (0–1). */
  line: number;
  outline: number;
  /** The bright fringe round each bubble: strength (0–1) and width. */
  glow: number;
  glowWidth: number;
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
    cycle: 16,
    scale: 2,
    size: 1.2,
    fill: 0.06,
    seed: 1,
    drift: 0.08,
    noise: 0.5,
    noiseScale: 0.4,
    refraction: 0.8,
    rim: 0.06,
    smoothing: 1,
    gap: 0.005,
    line: 0.004,
    outline: 0.85,
    glow: 0,
    glowWidth: 0.0035,
  },
  create: (device) => new GlassBubbles(device),
  Controls: GlassBubblesControls,
};
