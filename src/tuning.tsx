import { Number } from "@grui/core";
import "@grui/core/styles.css";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { SHADER_TUNING, type MountedShader } from "./shader.ts";
import styles from "./tuning.module.css";

const Tuning = ({ tune }: { tune: MountedShader["tune"] }) => {
  const [warpStrength, setWarpStrength] = useState<number | null>(
    SHADER_TUNING.warpStrength,
  );

  return (
    <label className={styles.field}>
      Warp strength
      <Number
        value={warpStrength}
        onValueChange={(value) => {
          setWarpStrength(value);
          if (value !== null) tune({ warpStrength: value });
        }}
        min={0}
        max={1}
        step={0.01}
      />
    </label>
  );
};

/** Renders the tuning panel into `parent`; changes go straight to the shader. */
export const mountTuning = (
  parent: HTMLElement,
  tune: MountedShader["tune"],
) => {
  const container = document.createElement("div");
  container.className = styles.panel;
  parent.appendChild(container);
  createRoot(container).render(<Tuning tune={tune} />);
};
