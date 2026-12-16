// Drifting Voronoi bubbles shaded as tinted glass, with bright walls and a glint.
import type { ShaderDefinition, ShaderSettings } from "../types.ts";
import { GlassBubblesControls } from "./Controls.tsx";
import { GlassBubbles } from "./glassBubbles.ts";

export interface GlassBubblesSettings extends ShaderSettings {
  /** The glass (any CSS colour); a translucent one makes it clearer. */
  tint: string;
  /** The walls' film, the glint and the light gathered inside each bubble. */
  highlight: string;
  /** Seen through the glass; `transparent` lets the page show through. */
  background: string;
  /** Bubbles across the shorter side of the image. */
  scale: number;
  /**
   * Each bubble's radius, in multiples of the distance from its centre to its cell's nearest
   * wall: 1 makes round bubbles that just touch; larger ones press flat into foam.
   */
  size: number;
  /** How far the bright film round each bubble's outline reaches in, in cells. */
  rimWidth: number;
  /** How far each bubble wanders over a cycle, in cells (0–0.5). */
  drift: number;
}

export const glassBubbles: ShaderDefinition<GlassBubblesSettings> = {
  id: "glass-bubbles",
  label: "Glass Bubbles",
  defaults: {
    tint: "#5FC4EE",
    highlight: "#F4FBFF",
    background: "#0B1A2E",
    cycle: 16,
    scale: 5,
    size: 1.3,
    rimWidth: 0.05,
    drift: 0.3,
  },
  create: (device) => new GlassBubbles(device),
  Controls: GlassBubblesControls,
};
