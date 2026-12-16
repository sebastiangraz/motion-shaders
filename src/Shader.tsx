// From hatchet-marketing's src/components/Shader/Shader.tsx (newer than the doticon copy), now
// drawn with WebGPU (./gpu) instead of WebGL; the shader itself is in ./meshGradient.ts. Changes
// from hatchet's:
// - a `tuning` prop overrides SHADER_TUNING values live;
// - the pipeline is built once and the draw loop picks up prop changes, so the
//   animation keeps running (rebuilding it would restart the clock);
// - time advances per frame, so changing `speed` does not jump the animation;
// - the animation loops seamlessly once per `speed` cycle;
// - default colours are hatchet's --accent / --accent-1 values instead of the CSS variables;
// - a `background` colour is composited in the shader, under the mesh;
// - no `opacity` prop or fade options (luminance → alpha, vertical mask): they were 1 and 0.
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import {
  animate,
  CanvasSurface,
  clearTarget,
  getDevice,
} from "./gpu/index.ts";
import {
  ColorProbes,
  MeshGradient,
  parseSpeed,
  SHADER_TUNING,
  type ShaderTuning,
} from "./meshGradient.ts";
import styles from "./shader.module.css";

export {
  COLOR_MIX_SPACE,
  SHADER_TUNING,
  type ColorMixSpaceId,
  type ShaderTuning,
} from "./meshGradient.ts";

export interface ShaderProps {
  color?: string;
  color2?: string;
  /** Shows wherever the mesh fades out. `transparent` lets the page show through. */
  background?: string;
  /** One cycle of the animation, which then repeats seamlessly: "35s", "800ms". */
  speed?: string;
  /** Overrides for `SHADER_TUNING`, applied live. */
  tuning?: Partial<ShaderTuning>;
  className?: string;
}

/** After the last `resize` event, wait this long before fading the canvas back in. */
const RESIZE_SHOW_DEBOUNCE_MS = 100;

type LiveProps = Required<
  Pick<ShaderProps, "color" | "color2" | "background" | "speed">
> &
  Pick<ShaderProps, "tuning">;

// Draws on `canvas` every frame until the returned function stops it.
const run = (
  device: GPUDevice,
  canvas: HTMLCanvasElement,
  liveRef: RefObject<LiveProps>,
) => {
  const surface = new CanvasSurface(device, canvas, { maxPixelRatio: 2 });
  const mesh = new MeshGradient(device);
  // The browser parses each colour prop (any CSS colour) into a probe's computed style.
  const probes = new ColorProbes();

  let live: LiveProps | null = null;
  let cycleDuration = 60;
  let phase = 0;

  const stop = animate((dt) => {
    // Apply whichever props changed since the last frame (all of them on the first).
    const next = liveRef.current;
    if (next !== live) {
      if (!live || next.tuning !== live.tuning) {
        mesh.setTuning({ ...SHADER_TUNING, ...next.tuning });
      }
      if (!live || next.speed !== live.speed) {
        cycleDuration = parseSpeed(next.speed);
      }
      probes.set(next);
      live = next;
    }
    // Advance by this frame's share of a cycle, so a new `speed` carries on from here.
    phase = (phase + dt / cycleDuration) % 1;

    const encoder = device.createCommandEncoder();
    const target = surface.target();
    const colors = probes.read();
    if (colors) {
      mesh.setColors(colors);
      mesh.draw(encoder, target, phase);
    } else {
      clearTarget(encoder, target);
    }
    device.queue.submit([encoder.finish()]);
  });

  return () => {
    stop();
    surface.destroy();
    mesh.destroy();
    probes.remove();
  };
};

export const Shader = ({
  color = "#3392FF",
  color2 = "#BC46DD",
  background = "transparent",
  speed = "35s",
  tuning,
  className,
}: ShaderProps) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // The draw loop reads the latest props from here, so the pipeline is never rebuilt.
  const liveRef = useRef<LiveProps>({ color, color2, background, speed, tuning });
  useLayoutEffect(() => {
    liveRef.current = { color, color2, background, speed, tuning };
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
