// A WGSL struct declared once in TypeScript: its WGSL source and its byte layout come from the
// same field list, so the shader and the code that fills its buffer cannot disagree.

// Alignment and size per WGSL's memory layout rules. Add types here as shaders need them.
const TYPES = {
  f32: { align: 4, size: 4, scalar: "f32", count: 1 },
  i32: { align: 4, size: 4, scalar: "i32", count: 1 },
  u32: { align: 4, size: 4, scalar: "u32", count: 1 },
  vec2f: { align: 8, size: 8, scalar: "f32", count: 2 },
  vec3f: { align: 16, size: 12, scalar: "f32", count: 3 },
  vec4f: { align: 16, size: 16, scalar: "f32", count: 4 },
} as const;

export type FieldType = keyof typeof TYPES;
export type Fields = Record<string, FieldType>;

type Value<T extends FieldType> = (typeof TYPES)[T]["count"] extends 1
  ? number
  : ArrayLike<number>;
export type StructValues<F extends Fields> = { [K in keyof F]: Value<F[K]> };

export interface Struct<F extends Fields> {
  readonly name: string;
  /** The `struct` declaration, for the shader's source. */
  readonly wgsl: string;
  /** Bytes, rounded up to the struct's alignment. */
  readonly size: number;
  /** Writes the given fields' values into `view` at their offsets. */
  write(view: DataView, values: Partial<StructValues<F>>): void;
}

const roundUp = (n: number, multiple: number) =>
  Math.ceil(n / multiple) * multiple;

const SETTERS = {
  f32: (view: DataView, offset: number, v: number) =>
    view.setFloat32(offset, v, true),
  i32: (view: DataView, offset: number, v: number) =>
    view.setInt32(offset, v, true),
  u32: (view: DataView, offset: number, v: number) =>
    view.setUint32(offset, v, true),
};

export const defineStruct = <const F extends Fields>(
  name: string,
  fields: F,
): Struct<F> => {
  let end = 0;
  let align = 1;
  const layout = new Map(
    Object.entries(fields).map(([key, type]) => {
      const t = TYPES[type];
      const offset = roundUp(end, t.align);
      end = offset + t.size;
      align = Math.max(align, t.align);
      return [key, { type, offset, ...t }];
    }),
  );

  const members = [...layout].map(([key, f]) => `  ${key}: ${f.type},`);
  return {
    name,
    wgsl: `struct ${name} {\n${members.join("\n")}\n}\n`,
    size: roundUp(end, align),
    write(view, values) {
      for (const [key, value] of Object.entries(values)) {
        const f = layout.get(key);
        if (!f) throw new Error(`${name} has no field ${key}`);
        const set = SETTERS[f.scalar];
        if (typeof value === "number") set(view, f.offset, value);
        else {
          for (let i = 0; i < f.count; i++) {
            set(view, f.offset + i * 4, (value as ArrayLike<number>)[i]);
          }
        }
      }
    },
  };
};

/** A uniform buffer holding one `Struct`, uploaded only when its values change. */
export class UniformBuffer<F extends Fields> {
  readonly buffer: GPUBuffer;
  readonly #device: GPUDevice;
  readonly #struct: Struct<F>;
  readonly #data: ArrayBuffer;
  readonly #view: DataView;
  #dirty = true;

  constructor(device: GPUDevice, struct: Struct<F>, label = struct.name) {
    this.#device = device;
    this.#struct = struct;
    // Uniform buffer bindings are sized in 16-byte steps.
    this.#data = new ArrayBuffer(roundUp(struct.size, 16));
    this.#view = new DataView(this.#data);
    this.buffer = device.createBuffer({
      label,
      size: this.#data.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  set(values: Partial<StructValues<F>>) {
    this.#struct.write(this.#view, values);
    this.#dirty = true;
  }

  /** Sends the values set since the last upload; call before submitting work that reads them. */
  upload() {
    if (!this.#dirty) return;
    this.#device.queue.writeBuffer(this.buffer, 0, this.#data);
    this.#dirty = false;
  }

  destroy() {
    this.buffer.destroy();
  }
}
