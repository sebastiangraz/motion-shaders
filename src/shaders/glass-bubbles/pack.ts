// Where the bubbles sit and how big they are, packed on the CPU whenever the settings they depend
// on change, then binned so that each pixel of the shader looks at only the few bubbles near it.
//
// The world is a square torus PERIOD units across, a unit being the big bubbles' spacing, so the
// shader tiles it seamlessly and any frame shape shows the same arrangement. Big bubbles are
// spread evenly over it and sized from their nearest neighbour, so neighbours touch or press;
// then smaller and smaller generations fill the gaps, as oil drops do on water, down to a few
// micro bubbles. A bubble is only placed where it fits, give or take PRESS: one that overlaps a
// neighbour meets it on a flat wall in the shader, so they look pressed together, and a small one
// pressed against a big one is flattened while barely denting it. Now and then a small one lands
// inside a bigger one instead, and floats there, riding along with it.

/** The world's width and height, in units of the big bubbles' spacing. */
export const PERIOD = 8;

/** Bins across the world, for the shader's look-up. */
export const BINS_PER_SIDE = 128;
export const BIN_SIZE = PERIOD / BINS_PER_SIDE;

/**
 * The generations that fill the gaps, largest first: each one's typical radius, in world units,
 * and how many sites it tries at a fill of 1, per bubble of that size that would tile the world.
 * The larger ones try more, so they hold their own against the far more numerous small ones, and
 * the last, micro bubbles, are only sprinkled.
 */
const FILL = [
  { radius: 0.12, tries: 4 },
  { radius: 0.05, tries: 2.5 },
  { radius: 0.02, tries: 1.2 },
  { radius: 0.007, tries: 0.12 },
];
// How far a new bubble may reach past the free space round its centre, as a fraction of it.
const PRESS = 1.15;
// How far a bubble's radius may stray from its generation's: up to this factor either way, spread
// evenly on a log scale, so that sizes run on from one generation into the next.
const SPREAD = 1.6;
// The chance that a site inside a bubble takes a smaller one, to float inside it: rarer than one
// in the gaps, which takes a bubble whenever there is room.
const INSIDE = 0.015;
// A bubble inside another is at most this fraction of its host's radius, and keeps at least
// CLEARANCE (world units) from every outline, its host's included, so that drifting doesn't carry
// it across one; from another bubble inside the same host, only a gap.
const INSIDE_LARGEST = 0.22;
const CLEARANCE = 0.05;
const INSIDE_GAP = 0.01;

/** One bubble at rest, in world units, with its motion's random parts. */
export interface Bubble {
  x: number;
  y: number;
  r: number;
  /** 0–1: how much of the drift this bubble orbits by. */
  wander: number;
  /** 0–1: where it is on its orbit at the start of the cycle. */
  phase: number;
  /** Whole turns of its orbit per cycle: ±1. */
  turns: number;
  /** One of the big bubbles, rather than one that fills the gaps. */
  big: boolean;
  /** The bubble it floats inside, which carries it along; -1 for one on the water. */
  host: number;
}

// Mulberry32: a small, seeded generator of uniform numbers in [0, 1).
const generator = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

// The shortest way round the torus from one coordinate to another.
const wrap = (d: number) => d - PERIOD * Math.round(d / PERIOD);
// The distance between two points the short way round (Math.hypot is slow).
const distance = (ax: number, ay: number, bx: number, by: number) => {
  const dx = wrap(ax - bx);
  const dy = wrap(ay - by);
  return Math.sqrt(dx * dx + dy * dy);
};
const mod = (i: number, n: number) => ((i % n) + n) % n;

// Bubbles by the cells of a grid their reach overlaps, to find the free space round a site.
// Cells that lie wholly inside a bubble are only marked, so a site there is turned down at once.
class SpatialHash {
  readonly #n: number;
  readonly #cell: number;
  readonly #cells: number[][];
  readonly #covered: Uint8Array;
  readonly #bubbles: Bubble[];
  readonly #reach: number;

  constructor(bubbles: Bubble[], reach: number) {
    this.#bubbles = bubbles;
    this.#reach = reach;
    // Cells about two reaches across, tiling the world exactly.
    this.#n = Math.max(1, Math.min(512, Math.floor(PERIOD / (2 * reach))));
    this.#cell = PERIOD / this.#n;
    this.#cells = Array.from({ length: this.#n * this.#n }, () => []);
    this.#covered = new Uint8Array(this.#n * this.#n);
    bubbles.forEach((_, i) => this.add(i));
  }

  add(i: number) {
    // One inside another is inside its host's outline, so it changes no free space.
    if (this.#bubbles[i].host >= 0) return;
    const { x, y, r } = this.#bubbles[i];
    const e = r + this.#reach;
    const c = this.#cell;
    for (let cy = Math.floor((y - e) / c); cy <= Math.floor((y + e) / c); cy++) {
      for (let cx = Math.floor((x - e) / c); cx <= Math.floor((x + e) / c); cx++) {
        const cell = mod(cy, this.#n) * this.#n + mod(cx, this.#n);
        if (this.#covered[cell]) continue;
        // The cell's farthest corner from the centre, and its nearest point.
        const fx = Math.max(Math.abs(cx * c - x), Math.abs((cx + 1) * c - x));
        const fy = Math.max(Math.abs(cy * c - y), Math.abs((cy + 1) * c - y));
        const nx = Math.max(cx * c - x, 0, x - (cx + 1) * c);
        const ny = Math.max(cy * c - y, 0, y - (cy + 1) * c);
        if (fx * fx + fy * fy < r * r) this.#covered[cell] = 1;
        else if (nx * nx + ny * ny <= e * e) this.#cells[cell].push(i);
      }
    }
  }

  /**
   * The distance from (x, y) to the nearest bubble's outline, negative inside one; at least
   * `reach` when nothing is that close. Gives up early, with what it has, once it is below `floor`.
   */
  free(x: number, y: number, floor: number) {
    const c = this.#cell;
    const cell = mod(Math.floor(y / c), this.#n) * this.#n + mod(Math.floor(x / c), this.#n);
    if (this.#covered[cell]) return -Infinity;
    let free = this.#reach;
    for (const i of this.#cells[cell]) {
      const b = this.#bubbles[i];
      free = Math.min(free, distance(x, y, b.x, b.y) - b.r);
      if (free < floor) break;
    }
    return free;
  }
}

// Every bubble by the cells of a coarse grid that its circle comes within `pad` of: all a site
// might lie in, or near enough to matter.
class Overlaps {
  static readonly #n = 32;
  static readonly #cell = PERIOD / Overlaps.#n;
  readonly #cells: number[][] = Array.from({ length: Overlaps.#n ** 2 }, () => []);
  readonly #bubbles: Bubble[];
  readonly #pad: number;

  constructor(bubbles: Bubble[], pad: number) {
    this.#bubbles = bubbles;
    this.#pad = pad;
    bubbles.forEach((_, i) => this.add(i));
  }

  add(i: number) {
    const { x, y, r } = this.#bubbles[i];
    const e = r + this.#pad;
    const c = Overlaps.#cell;
    const n = Overlaps.#n;
    for (let cy = Math.floor((y - e) / c); cy <= Math.floor((y + e) / c); cy++) {
      for (let cx = Math.floor((x - e) / c); cx <= Math.floor((x + e) / c); cx++) {
        this.#cells[mod(cy, n) * n + mod(cx, n)].push(i);
      }
    }
  }

  near(x: number, y: number) {
    const c = Overlaps.#cell;
    const n = Overlaps.#n;
    return this.#cells[mod(Math.floor(y / c), n) * n + mod(Math.floor(x / c), n)];
  }
}

/**
 * The bubbles at rest. `size` scales the big ones (1: each just touches its nearest neighbour),
 * `fill` (0–1) is how thoroughly smaller ones fill the gaps, and `seed` picks the arrangement.
 */
export const packBubbles = ({
  size,
  fill,
  seed,
}: {
  size: number;
  fill: number;
  seed: number;
}): Bubble[] => {
  const rand = generator(seed);
  const motion = () => ({
    wander: 0.5 + 0.5 * rand(),
    phase: rand(),
    turns: rand() < 0.5 ? -1 : 1,
  });

  // Big bubbles, one per unit of area, spread evenly: each is the best of a few random sites,
  // the one farthest from those placed so far (Mitchell's best candidate).
  const sites: { x: number; y: number }[] = [];
  for (let i = 0; i < PERIOD * PERIOD; i++) {
    let best = { x: 0, y: 0 };
    let farthest = -1;
    for (let k = 0; k < 16; k++) {
      const x = rand() * PERIOD;
      const y = rand() * PERIOD;
      let d = Infinity;
      for (const s of sites) d = Math.min(d, distance(x, y, s.x, s.y));
      if (d > farthest) {
        farthest = d;
        best = { x, y };
      }
    }
    sites.push(best);
  }
  const bubbles: Bubble[] = sites.map((s, i) => {
    let nearest = Infinity;
    sites.forEach((o, j) => {
      if (j !== i) nearest = Math.min(nearest, distance(s.x, s.y, o.x, o.y));
    });
    return {
      ...s,
      r: size * 0.5 * nearest * (0.85 + 0.3 * rand()),
      ...motion(),
      big: true,
      host: -1,
    };
  });

  // The room for a bubble at a site inside another, and that host; null if there is none for
  // at least `smallest`.
  const largest = FILL[0].radius * SPREAD;
  const overlaps = new Overlaps(bubbles, largest + CLEARANCE);
  const inside = (x: number, y: number, smallest: number) => {
    const near = overlaps.near(x, y);
    // The host: the one whose outline the site is furthest inside, as the shader finds it.
    let host = -1;
    let power = 0;
    for (const i of near) {
      const b = bubbles[i];
      const d = distance(x, y, b.x, b.y);
      if (b.host < 0 && d * d - b.r * b.r < power) {
        power = d * d - b.r * b.r;
        host = i;
      }
    }
    if (host < 0) return null;
    const h = bubbles[host];
    let room = Math.min(h.r * INSIDE_LARGEST, h.r - distance(x, y, h.x, h.y) - CLEARANCE);
    for (const i of near) {
      if (i === host || room < smallest) continue;
      const b = bubbles[i];
      // Another one inside this host only needs a gap; one inside another host is far off.
      const keep = b.host < 0 ? CLEARANCE : INSIDE_GAP;
      room = Math.min(room, distance(x, y, b.x, b.y) - b.r - keep);
    }
    return room < smallest ? null : { room, host };
  };

  // The gaps, filled generation by generation: a random site takes a bubble if there is room
  // for at least the generation's smallest; one inside a bubble does only now and then.
  for (const { radius, tries: perBubble } of FILL) {
    const smallest = radius / SPREAD;
    // Room beyond this is more than the generation's largest bubble needs.
    const hash = new SpatialHash(bubbles, (radius * SPREAD) / PRESS);
    const tries = Math.round(
      (perBubble * Math.max(fill, 0) * PERIOD * PERIOD) / (Math.PI * radius * radius),
    );
    for (let k = 0; k < tries; k++) {
      const x = rand() * PERIOD;
      const y = rand() * PERIOD;
      const want = radius * SPREAD ** (2 * rand() - 1);
      const free = hash.free(x, y, smallest / PRESS);
      let room = free * PRESS;
      let host = -1;
      if (free < 0) {
        const site = rand() < INSIDE ? inside(x, y, smallest) : null;
        if (!site) continue;
        ({ room, host } = site);
      } else if (room < smallest) {
        continue;
      }
      bubbles.push({ x, y, r: Math.min(want, room), ...motion(), big: false, host });
      hash.add(bubbles.length - 1);
      overlaps.add(bubbles.length - 1);
    }
  }
  return bubbles;
};

/** What the shader reads: the bubbles and, per bin, the ones it must look at. */
export interface Bins {
  /**
   * Two vec4s per bubble: (x, y, radius, orbit radius) at rest, in world units, and
   * (orbit phase, turns per cycle, 1 + its host's index or 0 on the water, 1 if it is big).
   */
  bubbles: Float32Array<ArrayBuffer>;
  /** Per bin, row by row: where its bubbles start in `indices`, and how many there are. */
  ranges: Uint32Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
  /** The most bubbles in any bin. */
  most: number;
}

/**
 * Lists in each bin every bubble that comes within `reach(bubble)` of it as it orbits by up to
 * `drift` times its radius (and its host, if it has one, by its own): all a pixel needs to find
 * which bubble it is in, that bubble's walls and its nearest outline.
 */
export const binBubbles = (
  bubbles: readonly Bubble[],
  drift: number,
  reach: (bubble: Bubble) => number,
): Bins => {
  const n = BINS_PER_SIDE;
  const lists: number[][] = Array.from({ length: n * n }, () => []);
  const data = new Float32Array(bubbles.length * 8);
  const orbitOf = (b: Bubble) => Math.max(drift, 0) * b.r * b.wander;

  bubbles.forEach((b, i) => {
    const orbit = orbitOf(b);
    data.set([b.x, b.y, b.r, orbit, b.phase, b.turns, b.host + 1, b.big ? 1 : 0], i * 8);

    const carried = b.host >= 0 ? orbitOf(bubbles[b.host]) : 0;
    const e = b.r + orbit + carried + reach(b);
    for (let cy = Math.floor((b.y - e) / BIN_SIZE); cy <= Math.floor((b.y + e) / BIN_SIZE); cy++) {
      for (let cx = Math.floor((b.x - e) / BIN_SIZE); cx <= Math.floor((b.x + e) / BIN_SIZE); cx++) {
        // The distance from the bubble's centre to the bin (unwrapped, so on the bubble's side).
        const dx = Math.max(cx * BIN_SIZE - b.x, 0, b.x - (cx + 1) * BIN_SIZE);
        const dy = Math.max(cy * BIN_SIZE - b.y, 0, b.y - (cy + 1) * BIN_SIZE);
        if (dx * dx + dy * dy <= e * e) lists[mod(cy, n) * n + mod(cx, n)].push(i);
      }
    }
  });

  const ranges = new Uint32Array(n * n * 2);
  const indices = new Uint32Array(lists.reduce((sum, l) => sum + l.length, 0));
  let start = 0;
  let most = 0;
  lists.forEach((list, bin) => {
    ranges[bin * 2] = start;
    ranges[bin * 2 + 1] = list.length;
    indices.set(list, start);
    start += list.length;
    most = Math.max(most, list.length);
  });
  return { bubbles: data, ranges, indices, most };
};
