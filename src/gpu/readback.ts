/** Reads a GPU buffer's first `size` bytes back to the CPU through a reusable staging buffer. */
export class Readback {
  readonly size: number;
  readonly #staging: GPUBuffer;

  constructor(device: GPUDevice, size: number, label = "readback") {
    this.size = size;
    this.#staging = device.createBuffer({
      label,
      size,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
  }

  /** Records the copy. `source` needs `COPY_SRC` usage; `size` must be a multiple of 4. */
  copy(encoder: GPUCommandEncoder, source: GPUBuffer) {
    encoder.copyBufferToBuffer(source, 0, this.#staging, 0, this.size);
  }

  /** Once the copy is submitted: waits for it and returns the bytes, which the caller owns. */
  async read(): Promise<Uint8Array<ArrayBuffer>> {
    await this.#staging.mapAsync(GPUMapMode.READ);
    const bytes = new Uint8Array(this.#staging.getMappedRange()).slice();
    this.#staging.unmap();
    return bytes;
  }

  destroy() {
    this.#staging.destroy();
  }
}
