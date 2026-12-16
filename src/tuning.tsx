import { Number, Select } from "@grui/core";
import "@grui/core/styles.css";
import { useId, type ReactNode } from "react";
import { Color } from "./Color.tsx";
import { COLOR_MIX_SPACE, type ShaderTuning } from "./Shader.tsx";
import styles from "./tuning.module.css";

export interface Settings {
  color: string;
  color2: string;
  /** Seconds per animation cycle (the shader's `speed`). */
  cycle: number;
  opacity: number;
  tuning: ShaderTuning;
}

type Range = { min: number; max: number; step: number };
type TuningField = Range & { key: keyof ShaderTuning; label: string };

// The SHADER_TUNING values that change the look most. Edit SHADER_TUNING for the rest.
const SECTIONS: { title: string; fields: TuningField[] }[] = [
  {
    title: "Warp",
    fields: [
      { key: "warpStrength", label: "Strength", min: 0, max: 1, step: 0.01 },
      { key: "warpUvScale", label: "Scale", min: 0, max: 10, step: 0.1 },
    ],
  },
  {
    title: "Blobs",
    fields: [
      {
        key: "blobGaussianTightness",
        label: "Tightness",
        min: 0,
        max: 30,
        step: 0.5,
      },
      {
        key: "blobAreaRadius",
        label: "Orbit radius",
        min: 0,
        max: 1,
        step: 0.01,
      },
      { key: "blobAreaInset", label: "Inset", min: 0, max: 1, step: 0.01 },
      { key: "blobDriftScale", label: "Drift", min: 0, max: 2, step: 0.01 },
    ],
  },
  {
    title: "Blend",
    fields: [
      { key: "blendNoiseMix", label: "Noise mix", min: 0, max: 2, step: 0.05 },
      {
        key: "blendNoiseScale",
        label: "Noise scale",
        min: 0,
        max: 10,
        step: 0.05,
      },
    ],
  },
  {
    title: "Finish",
    fields: [
      { key: "colorExposure", label: "Exposure", min: 0, max: 5, step: 0.05 },
      {
        key: "colorSaturation",
        label: "Saturation",
        min: 0,
        max: 3,
        step: 0.05,
      },
      { key: "grainStrength", label: "Grain", min: 0, max: 0.5, step: 0.005 },
      { key: "grainScale", label: "Grain scale", min: 0, max: 5, step: 0.05 },
    ],
  },
  {
    title: "Fade",
    fields: [
      {
        key: "colorLuminanceToAlpha",
        label: "Luma → alpha",
        min: 0,
        max: 3,
        step: 0.01,
      },
      {
        key: "verticalMaskPower",
        label: "Mask power",
        min: 0,
        max: 5,
        step: 0.05,
      },
      {
        key: "verticalMaskYBottom",
        label: "Mask bottom",
        min: -1,
        max: 2,
        step: 0.01,
      },
      {
        key: "verticalMaskYTop",
        label: "Mask top",
        min: -1,
        max: 2,
        step: 0.01,
      },
    ],
  },
];

const MIX_SPACES = [
  { value: String(COLOR_MIX_SPACE.SRGB), label: "sRGB" },
  { value: String(COLOR_MIX_SPACE.HSL), label: "HSL" },
  { value: String(COLOR_MIX_SPACE.LINEAR_RGB), label: "Linear RGB" },
  { value: String(COLOR_MIX_SPACE.OKLAB), label: "Oklab" },
];

const Field = ({
  label,
  wide,
  children,
}: {
  label: string;
  wide?: boolean;
  children: (id: string) => ReactNode;
}) => {
  const id = useId();
  return (
    <div className={`${styles.field}${wide ? ` ${styles.wide}` : ""}`}>
      <label htmlFor={id}>{label}</label>
      {children(id)}
    </div>
  );
};

// A cleared number field reports null: keep the last value, which the field shows again on blur.
const NumberField = ({
  label,
  value,
  onChange,
  ...range
}: Range & {
  label: string;
  value: number;
  onChange: (value: number) => void;
}) => (
  <Field label={label}>
    {(id) => (
      <Number
        id={id}
        value={value}
        onValueChange={(v) => v !== null && onChange(v)}
        {...range}
      />
    )}
  </Field>
);

/** Panel for the shader's options and its key SHADER_TUNING values. */
export const Tuning = ({
  settings,
  onChange,
  onTune,
}: {
  settings: Settings;
  onChange: (changes: Partial<Omit<Settings, "tuning">>) => void;
  onTune: (changes: Partial<ShaderTuning>) => void;
}) => (
  <div className={styles.panel}>
    <section className={styles.section}>
      <h2 className={styles.heading}>Color</h2>
      <Field label="Color 1">
        {(id) => (
          <Color
            id={id}
            value={settings.color}
            onValueChange={(color) => onChange({ color })}
          />
        )}
      </Field>
      <Field label="Color 2">
        {(id) => (
          <Color
            id={id}
            value={settings.color2}
            onValueChange={(color2) => onChange({ color2 })}
          />
        )}
      </Field>
      <Field label="Mix space" wide>
        {(id) => (
          <Select
            id={id}
            options={MIX_SPACES}
            value={String(settings.tuning.colorMixSpace)}
            onValueChange={(v) =>
              onTune({ colorMixSpace: globalThis.Number(v) })
            }
          />
        )}
      </Field>
      <NumberField
        label="Opacity"
        value={settings.opacity}
        onChange={(opacity) => onChange({ opacity })}
        min={0}
        max={1}
        step={0.01}
      />
      <NumberField
        label="Cycle (s)"
        value={settings.cycle}
        onChange={(cycle) => onChange({ cycle })}
        min={1}
        max={600}
        step={1}
      />
    </section>

    {SECTIONS.map((section) => (
      <section key={section.title} className={styles.section}>
        <h2 className={styles.heading}>{section.title}</h2>
        {section.fields.map(({ key, label, ...range }) => (
          <NumberField
            key={key}
            label={label}
            value={settings.tuning[key]}
            onChange={(v) => onTune({ [key]: v })}
            {...range}
          />
        ))}
      </section>
    ))}
  </div>
);
