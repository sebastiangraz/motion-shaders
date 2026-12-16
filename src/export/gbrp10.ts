import { ComputeKernel, linearWorkgroups, Readback } from "../gpu/index.ts";

const WORKGROUP = 256;

const CODE = /* wgsl */ `
@group(0) @binding(0) var frame: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> planes: array<u32>;

// Sample s of the frame in gbrp10le order: plane (G, B, R), then row from the top, then column.
fn sample(s: u32) -> u32 {
  let size = textureDimensions(frame);
  let n = size.x * size.y;
  if (s >= 3u * n) { return 0u; } // padding after the last sample
  let plane = s / n;
  let i = s % n;
  let c = textureLoad(frame, vec2u(i % size.x, i / size.x), 0);
  var v = c.r;
  if (plane == 0u) { v = c.g; } else if (plane == 1u) { v = c.b; }
  return u32(round(saturate(v) * 1023.0));
}

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let word = id.x + id.y * groups.x * ${WORKGROUP}u;
  if (word >= arrayLength(&planes)) { return; }
  // Two little-endian 16-bit samples per word.
  planes[word] = sample(2u * word) | (sample(2u * word + 1u) << 16u);
}
`;

/**
 * Packs a float frame into gbrp10le, ffmpeg's planar 10-bit RGB: planes G, B, R, each the
 * pixels in row order as little-endian 16-bit samples of 0–1023, rounded to nearest. Alpha is
 * dropped, so premultiplied colour comes out as if over black.
 */
export class Gbrp10Packer {
  /** Bytes in one packed frame. */
  readonly bytes: number;
  readonly #kernel: ComputeKernel;
  readonly #bindGroup: GPUBindGroup;
  readonly #workgroups: [number, number];
  readonly #planes: GPUBuffer;
  readonly #readback: Readback;

  constructor(device: GPUDevice, frame: GPUTexture) {
    const label = "gbrp10le packer";
    const samples = frame.width * frame.height * 3;
    const words = Math.ceil(samples / 2);
    this.bytes = samples * 2;

    const layout = device.createBindGroupLayout({
      label,
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.COMPUTE,
          texture: { sampleType: "unfilterable-float" },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.COMPUTE,
          buffer: { type: "storage" },
        },
      ],
    });
    this.#kernel = new ComputeKernel(device, {
      label,
      code: CODE,
      bindGroupLayouts: [layout],
    });
    this.#planes = device.createBuffer({
      label,
      size: words * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    this.#readback = new Readback(device, words * 4, label);
    this.#bindGroup = device.createBindGroup({
      label,
      layout,
      entries: [
        { binding: 0, resource: frame.createView() },
        { binding: 1, resource: { buffer: this.#planes } },
      ],
    });
    this.#workgroups = linearWorkgroups(device, words, WORKGROUP);
  }

  /** Records packing the frame and copying it out; `read()` it once submitted. */
  encode(encoder: GPUCommandEncoder) {
    this.#kernel.dispatch(encoder, [this.#bindGroup], this.#workgroups);
    this.#readback.copy(encoder, this.#planes);
  }

  async read(): Promise<Uint8Array<ArrayBuffer>> {
    return (await this.#readback.read()).subarray(0, this.bytes);
  }

  destroy() {
    this.#planes.destroy();
    this.#readback.destroy();
  }
}
