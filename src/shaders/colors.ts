// CSS colours for shaders: any CSS colour (hex, rgb(), named, var(--accent), …), resolved by the
// browser into sRGB channels a shader can take as uniforms.

/** sRGB channels and straight (not premultiplied) alpha, all 0–1. */
export type RGBA = readonly [number, number, number, number];

const PROBE_STYLE =
  "visibility:hidden;position:fixed;top:0;left:0;width:1px;height:1px;overflow:hidden;pointer-events:none";

// A computed `background-color`, which the browser gives as rgb() or rgba().
const parse = (raw: string): RGBA | null => {
  if (!raw || raw === "transparent" || raw === "rgba(0, 0, 0, 0)") return null;
  const match = raw.match(/[\d.]+/g);
  if (!match || match.length < 3) return null;
  const a = match.length >= 4 ? parseFloat(match[3]) : 1;
  return [
    parseFloat(match[0]) / 255,
    parseFloat(match[1]) / 255,
    parseFloat(match[2]) / 255,
    Number.isFinite(a) ? Math.min(1, Math.max(0, a)) : 1,
  ];
};

/**
 * Resolves a set of named colours through the browser, as the computed background colours of
 * hidden probe elements. Reading again picks up CSS variables that changed since.
 */
export class ColorProbes<K extends string> {
  readonly #keys: readonly K[];
  readonly #probes: HTMLDivElement[];
  readonly #values = new Map<K, string>();
  #raw = "";
  #colors = {} as Record<K, RGBA | null>;

  constructor(keys: readonly K[]) {
    this.#keys = keys;
    this.#probes = keys.map(() => {
      const probe = document.createElement("div");
      probe.style.cssText = PROBE_STYLE;
      document.body.appendChild(probe);
      return probe;
    });
  }

  set(colors: Record<K, string>) {
    this.#keys.forEach((key, i) => {
      if (colors[key] !== this.#values.get(key)) {
        this.#probes[i].style.backgroundColor = colors[key];
        this.#values.set(key, colors[key]);
      }
    });
  }

  /** Each colour, or null where it is transparent or not a colour. */
  read(): Record<K, RGBA | null> {
    const raw = this.#probes.map((probe) => getComputedStyle(probe).backgroundColor);
    const key = raw.join("|");
    if (key !== this.#raw) {
      this.#raw = key;
      this.#colors = Object.fromEntries(
        this.#keys.map((k, i) => [k, parse(raw[i])]),
      ) as Record<K, RGBA | null>;
    }
    return this.#colors;
  }

  remove() {
    for (const probe of this.#probes) probe.remove();
  }
}
