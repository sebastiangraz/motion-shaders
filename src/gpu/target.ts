/** Where a render pass draws: a canvas' current texture or an offscreen one. */
export interface Target {
  readonly view: GPUTextureView;
  readonly format: GPUTextureFormat;
  readonly width: number;
  readonly height: number;
}

export const textureTarget = (texture: GPUTexture): Target => ({
  view: texture.createView(),
  format: texture.format,
  width: texture.width,
  height: texture.height,
});

/** Starts a render pass on `target` that first clears it, to transparent by default. */
export const beginPass = (
  encoder: GPUCommandEncoder,
  target: Target,
  clearValue: GPUColor = [0, 0, 0, 0],
): GPURenderPassEncoder =>
  encoder.beginRenderPass({
    colorAttachments: [
      { view: target.view, loadOp: "clear", storeOp: "store", clearValue },
    ],
  });

export const clearTarget = (
  encoder: GPUCommandEncoder,
  target: Target,
  clearValue?: GPUColor,
) => beginPass(encoder, target, clearValue).end();
