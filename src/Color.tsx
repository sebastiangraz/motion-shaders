import { useState } from "react";
import styles from "./color.module.css";

const HEX = /^#[0-9a-f]{6}$/i;

/**
 * Stand-in colour field until grUI has one: a swatch (the browser's colour picker)
 * next to an editable hex value. Same prop shape as grUI's fields.
 */
export const Color = ({
  id,
  value,
  onValueChange,
}: {
  id?: string;
  /** `#rrggbb` */
  value: string;
  onValueChange: (value: string) => void;
}) => {
  // What is typed, kept until it is a full hex colour; null while not editing.
  const [draft, setDraft] = useState<string | null>(null);

  return (
    <div className={styles.group}>
      <input
        type="color"
        className={styles.swatch}
        value={value.toLowerCase()}
        onChange={(e) => onValueChange(e.target.value)}
        aria-label="Pick colour"
      />
      <input
        id={id}
        className={styles.hex}
        value={draft ?? value.toUpperCase()}
        onChange={(e) => {
          const text = e.target.value.trim();
          const hex = text.startsWith("#") ? text : `#${text}`;
          setDraft(e.target.value);
          if (HEX.test(hex)) onValueChange(hex);
        }}
        onBlur={() => setDraft(null)}
        spellCheck={false}
        autoComplete="off"
      />
    </div>
  );
};
