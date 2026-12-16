// A thin layer over WebGPU for this project's shaders: one shared device, WGSL structs laid out
// from TypeScript, full-screen fragment passes, compute kernels, render targets (canvas or
// texture) and readback. Passes record into a command encoder the caller submits, so several
// passes (render, compute, copies) chain within one frame.
export { animate } from "./animate.ts";
export { CanvasSurface } from "./canvas.ts";
export { ComputeKernel, linearWorkgroups } from "./compute.ts";
export { getDevice } from "./device.ts";
export { FullscreenPass } from "./fullscreen.ts";
export { Readback } from "./readback.ts";
export {
  defineStruct,
  UniformBuffer,
  type FieldType,
  type Fields,
  type Struct,
  type StructValues,
} from "./struct.ts";
export {
  beginPass,
  clearTarget,
  textureTarget,
  type Target,
} from "./target.ts";
