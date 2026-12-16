import { textureTarget, type Target } from "./target.ts";

/**
 * A canvas drawn with WebGPU. Its drawing buffer follows the canvas' CSS size times the
 * device pixel ratio (capped at `maxPixelRatio`).
 */
export class CanvasSurface {
  readonly format: GPUTextureFormat;
  readonly #context: GPUCanvasContext;
  readonly #observer: ResizeObserver;

  constructor(
    device: GPUDevice,
    canvas: HTMLCanvasElement,
    {
      maxPixelRatio = Infinity,
      // Premultiplied, as WebGL canvases are by default.
      alphaMode = "premultiplied",
    }: { maxPixelRatio?: number; alphaMode?: GPUCanvasAlphaMode } = {},
  ) {
    // TypeScript's DOM lib has no getContext("webgpu") overload yet.
    const context = canvas.getContext("webgpu") as GPUCanvasContext | null;
    if (!context) throw new Error("The canvas already has another context");
    this.#context = context;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format: this.format, alphaMode });

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio ?? 1, maxPixelRatio);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w === 0 || h === 0) return;
      canvas.width = Math.max(1, Math.floor(w * dpr));
      canvas.height = Math.max(1, Math.floor(h * dpr));
    };
    this.#observer = new ResizeObserver(resize);
    this.#observer.observe(canvas);
    resize();
  }

  /** This frame's target: the texture the canvas shows once the frame's work is submitted. */
  target(): Target {
    return textureTarget(this.#context.getCurrentTexture());
  }

  destroy() {
    this.#observer.disconnect();
    this.#context.unconfigure();
  }
}
