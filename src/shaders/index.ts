// Every shader style the page offers, in the order of the panel's list; the first is shown on
// load. To add one, give it a folder here with a ShaderDefinition (see ./types.ts) and list it.
import { glassBubbles } from "./glass-bubbles/index.ts";
import { meshGradient } from "./mesh-gradient/index.ts";
import type { ShaderDefinition } from "./types.ts";

export const SHADERS: readonly ShaderDefinition[] = [meshGradient, glassBubbles];

export type {
  ShaderControlsProps,
  ShaderDefinition,
  ShaderRenderer,
  ShaderSettings,
} from "./types.ts";
