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
import { MAX_STOPS } from "./glassBubbles.ts";
import type { GlassBubblesSettings, GradientStop } from "./index.ts";

type NumberKey = {
  [K in keyof GlassBubblesSettings]: GlassBubblesSettings[K] extends number ? K : never;
}[keyof GlassBubblesSettings];
type NumberFields = (Range & { key: NumberKey; label: string })[];

const LINEAR: NumberFields = [
  { key: "angle", label: "Angle (°)", min: 0, max: 360, step: 1 },
];
const RADIAL: NumberFields = [
  { key: "centerX", label: "Centre X (%)", min: -100, max: 200, step: 1 },
  { key: "centerY", label: "Centre Y (%)", min: -100, max: 200, step: 1 },
  { key: "radius", label: "Radius (%)", min: 1, max: 400, step: 1 },
];

const SECTIONS: { title: string; fields: NumberFields }[] = [
  {
    title: "Bubbles",
    fields: [
      { key: "scale", label: "Count", min: 0.5, max: 6, step: 0.1 },
      { key: "size", label: "Size", min: 0.6, max: 2, step: 0.01 },
      { key: "fill", label: "Fill", min: 0, max: 1, step: 0.05 },
      { key: "seed", label: "Seed", min: 1, max: 999, step: 1 },
      { key: "gapMin", label: "Gap min", min: -0.1, max: 0.05, step: 0.001 },
      { key: "gapMax", label: "Gap max", min: -0.1, max: 0.05, step: 0.001 },
      { key: "noise", label: "Noise", min: 0, max: 1, step: 0.05 },
      { key: "noiseScale", label: "Noise scale", min: 0.02, max: 2, step: 0.01 },
      { key: "drift", label: "Drift", min: 0, max: 0.5, step: 0.01 },
    ],
  },
  {
    title: "Lens",
    fields: [
      { key: "refraction", label: "Refraction", min: 0, max: 1, step: 0.01 },
      { key: "refractionSpread", label: "Index spread", min: 0, max: 1, step: 0.05 },
      { key: "rim", label: "Rim", min: 0.005, max: 0.3, step: 0.005 },
      { key: "smoothing", label: "Smoothing", min: 0, max: 1, step: 0.05 },
      { key: "interRefraction", label: "Inter-refraction", min: 0, max: 1, step: 0.05 },
    ],
  },
  {
    title: "Edge",
    fields: [
      { key: "outline", label: "Outline", min: 0, max: 1, step: 0.05 },
      { key: "line", label: "Line width", min: 0, max: 0.02, step: 0.0005 },
    ],
  },
];

const GRAIN: NumberFields = [
  { key: "grain", label: "Grain", min: 0, max: 1, step: 0.05 },
  { key: "grainSize", label: "Grain size", min: 0.25, max: 4, step: 0.05 },
];

const GRADIENTS = [
  { value: "linear", label: "Linear" },
  { value: "radial", label: "Radial" },
];

/** The backdrop's gradient and cycle, and the bubbles' layout and light. */
export const GlassBubblesControls = ({
  settings,
  onChange,
}: ShaderControlsProps<GlassBubblesSettings>) => {
  const numbers = (fields: NumberFields) =>
    fields.map(({ key, label, ...range }) => (
      <NumberField
        key={key}
        label={label}
        value={settings[key]}
        onChange={(v) => onChange({ [key]: v })}
        {...range}
      />
    ));

  const setStop = (i: number, changes: Partial<GradientStop>) =>
    onChange({
      stops: settings.stops.map((stop, j) =>
        j === i ? { ...stop, ...changes } : stop,
      ),
    });
  // More stops repeat the last one at the end, for its colour and position to be set.
  const setStopCount = (count: number) => {
    const { stops } = settings;
    const last = stops[stops.length - 1];
    onChange({
      stops: Array.from({ length: count }, (_, i) => stops[i] ?? { ...last, position: 100 }),
    });
  };

  return (
    <>
      <Section title="Backdrop">
        <Field label="Gradient" wide>
          {(id) => (
            <Select
              id={id}
              options={GRADIENTS}
              value={settings.gradient}
              onValueChange={(v) =>
                onChange({ gradient: v as GlassBubblesSettings["gradient"] })
              }
            />
          )}
        </Field>
        {numbers(settings.gradient === "radial" ? RADIAL : LINEAR)}
        <NumberField
          label="Stops"
          value={settings.stops.length}
          onChange={(v) => setStopCount(Math.round(Math.min(Math.max(v, 2), MAX_STOPS)))}
          min={2}
          max={MAX_STOPS}
          step={1}
        />
        {settings.stops.map((stop, i) => [
          <ColorField
            key={`color${i}`}
            label={`Stop ${i + 1}`}
            value={stop.color}
            onChange={(color) => setStop(i, { color })}
          />,
          <NumberField
            key={`position${i}`}
            label="Position (%)"
            value={stop.position}
            onChange={(position) => setStop(i, { position })}
            min={0}
            max={100}
            step={1}
          />,
        ])}
        {numbers(GRAIN)}
        <CycleField
          value={settings.cycle}
          onChange={(cycle) => onChange({ cycle })}
        />
      </Section>

      {SECTIONS.map((section) => (
        <Section key={section.title} title={section.title}>
          {numbers(section.fields)}
        </Section>
      ))}
    </>
  );
};
