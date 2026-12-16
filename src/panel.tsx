// The control panel and the fields every shader's controls are built from.
import { Number } from "@grui/core";
import { useId, type ReactNode } from "react";
import { Color } from "./Color.tsx";
import styles from "./panel.module.css";

export type Range = { min: number; max: number; step: number };

/** The floating panel; its children are `Section`s. */
export const Panel = ({ children }: { children: ReactNode }) => (
  <div className={styles.panel}>{children}</div>
);

/** A titled group of fields, two to a row. */
export const Section = ({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) => (
  <section className={styles.section}>
    <h2 className={styles.heading}>{title}</h2>
    {children}
  </section>
);

/** A labelled field; `wide` takes the whole row. */
export const Field = ({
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
export const NumberField = ({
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

/** A `#rrggbb` colour. */
export const ColorField = ({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) => (
  <Field label={label}>
    {(id) => <Color id={id} value={value} onValueChange={onChange} />}
  </Field>
);

/** Seconds per cycle, which every shader has (ShaderSettings.cycle). */
export const CycleField = ({
  value,
  onChange,
}: {
  value: number;
  onChange: (cycle: number) => void;
}) => (
  <NumberField
    label="Cycle (s)"
    value={value}
    onChange={onChange}
    min={1}
    max={600}
    step={1}
  />
);
