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
import { MAX_STOPS } from "./chromatography.ts";
import type { ChromatographySettings, PigmentStop } from "./index.ts";

type NumberKey = {
  [K in keyof ChromatographySettings]: ChromatographySettings[K] extends number ? K : never;
}[keyof ChromatographySettings];
type NumberFields = (Range & { key: NumberKey; label: string })[];

const SPHERE: NumberFields = [
  { key: "centerX", label: "Centre X (%)", min: -50, max: 150, step: 1 },
  { key: "centerY", label: "Centre Y (%)", min: -50, max: 150, step: 1 },
  { key: "size", label: "Size (%)", min: 5, max: 100, step: 1 },
];
const LINEAR: NumberFields = [
  { key: "angle", label: "Angle (°)", min: 0, max: 360, step: 1 },
  { key: "reach", label: "Reach (%)", min: 5, max: 150, step: 1 },
];
const SPREAD: NumberFields = [
  { key: "spread", label: "Spread", min: 0.2, max: 1, step: 0.01 },
  { key: "fade", label: "Fade", min: 0, max: 1, step: 0.05 },
  { key: "wash", label: "Wash", min: 0, max: 1, step: 0.05 },
];

const SECTIONS: { title: string; fields: NumberFields }[] = [
  {
    title: "Outline",
    fields: [
      { key: "wobble", label: "Wobble", min: 0, max: 0.5, step: 0.01 },
      { key: "wobbleScale", label: "Wobble scale", min: 0.05, max: 2, step: 0.01 },
      { key: "roughness", label: "Roughness", min: 0, max: 1, step: 0.05 },
      { key: "seed", label: "Seed", min: 1, max: 999, step: 1 },
    ],
  },
  {
    title: "Bands",
    fields: [
      { key: "bleed", label: "Bleed", min: 0, max: 0.5, step: 0.01 },
      { key: "bleedScale", label: "Bleed scale", min: 0.05, max: 2, step: 0.01 },
      { key: "streaks", label: "Streaks", min: 0, max: 1, step: 0.05 },
      { key: "feather", label: "Feathering", min: 0, max: 1, step: 0.05 },
      { key: "featherSize", label: "Feather size", min: 0.5, max: 16, step: 0.1 },
      { key: "separation", label: "Separation", min: -1, max: 1, step: 0.01 },
    ],
  },
  {
    title: "Edge",
    fields: [
      { key: "edge", label: "Edge", min: 0, max: 1, step: 0.05 },
      { key: "edgeWidth", label: "Edge width (%)", min: 0.05, max: 3, step: 0.05 },
    ],
  },
  {
    title: "Paper",
    fields: [
      { key: "texture", label: "Texture", min: 0, max: 1, step: 0.05 },
      { key: "textureSize", label: "Texture size", min: 0.5, max: 8, step: 0.1 },
      { key: "granulation", label: "Granulation", min: 0, max: 1, step: 0.05 },
    ],
  },
];

const SHAPES = [
  { value: "sphere", label: "Sphere" },
  { value: "linear", label: "Linear" },
];

/** The pigments and the paper, the drop's shape and spread, and the outline, bands, edge and paper. */
export const ChromatographyControls = ({
  settings,
  onChange,
}: ShaderControlsProps<ChromatographySettings>) => {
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

  const setStop = (i: number, changes: Partial<PigmentStop>) =>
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
      <Section title="Pigments">
        {/* Two to a row: the paper and the count, then each stop's colour and position. */}
        <ColorField
          label="Paper"
          value={settings.paper}
          onChange={(paper) => onChange({ paper })}
        />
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
        <CycleField
          value={settings.cycle}
          onChange={(cycle) => onChange({ cycle })}
        />
      </Section>

      <Section title="Shape">
        <Field label="Shape" wide>
          {(id) => (
            <Select
              id={id}
              options={SHAPES}
              value={settings.shape}
              onValueChange={(v) =>
                onChange({ shape: v as ChromatographySettings["shape"] })
              }
            />
          )}
        </Field>
        {numbers(settings.shape === "sphere" ? SPHERE : LINEAR)}
        {numbers(SPREAD)}
      </Section>

      {SECTIONS.map((section) => (
        <Section key={section.title} title={section.title}>
          {numbers(section.fields)}
        </Section>
      ))}
    </>
  );
};
