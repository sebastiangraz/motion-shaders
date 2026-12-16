// Animated two-colour mesh gradient with drifting blobs, domain warp and grain.
import type { ShaderDefinition, ShaderSettings } from "../types.ts";
import { MeshGradientControls } from "./Controls.tsx";
import { MeshGradient, SHADER_TUNING, type ShaderTuning } from "./meshGradient.ts";

export interface MeshGradientSettings extends ShaderSettings {
  /** Any CSS colour. */
  color: string;
  color2: string;
  /** Shows wherever the mesh fades out; `transparent` lets the page show through. */
  background: string;
  tuning: ShaderTuning;
}

export const meshGradient: ShaderDefinition<MeshGradientSettings> = {
  id: "mesh-gradient",
  label: "Mesh Gradient",
  defaults: {
    color: "#001910",
    color2: "#D0FF6B",
    // The page's background, so the default look is what it was with a transparent one.
    background: "#FAFBE4",
    cycle: 20,
    tuning: SHADER_TUNING,
  },
  create: (device) => new MeshGradient(device),
  Controls: MeshGradientControls,
};
