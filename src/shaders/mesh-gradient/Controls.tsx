import { Select } from "@grui/core";
import {
  ColorField,
  CycleField,
  Field,
  NumberField,
  Section,
  type Range,
} from "../../panel.tsx";
import type { ShaderControlsProps } from "../types.ts";
import type { MeshGradientSettings } from "./index.ts";
import { COLOR_MIX_SPACE, type ShaderTuning } from "./meshGradient.ts";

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
];

const MIX_SPACES = [
  { value: String(COLOR_MIX_SPACE.SRGB), label: "sRGB" },
  { value: String(COLOR_MIX_SPACE.HSL), label: "HSL" },
  { value: String(COLOR_MIX_SPACE.LINEAR_RGB), label: "Linear RGB" },
  { value: String(COLOR_MIX_SPACE.OKLAB), label: "Oklab" },
];

/** The mesh gradient's colours, cycle and key SHADER_TUNING values. */
export const MeshGradientControls = ({
  settings,
  onChange,
}: ShaderControlsProps<MeshGradientSettings>) => {
  const tune = (changes: Partial<ShaderTuning>) =>
    onChange({ tuning: { ...settings.tuning, ...changes } });

  return (
    <>
      <Section title="Color">
        <ColorField
          label="Color 1"
          value={settings.color}
          onChange={(color) => onChange({ color })}
        />
        <ColorField
          label="Color 2"
          value={settings.color2}
          onChange={(color2) => onChange({ color2 })}
        />
        <Field label="Mix space" wide>
          {(id) => (
            <Select
              id={id}
              options={MIX_SPACES}
              value={String(settings.tuning.colorMixSpace)}
              onValueChange={(v) => tune({ colorMixSpace: Number(v) })}
            />
          )}
        </Field>
        <ColorField
          label="Background"
          value={settings.background}
          onChange={(background) => onChange({ background })}
        />
        <CycleField
          value={settings.cycle}
          onChange={(cycle) => onChange({ cycle })}
        />
      </Section>

      {SECTIONS.map((section) => (
        <Section key={section.title} title={section.title}>
          {section.fields.map(({ key, label, ...range }) => (
            <NumberField
              key={key}
              label={label}
              value={settings.tuning[key]}
              onChange={(v) => tune({ [key]: v })}
              {...range}
            />
          ))}
        </Section>
      ))}
    </>
  );
};
