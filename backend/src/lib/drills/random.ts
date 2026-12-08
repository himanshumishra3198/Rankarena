/**
 * A seeded pseudo-random source.
 *
 * Drill generation has to be two things that pull against each other: varied,
 * so a candidate does not meet the same questions every morning, and
 * reproducible, so that the same inputs produce the same drill and the engine
 * can be tested at all. `Math.random()` gives the first and forbids the
 * second.
 *
 * Seeding from (user, exam, day) gives both: every candidate gets a different
 * shuffle, every day gets a different shuffle, and a test can generate twice
 * and compare.
 */

/** FNV-1a. Small, fast, and stable across runs and platforms. */
export function hashSeed(...parts: (string | number)[]): number {
  let h = 0x811c9dc5;
  const input = parts.join(" ");
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export interface Rng {
  /** Uniform in [0, 1). */
  next(): number;
  /** Integer in [0, n). */
  int(n: number): number;
  /** A fresh array, shuffled. */
  shuffle<T>(items: readonly T[]): T[];
  /** One item, or undefined from an empty list. */
  pick<T>(items: readonly T[]): T | undefined;
}

/** mulberry32 — short to state, well distributed over the few hundred draws
 * one drill needs. */
export function makeRng(seed: number): Rng {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => (n <= 0 ? 0 : Math.floor(next() * n));
  return {
    next,
    int,
    shuffle<T>(items: readonly T[]): T[] {
      const a = [...items];
      for (let i = a.length - 1; i > 0; i--) {
        const j = int(i + 1);
        [a[i], a[j]] = [a[j], a[i]];
      }
      return a;
    },
    pick<T>(items: readonly T[]): T | undefined {
      return items.length ? items[int(items.length)] : undefined;
    },
  };
}
