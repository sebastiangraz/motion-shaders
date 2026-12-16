// Dev only: renders whole cycles of the mesh gradient offscreen and streams them, frame by frame,
// to the dev server (vite/videoExport.ts), whose ffmpeg writes lossless 10-bit HEVC. The server
// then decodes the file again, and every decoded frame is checked against the one sent.
import { getDevice, textureTarget } from "../gpu/index.ts";
import {
  ColorProbes,
  MeshGradient,
  parseSpeed,
  SHADER_TUNING,
  type ColorProps,
  type ShaderTuning,
} from "../meshGradient.ts";
import { Gbrp10Packer } from "./gbrp10.ts";

/** The `Shader` props that decide what the video shows. */
export interface ExportSettings extends ColorProps {
  speed: string;
  tuning?: Partial<ShaderTuning>;
}

export interface ExportOptions {
  width: number;
  height: number;
  fps: number;
  /** Whole cycles to render, 1 by default; the video loops seamlessly either way. */
  cycles?: number;
  /** x265 preset: slower ones make smaller files. Every preset is lossless. */
  preset?: string;
  /** Called as ffmpeg accepts frames. */
  onProgress?: (frames: number, total: number) => void;
  signal?: AbortSignal;
}

export interface ExportResult {
  /** Where ffmpeg wrote the video, on the dev server's machine. */
  file: string;
  bytes: number;
  frames: number;
  /** ffmpeg's description of the video stream. */
  stream: string;
  /** Frames whose decoded pixels differ from the ones sent: empty when the round trip is exact. */
  mismatched: number[];
  seconds: number;
}

const API = "/__video-export";

const call = async <T = void>(path: string, init: RequestInit = {}) => {
  const response = await fetch(`${API}/${path}`, { method: "POST", ...init });
  if (!response.ok) throw new Error(await response.text());
  return (response.status === 204 ? undefined : await response.json()) as T;
};

const sha256 = async (bytes: Uint8Array<ArrayBuffer>) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

export const exportVideo = async (
  settings: ExportSettings,
  {
    width,
    height,
    fps,
    cycles = 1,
    preset = "medium",
    onProgress,
    signal,
  }: ExportOptions,
): Promise<ExportResult> => {
  const started = performance.now();
  // Frame `perCycle` would be frame 0 again, so the cycle is exactly `perCycle` frames long.
  const perCycle = Math.max(1, Math.round(parseSpeed(settings.speed) * fps));
  const frames = perCycle * cycles;

  const probes = new ColorProbes();
  probes.set(settings);
  const colors = probes.read();
  probes.remove();
  if (!colors) throw new Error("color and color2 must be valid CSS colours");

  const device = await getDevice();
  device.pushErrorScope("out-of-memory");
  device.pushErrorScope("validation");
  const mesh = new MeshGradient(device);
  mesh.setTuning({ ...SHADER_TUNING, ...settings.tuning });
  mesh.setColors(colors);
  // Full float precision here; the packer rounds to 10 bits.
  const texture = device.createTexture({
    label: "export frame",
    size: [width, height],
    format: "rgba32float",
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
  const target = textureTarget(texture);
  const packer = new Gbrp10Packer(device, texture);

  const render = (frame: number) => {
    const encoder = device.createCommandEncoder();
    mesh.draw(encoder, target, (frame % perCycle) / perCycle);
    packer.encode(encoder);
    device.queue.submit([encoder.finish()]);
    return packer.read();
  };

  let pixels = render(0);
  const errors = await Promise.all([
    device.popErrorScope(),
    device.popErrorScope(),
  ]);
  let id: string | undefined;
  try {
    const error = errors.find((e) => e !== null);
    if (error) throw new Error(`GPU: ${error.message}`);

    ({ id } = await call<{ id: string }>("start", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "mesh-gradient", width, height, fps, frames, preset }),
    }));

    const sent: string[] = [];
    let upload: Promise<void> = Promise.resolve();
    for (let frame = 0; frame < frames; frame++) {
      const bytes = await pixels;
      // Render the next frame while this one is hashed, sent and encoded.
      if (frame + 1 < frames) pixels = render(frame + 1);
      sent.push(await sha256(bytes));
      await upload;
      signal?.throwIfAborted();
      onProgress?.(frame, frames);
      upload = call(`frame?id=${id}`, { body: bytes });
    }
    await upload;
    onProgress?.(frames, frames);

    const result = await call<{
      file: string;
      bytes: number;
      stream: string;
      hashes: string[];
    }>(`finish?id=${id}`);
    const decoded = result.hashes;
    const mismatched = Array.from(
      { length: Math.max(frames, decoded.length) },
      (_, frame) => frame,
    ).filter((frame) => decoded[frame] !== sent[frame]);

    return {
      file: result.file,
      bytes: result.bytes,
      frames,
      stream: result.stream,
      mismatched,
      seconds: (performance.now() - started) / 1000,
    };
  } catch (error) {
    if (id) await call(`abort?id=${id}`).catch(() => {});
    throw error;
  } finally {
    // A frame may still be rendering if sending failed.
    await pixels.catch(() => {});
    mesh.destroy();
    packer.destroy();
    texture.destroy();
  }
};
