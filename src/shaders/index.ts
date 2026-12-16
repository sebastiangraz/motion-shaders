// Every shader style the page offers, in the order of the panel's list; the first is shown on
// load. To add one, give it a folder here with a ShaderDefinition (see ./types.ts) and list it.
import { chromatography } from "./chromatography/index.ts";
import { glassBubbles } from "./glass-bubbles/index.ts";
import { meshGradient } from "./mesh-gradient/index.ts";
import type { ShaderDefinition } from "./types.ts";

const SHADERS: readonly ShaderDefinition[] = [meshGradient, glassBubbles, chromatography];

// In dev the list is live. This module accepts hot updates to itself, which an edit to any
// shader's files leads to, so the page swaps the new code in without reloading: src/Shader.tsx
// gives a changed definition a new renderer, and the settings and the animation carry on. Each
// update runs a new copy of this module, which hands its list to the first copy's subscribers
// through import.meta.hot.data.
type Live = { shaders: readonly ShaderDefinition[]; listeners: Set<() => void> };
const live: Live = import.meta.hot?.data.live ?? { shaders: SHADERS, listeners: new Set() };
live.shaders = SHADERS;
if (import.meta.hot) {
  import.meta.hot.data.live = live;
  import.meta.hot.accept();
  for (const listener of live.listeners) listener();
}

/** The shaders as they are now: a new list, with new definitions, after each hot update. */
export const getShaders = () => live.shaders;

/** Calls `listener` after each hot update until the returned function is called. */
export const subscribeShaders = (listener: () => void) => {
  live.listeners.add(listener);
  return () => void live.listeners.delete(listener);
};

export type {
  ShaderControlsProps,
  ShaderDefinition,
  ShaderRenderer,
  ShaderSettings,
} from "./types.ts";
