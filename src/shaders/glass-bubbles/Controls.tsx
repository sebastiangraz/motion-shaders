import {
  ColorField,
  CycleField,
  NumberField,
  Section,
  type Range,
} from "../../panel.tsx";
import type { ShaderControlsProps } from "../types.ts";
import type { GlassBubblesSettings } from "./index.ts";

type NumberKey = "scale" | "size" | "rimWidth" | "drift";

const BUBBLE_FIELDS: (Range & { key: NumberKey; label: string })[] = [
  { key: "scale", label: "Count", min: 1, max: 20, step: 0.5 },
  { key: "size", label: "Size", min: 0.5, max: 3, step: 0.05 },
  { key: "rimWidth", label: "Rim width", min: 0, max: 0.5, step: 0.01 },
  { key: "drift", label: "Drift", min: 0, max: 0.5, step: 0.01 },
];

/** The glass bubbles' colours, cycle and shape. */
export const GlassBubblesControls = ({
  settings,
  onChange,
}: ShaderControlsProps<GlassBubblesSettings>) => (
  <>
    <Section title="Color">
      <ColorField
        label="Tint"
        value={settings.tint}
        onChange={(tint) => onChange({ tint })}
      />
      <ColorField
        label="Highlight"
        value={settings.highlight}
        onChange={(highlight) => onChange({ highlight })}
      />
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

    <Section title="Bubbles">
      {BUBBLE_FIELDS.map(({ key, label, ...range }) => (
        <NumberField
          key={key}
          label={label}
          value={settings[key]}
          onChange={(v) => onChange({ [key]: v })}
          {...range}
        />
      ))}
    </Section>
  </>
);
