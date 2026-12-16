/** A compute shader and its pipeline. */
export class ComputeKernel {
  readonly pipeline: GPUComputePipeline;

  constructor(
    device: GPUDevice,
    {
      label,
      code,
      bindGroupLayouts,
      entryPoint = "main",
    }: {
      label: string;
      code: string;
      bindGroupLayouts: GPUBindGroupLayout[];
      entryPoint?: string;
    },
  ) {
    this.pipeline = device.createComputePipeline({
      label,
      layout: device.createPipelineLayout({ label, bindGroupLayouts }),
      compute: {
        module: device.createShaderModule({ label, code }),
        entryPoint,
      },
    });
  }

  /** Records a compute pass that runs `workgroups` (x, y, z) workgroups. */
  dispatch(
    encoder: GPUCommandEncoder,
    bindGroups: GPUBindGroup[],
    workgroups: readonly [number, number?, number?],
  ) {
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.pipeline);
    bindGroups.forEach((group, i) => pass.setBindGroup(i, group));
    pass.dispatchWorkgroups(...workgroups);
    pass.end();
  }
}

/**
 * Workgroups for `count` invocations of a kernel with 1-D workgroups of `size`, spread over y
 * once x reaches the device's per-dimension limit. In WGSL the invocation's index is then
 * `id.x + id.y * groups.x * size` (`global_invocation_id`, `num_workgroups`); skip indices
 * past the end.
 */
export const linearWorkgroups = (
  device: GPUDevice,
  count: number,
  size: number,
): [number, number] => {
  const total = Math.ceil(count / size);
  const x = Math.min(total, device.limits.maxComputeWorkgroupsPerDimension);
  return [x, Math.ceil(total / x)];
};
