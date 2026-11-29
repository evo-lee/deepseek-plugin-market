// Probabilistic Pivot Tournament (PPT), ported from
// llm_verifier/pivot_tournament.py. O(Nk) best-of-N instead of O(N^2).

import { randomInt } from 'node:crypto';

/**
 * Bradley-Terry soft win: p(a beats b) from rewards in [0, 1].
 */
export function bradleyTerry(ra, rb) {
  return 1 / (1 + Math.exp(-(ra - rb)));
}

/**
 * The N directed adjacent pairs of a random Hamiltonian cycle over `n`
 * candidates. Every candidate occupies the A slot once and the B slot once,
 * so the verifier's positional bias cancels around the ring.
 */
export function ringCycle(n, rng = Math.random) {
  if (n <= 1) return [];
  const perm = Array.from({ length: n }, (_, i) => i);
  // Fisher-Yates, same distribution as Python's rng.shuffle.
  for (let i = n - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = perm[i];
    perm[i] = perm[j];
    perm[j] = tmp;
  }
  return perm.map((value, t) => [value, perm[(t + 1) % n]]);
}

/**
 * Score each directed pair and aggregate soft wins into `w` / `c` in place.
 * `score(a, b)` returns `[R_a, R_b]`.
 */
export function accumulate(pairs, score, w, c) {
  for (const [a, b] of pairs) {
    const [ra, rb] = score(a, b);
    const p = bradleyTerry(ra, rb);
    w[a] += p;
    c[a] += 1;
    w[b] += 1 - p;
    c[b] += 1;
  }
}

const meanPreference = (w, c, i) => (c[i] ? w[i] / c[i] : 0);

/** Top-k candidates by mean preference, ties broken by index. */
export function selectPivots(w, c, k) {
  const n = w.length;
  const order = Array.from({ length: n }, (_, i) => i);
  order.sort((a, b) => {
    const d = meanPreference(w, c, b) - meanPreference(w, c, a);
    return d !== 0 ? d : a - b;
  });
  return order.slice(0, Math.min(k, n));
}

/** Every non-pivot vs pivot, then pivot vs pivot (lower index takes slot A). */
export function pivotRoundPairs(n, pivots) {
  const pivotSet = new Set(pivots);
  const nonPivots = [];
  for (let i = 0; i < n; i += 1) if (!pivotSet.has(i)) nonPivots.push(i);
  const pairs = [];
  for (const i of nonPivots) for (const p of pivots) pairs.push([i, p]);
  const sorted = [...pivots].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i += 1) {
    for (let j = i + 1; j < sorted.length; j += 1) {
      pairs.push([sorted[i], sorted[j]]);
    }
  }
  return pairs;
}

/**
 * Full tournament given a pre-sampled ring.
 * Returns { best, nComparisons, w, c, pivots, ring, pivotPairs }.
 */
export function selectBest(n, ring, k, score) {
  const w = new Array(n).fill(0);
  const c = new Array(n).fill(0);

  accumulate(ring, score, w, c);
  const pivots = selectPivots(w, c, k);
  const pivotPairs = pivotRoundPairs(n, pivots);
  accumulate(pivotPairs, score, w, c);

  let best = 0;
  for (let i = 1; i < n; i += 1) {
    if (meanPreference(w, c, i) > meanPreference(w, c, best)) best = i;
  }
  return {
    best,
    nComparisons: ring.length + pivotPairs.length,
    w,
    c,
    pivots,
    ring,
    pivotPairs,
    meanPreference: Array.from({ length: n }, (_, i) =>
      meanPreference(w, c, i)),
  };
}

/**
 * A deterministic [0, 1) generator so identical seeds replay the identical
 * tournament (mulberry32). `seed = null` uses Math.random.
 */
export function seededRandom(seed) {
  if (seed === null || seed === undefined) {
    return () => randomInt(0, 2 ** 32) / 2 ** 32;
  }
  let state = (seed >>> 0) || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
