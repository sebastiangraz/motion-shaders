// Pigment spreading through wet paper, as in paper chromatography: a drop lands and blooms
// outwards (or a front climbs a strip), its pigments separating into bands of colour behind a
// dark tide line at the wet front.
import type { ShaderDefinition, ShaderSettings } from "../types.ts";
import { Chromatography } from "./chromatography.ts";
import { ChromatographyControls } from "./Controls.tsx";

export interface PigmentStop {
  /** Any CSS colour, as the pigment looks on white paper; its alpha is ignored. */
  color: string;
  /** From the drop's centre (0) to the wet front (100), in %. */
  position: number;
}

export interface ChromatographySettings extends ShaderSettings {
  /** The pigments' colours from the centre to the front, 2–6 of them. */
  stops: PigmentStop[];
  /** The paper's colour. */
  paper: string;
  /** A drop that blooms out round (sphere), or a front that climbs from one edge (linear). */
  shape: "sphere" | "linear";
  /** Sphere: where the drop lands, in % of the frame's width and height. */
  centerX: number;
  centerY: number;
  /** Sphere: the front's radius when its cycle ends, in % of the frame's shorter side. */
  size: number;
  /** Linear: the direction the front travels, as CSS's (0° up, 90° right, 180° down). */
  angle: number;
  /** Linear: how far the front has climbed when its cycle ends, in % of the frame along `angle`. */
  reach: number;
  /** How the spread slows: the front's distance goes as time^spread. 0.5 is capillary flow
   * through paper (Washburn: fast, then ever slower); 1 is steady. */
  spread: number;
  /** Each cycle a new drop lands; how long the last bloom takes to fade, in cycles (0–1). */
  fade: number;
  /** How much of the last bloom's pigment the new drop washes away where it spreads (0–1). */
  wash: number;
  /** Large lobes in the outline: how far they reach out (0–1, a share of the distance
   * travelled), and their size, in shorter sides of the frame. */
  wobble: number;
  wobbleScale: number;
  /** The fine, ragged detail of the outline, where the fibres wick unevenly (0–1). */
  roughness: number;
  /** How irregular the bands of colour are: how far they stray (0–1, a share of the distance
   * travelled), and the size of their features, in shorter sides of the frame. */
  bleed: number;
  bleedScale: number;
  /** Streaks along the flow, where fibres channel the pigment (0–1). */
  streaks: number;
  /** Paint wicking along the paper's fibres, so the bands' boundaries fray into fuzzy hairs and
   * tangles, and the shape's own outline into hairs: its strength (0–1), and a fibre's width in
   * pixels of a frame 1080 pixels on its shorter side. */
  feather: number;
  featherSize: number;
  /** How far the pigments' own fronts separate, -1–1: the further from 0, the more the
   * pigments absorbing red, green and blue lag behind each other, so the bands and the edge
   * split into colours. Positive lets the yellows run furthest, negative the blues. */
  separation: number;
  /** The dark tide line where pigment piles up at the front: its strength (0–1) and its width, in
   * % of the frame's shorter side. */
  edge: number;
  edgeWidth: number;
  /** The paper's relief, lit from the top left (0–1), and the size of its tooth in pixels of a
   * frame 1080 pixels on its shorter side (larger frames get the same paper, only sharper). */
  texture: number;
  textureSize: number;
  /** How much pigment settles in the paper's hollows (0–1). */
  granulation: number;
  /** Picks the paper: the outline, the bands and the tooth. */
  seed: number;
}

export const chromatography: ShaderDefinition<ChromatographySettings> = {
  id: "chromatography",
  label: "Chromatography",
  defaults: {
    stops: [
      { color: "#318F96", position: 0 },
      { color: "#F4B9C9", position: 35 },
      { color: "#B83400", position: 64 },
      { color: "#252900", position: 88 },
      { color: "#BD9D00", position: 100 },
    ],
    paper: "#F2F2ED",
    shape: "sphere",
    centerX: 50,
    centerY: 50,
    size: 67,
    angle: 0,
    reach: 90,
    cycle: 6,
    spread: 0.64,
    fade: 1,
    wash: 0.8,
    wobble: 0.2,
    wobbleScale: 0.5,
    roughness: 0.5,
    bleed: 0.25,
    bleedScale: 0.17,
    streaks: 0.35,
    feather: 0.25,
    featherSize: 1.4,
    separation: 0.06,
    edge: 0,
    edgeWidth: 0.4,
    texture: 0.65,
    textureSize: 3,
    granulation: 0.25,
    seed: 1,
  },
  create: (device) => new Chromatography(device),
  Controls: ChromatographyControls,
};
