import { beginPass, type Target } from "./target.ts";

// One triangle that covers the whole target: (-1, -1), (3, -1), (-1, 3) in clip space.
const VERTEX = /* wgsl */ `
@vertex
fn fullscreenVertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

/**
 * A fragment shader run once per pixel of a target: gradients, post-processing, ray marching.
 * `code` holds the fragment entry point, which takes `@builtin(position)` (pixel centres,
 * origin top left). Pipelines are made per target format, so one pass can draw to a canvas
 * and to an offscreen texture of another format with the same bind groups.
 */
export class FullscreenPass {
  readonly #device: GPUDevice;
  readonly #label: string;
  readonly #module: GPUShaderModule;
  readonly #layout: GPUPipelineLayout;
  readonly #entryPoint: string;
  readonly #pipelines = new Map<GPUTextureFormat, GPURenderPipeline>();

  constructor(
    device: GPUDevice,
    {
      label,
      code,
      bindGroupLayouts,
      entryPoint = "fs",
    }: {
      label: string;
      code: string;
      bindGroupLayouts: GPUBindGroupLayout[];
      entryPoint?: string;
    },
  ) {
    this.#device = device;
    this.#label = label;
    this.#module = device.createShaderModule({ label, code: VERTEX + code });
    this.#layout = device.createPipelineLayout({ label, bindGroupLayouts });
    this.#entryPoint = entryPoint;
  }

  pipeline(format: GPUTextureFormat): GPURenderPipeline {
    let pipeline = this.#pipelines.get(format);
    if (!pipeline) {
      pipeline = this.#device.createRenderPipeline({
        label: `${this.#label} (${format})`,
        layout: this.#layout,
        vertex: { module: this.#module, entryPoint: "fullscreenVertex" },
        fragment: {
          module: this.#module,
          entryPoint: this.#entryPoint,
          targets: [{ format }],
        },
      });
      this.#pipelines.set(format, pipeline);
    }
    return pipeline;
  }

  /** Records the pass: `target` is cleared, then every pixel gets the shader's output. */
  draw(
    encoder: GPUCommandEncoder,
    target: Target,
    bindGroups: GPUBindGroup[],
  ) {
    const pass = beginPass(encoder, target);
    pass.setPipeline(this.pipeline(target.format));
    bindGroups.forEach((group, i) => pass.setBindGroup(i, group));
    pass.draw(3);
    pass.end();
  }
}
