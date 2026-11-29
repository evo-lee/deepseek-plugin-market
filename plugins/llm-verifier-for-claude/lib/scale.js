// The 20-point letter scale, ported verbatim from the reference
// implementation (llm_verifier/fine_grained_reward.py and progress.py).
//
// Two different scales share the same letters:
//   * pairwise reward (select/compare): A = best, T = worst.
//   * progress tracking (track):        A = no progress, T = complete.
// The letters are chosen so the API returns a token-level distribution over
// the answer, which is what the fine-grained reward integrates over.

export const GRANULARITY = 20;

export const LETTERS = Array.from({ length: GRANULARITY }, (_, i) =>
  String.fromCharCode(65 + i));

export const SCALE_DESCRIPTION = [
  'Rate how likely the agent correctly solved the task on a ',
  '20-point scale using letters A through T:\n',
  '  A = clearly and completely succeeded with verified output (best)\n',
  '  B-D = succeeded with only minor issues\n',
  '  E-G = above average, mostly correct with some issues\n',
  '  H-J = uncertain, leans toward success\n',
  '  K-M = uncertain, leans toward failure\n',
  '  N-P = below average, significant issues remain\n',
  '  Q-S = failed with some partial progress\n',
  '  T = clearly and completely failed (worst)',
].join('');

export const SCORE_FORMAT = 'LETTER_A_TO_T';

/** Letter -> raw score on the pairwise scale (A = 20 ... T = 1). */
export const VALID_TOKENS = (() => {
  const table = new Map();
  for (let i = 0; i < GRANULARITY; i += 1) {
    const value = GRANULARITY - i;
    table.set(String.fromCharCode(65 + i), value);
    table.set(String.fromCharCode(97 + i), value);
  }
  return table;
})();

/** letter -> value in [0, 1] for the progress scale (A = 0 ... T = 1). */
export const LETTER_TO_VALUE = (() => {
  const table = new Map();
  for (let i = 0; i < GRANULARITY; i += 1) {
    const value = i / (GRANULARITY - 1);
    table.set(String.fromCharCode(65 + i), value);
    table.set(String.fromCharCode(97 + i), value);
  }
  return table;
})();

/** The [min, max] raw values spanned by the scale. */
export const VALUE_RANGE = (() => {
  const values = [...new Set(VALID_TOKENS.values())];
  return { min: Math.min(...values), max: Math.max(...values) };
})();
