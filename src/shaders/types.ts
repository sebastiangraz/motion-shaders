// What every shader style provides, so the canvas (src/Shader.tsx), the panel and the video
// export (src/export) work with any of them. Each style lives in its own folder here and is
// listed in ./index.ts.
//
// Members are declared as methods so that a ShaderDefinition<ItsSettings> is assignable to
// ShaderDefinition: the page only ever hands a shader the settings it was given as its own.
import type { ReactNode } from "react";
import type { Target } from "../gpu/index.ts";

/** Settings every shader has; the rest are its own. */
export interface ShaderSettings {
  /** Seconds per animation cycle. The animation loops seamlessly once per cycle. */
  cycle: number;
}

/** Draws one shader's frames into any target, a canvas or an offscreen texture; one per device. */
export interface ShaderRenderer<S extends ShaderSettings = ShaderSettings> {
  /** Takes the settings: before the first frame, and again whenever they change. */
  update(settings: S): void;
  /**
   * Records the frame at `phase` of the cycle (0 at its start, 1 back at the start) into
   * `target`, replacing what was there. Frame 0 and frame 1 must be the same image.
   * While the settings can't be drawn (an invalid colour, say) it clears `target` to
   * transparent and returns false.
   */
  draw(encoder: GPUCommandEncoder, target: Target, phase: number): boolean;
  /**
   * What the last frame was drawn from beyond the settings themselves, such as colours as
   * the browser parsed them. Saved with an export, so it can be rendered again.
   */
  resolved?(): Record<string, unknown>;
  destroy(): void;
}

export interface ShaderControlsProps<S extends ShaderSettings = ShaderSettings> {
  settings: S;
  /** Merged into the settings, as setState would. */
  onChange: (changes: Partial<S>) => void;
}

export interface ShaderDefinition<S extends ShaderSettings = ShaderSettings> {
  /**
   * Stable and unique: the panel's value for it, and the start of its exports' file names.
   * Lowercase letters, digits and hyphens.
   */
  readonly id: string;
  /** Its name in the panel's shader list. */
  readonly label: string;
  /** Its settings when the page opens. */
  readonly defaults: S;
  create(device: GPUDevice): ShaderRenderer<S>;
  /** Its own sections of the panel (see src/panel.tsx), shown under the shader list. */
  Controls(props: ShaderControlsProps<S>): ReactNode;
}
