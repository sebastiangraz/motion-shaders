// Dev only: renders whole cycles of the mesh gradient offscreen and streams them, frame by frame,
// to the dev server (vite/videoExport.ts), whose ffmpeg writes them as one of EXPORT_FORMATS.
// ffmpeg also decodes what it wrote and measures every frame against the one sent; the result
// comes back as `check`.
// The settings the frames were rendered from are saved next to the video, to render it again.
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

/** The formats the dev server (vite/videoExport.ts) writes, by its ids for them. */
export type ExportFormat = "prores" | "h264" | "png";

export const EXPORT_FORMATS: { value: ExportFormat; label: string }[] = [
  { value: "prores", label: "ProRes 4444 XQ (.mov)" },
  { value: "h264", label: "H.264 (.mp4)" },
  { value: "png", label: "PNG sequence (16-bit)" },
];

export interface ExportOptions {
  /** ProRes 4444 XQ for editing, H.264 for anything that plays video, or lossless PNGs. */
  format?: ExportFormat;
  width: number;
  height: number;
  fps: number;
  /** Whole cycles to render, 1 by default; the video loops seamlessly either way. */
  cycles?: number;
  /** Called as ffmpeg accepts frames. */
  onProgress?: (frames: number, total: number) => void;
  signal?: AbortSignal;
}

/** How closely the decoded video matches the frames sent, as PSNR (dB) on 10-bit RGB. */
export interface ExportCheck {
  /** Every frame was measured, the output holds them all, and none is below `threshold`. */
  passed: boolean;
  /** Lowest acceptable PSNR; null when every frame must be identical (lossless formats). */
  threshold: number | null;
  /** null when every frame is identical to the one sent. */
  minPsnr: number | null;
  /** Of the frames that differ; null when none do. */
  meanPsnr: number | null;
  framesIdentical: number;
  /** Frames below the threshold. */
  framesBelow: number[];
  framesMeasured: number;
  framesInFile: number;
}

export interface ExportResult {
  /** Where ffmpeg wrote the video (a folder, for an image sequence), on the dev server's machine. */
  file: string;
  /** The format's name. */
  format: string;
  /** The settings the video was rendered from, and the check's results, next to it. */
  settingsFile: string;
  bytes: number;
  frames: number;
  /** ffmpeg's description of the video stream. */
  stream: string;
  check: ExportCheck;
  seconds: number;
}

const API = "/__video-export";

const call = async <T = void>(path: string, init: RequestInit = {}) => {
  const response = await fetch(`${API}/${path}`, { method: "POST", ...init });
  if (!response.ok) throw new Error(await response.text());
  return (response.status === 204 ? undefined : await response.json()) as T;
};

export const exportVideo = async (
  settings: ExportSettings,
  { format = "prores", width, height, fps, cycles = 1, onProgress, signal }: ExportOptions,
): Promise<ExportResult> => {
  const started = performance.now();
  // Frame `perCycle` would be frame 0 again, so the cycle is exactly `perCycle` frames long.
  const perCycle = Math.max(1, Math.round(parseSpeed(settings.speed) * fps));
  const frames = perCycle * cycles;
  const tuning = { ...SHADER_TUNING, ...settings.tuning };

  const probes = new ColorProbes();
  probes.set(settings);
  const colors = probes.read();
  probes.remove();
  if (!colors) throw new Error("color and color2 must be valid CSS colours");

  const device = await getDevice();
  device.pushErrorScope("out-of-memory");
  device.pushErrorScope("validation");
  const mesh = new MeshGradient(device);
  mesh.setTuning(tuning);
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

  const phase = (frame: number) => (frame % perCycle) / perCycle;
  const render = (frame: number) => {
    const encoder = device.createCommandEncoder();
    mesh.draw(encoder, target, phase(frame));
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
      body: JSON.stringify({
        name: "mesh-gradient",
        format,
        width,
        height,
        fps,
        frames,
        // Everything the frames depend on, to render them again.
        render: {
          props: {
            color: settings.color,
            color2: settings.color2,
            background: settings.background,
            speed: settings.speed,
          },
          tuning,
          // As the shader got them: the browser's parse of the props, sRGB channels 0–1.
          colors,
          cycles,
          framesPerCycle: perCycle,
          phase: "frame k is drawn at phase (k mod framesPerCycle) / framesPerCycle",
        },
      }),
    }));

    let upload: Promise<void> = Promise.resolve();
    for (let frame = 0; frame < frames; frame++) {
      const bytes = await pixels;
      // Render the next frame while this one is sent and encoded.
      if (frame + 1 < frames) pixels = render(frame + 1);
      await upload;
      signal?.throwIfAborted();
      onProgress?.(frame, frames);
      upload = call(`frame?id=${id}`, { body: bytes });
    }
    await upload;
    onProgress?.(frames, frames);

    const result = await call<Omit<ExportResult, "frames" | "seconds">>(
      `finish?id=${id}`,
    );
    return {
      ...result,
      frames,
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
