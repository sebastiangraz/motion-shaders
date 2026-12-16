// Shows any of src/shaders on a full-page canvas, drawn with WebGPU (./gpu). From
// hatchet-marketing's src/components/Shader/Shader.tsx, made to draw whichever shader it is given:
// - the draw loop is built once and picks up changes to `shader` and `settings`, so the
//   animation keeps running (rebuilding it would restart the clock); a new `shader` gets a new
//   renderer in the same loop;
// - time advances per frame, so changing the cycle does not jump the animation;
// - the animation loops seamlessly once per `settings.cycle`.
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { animate, CanvasSurface, getDevice } from "./gpu/index.ts";
import type {
  ShaderDefinition,
  ShaderRenderer,
  ShaderSettings,
} from "./shaders/index.ts";
import styles from "./shader.module.css";

export interface ShaderProps {
  shader: ShaderDefinition;
  /** The shader's own settings, applied live. */
  settings: ShaderSettings;
  className?: string;
}

/** After the last `resize` event, wait this long before fading the canvas back in. */
const RESIZE_SHOW_DEBOUNCE_MS = 100;

type Live = { shader: ShaderDefinition; settings: ShaderSettings };

// Draws on `canvas` every frame until the returned function stops it.
const run = (
  device: GPUDevice,
  canvas: HTMLCanvasElement,
  liveRef: RefObject<Live>,
) => {
  const surface = new CanvasSurface(device, canvas, { maxPixelRatio: 2 });

  let shader: ShaderDefinition | null = null;
  let settings: ShaderSettings | null = null;
  let renderer: ShaderRenderer | null = null;
  let phase = 0;

  const stop = animate((dt) => {
    // Apply whatever changed since the last frame (everything, on the first).
    const next = liveRef.current;
    if (next.shader !== shader || !renderer) {
      renderer?.destroy();
      renderer = next.shader.create(device);
      shader = next.shader;
      settings = null;
    }
    if (next.settings !== settings) {
      renderer.update(next.settings);
      settings = next.settings;
    }
    // Advance by this frame's share of a cycle, so a new cycle length carries on from here.
    phase = (phase + dt / Math.max(next.settings.cycle, 1e-3)) % 1;

    const encoder = device.createCommandEncoder();
    renderer.draw(encoder, surface.target(), phase);
    device.queue.submit([encoder.finish()]);
  });

  return () => {
    stop();
    surface.destroy();
    renderer?.destroy();
  };
};

export const Shader = ({ shader, settings, className }: ShaderProps) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // The draw loop reads the latest props from here, so it is never rebuilt.
  const liveRef = useRef<Live>({ shader, settings });
  useLayoutEffect(() => {
    liveRef.current = { shader, settings };
  });

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let debounceTimer: number | undefined;
    // Track width separately so we can ignore height-only resize events.
    // Safari on iOS fires window.resize as the browser chrome (address bar)
    // animates in/out during scroll — only the viewport height changes in that
    // case. Hiding the canvas on every such event causes flickering while
    // scrolling past the shader.
    let prevWidth = window.innerWidth;

    const onWindowResize = () => {
      const nextWidth = window.innerWidth;
      if (nextWidth === prevWidth) return;
      prevWidth = nextWidth;

      canvas.classList.add(styles.resizeHidden);
      if (debounceTimer !== undefined) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        debounceTimer = undefined;
        canvas.classList.remove(styles.resizeHidden);
      }, RESIZE_SHOW_DEBOUNCE_MS);
    };

    window.addEventListener("resize", onWindowResize);
    return () => {
      window.removeEventListener("resize", onWindowResize);
      if (debounceTimer !== undefined) window.clearTimeout(debounceTimer);
      canvas.classList.remove(styles.resizeHidden);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let disposed = false;
    let stop: (() => void) | undefined;
    const start = async () => {
      const device = await getDevice();
      if (disposed) return;
      stop = run(device, canvas, liveRef);
      // A lost device (GPU reset, driver update) is replaced: start again on the new one.
      const { reason } = await device.lost;
      if (disposed || reason === "destroyed") return;
      stop();
      stop = undefined;
      await start();
    };
    start().catch((error) => console.error("[Shader]", error));

    return () => {
      disposed = true;
      stop?.();
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className={`${styles.canvas}${className ? ` ${className}` : ""}`}
    />
  );
};
