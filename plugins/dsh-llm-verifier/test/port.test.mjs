// Parity tests: the JavaScript port must reproduce the reference Python
// implementation case for case. The fixture in test/fixtures/ was produced
// from the unmodified upstream package; see test/fixtures/README.md.
//
//   node --test test/port.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  GRANULARITY, LETTER_TO_VALUE, SCALE_DESCRIPTION,
} from '../lib/scale.js';
import {
  accumulate, bradleyTerry, pivotRoundPairs, ringCycle, selectBest,
  selectPivots,
} from '../lib/ppt.js';
import {
  buildPrompt, buildProgressPrompt, formatSteps,
} from '../lib/prompts.js';
import {
  extractProgressScores, extractScore, expectedValueFromAlts,
} from '../lib/score.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const oracle = JSON.parse(
  await readFile(join(HERE, 'fixtures', 'expected.json'), 'utf8'));

const close = (actual, expected, label, eps = 1e-12) => {
  assert.ok(Math.abs(actual - expected) <= eps,
    `${label}: expected ${expected}, got ${actual} (delta ${actual - expected})`);
};

test('scale constants match the reference implementation', () => {
  assert.equal(GRANULARITY, oracle.granularity);
  assert.equal(SCALE_DESCRIPTION, oracle.scaleDescription);
  for (const [letter, value] of Object.entries(oracle.letterToValue)) {
    close(LETTER_TO_VALUE.get(letter), value, `letter ${letter}`);
  }
});

test('pairwise score extraction is bit-identical to Python', () => {
  for (const c of oracle.pairwise) {
    const got = extractScore(
      { text: c.text ?? '', tokens: c.tokens, alts: c.logprobs }, c.tag);
    close(got, c.expected, c.name);
  }
});

test('pairwise prompt text is character-identical to Python', () => {
  for (const c of oracle.prompts) {
    const got = buildPrompt({
      problem: c.problem,
      traceA: c.traceA,
      traceB: c.traceB,
      criterion: c.criterion,
      note: c.note,
      nImages: c.nImages,
    });
    assert.equal(got, c.expected, `prompt ${c.name}`);
  }
});

test('Bradley-Terry matches Python', () => {
  for (const c of oracle.ppt) {
    close(bradleyTerry(c.rewards[0], c.rewards[1]), c.bt[0], 'bt(ra,rb)');
    close(bradleyTerry(0, 0), c.bt[1], 'bt(0,0)');
    close(bradleyTerry(0.25, 0.9), c.bt[2], 'bt(0.25,0.9)');
  }
});

test('pivot tournament aggregates, pivots and winner exactly as Python', () => {
  for (const c of oracle.ppt) {
    const score = (a, b) => [c.rewards[a], c.rewards[b]];
    const w = new Array(c.n).fill(0);
    const counts = new Array(c.n).fill(0);

    accumulate(c.ring, score, w, counts);
    c.ringW.forEach((v, i) => close(w[i], v, `${c.name} ringW[${i}]`));
    c.ringC.forEach((v, i) => assert.equal(counts[i], v, `${c.name} ringC`));

    const pivots = selectPivots(w, counts, c.k);
    assert.deepEqual(pivots, c.pivots, `${c.name} pivots`);

    const pairs = pivotRoundPairs(c.n, pivots);
    assert.deepEqual(pairs, c.pivotPairs, `${c.name} pivot pairs`);

    const result = selectBest(c.n, c.ring, c.k, score);
    assert.equal(result.best, c.best, `${c.name} winner`);
    assert.equal(result.nComparisons, c.nComparisons, `${c.name} cost`);
    c.finalW.forEach((v, i) => close(result.w[i], v, `${c.name} w[${i}]`));
    c.finalC.forEach((v, i) => assert.equal(result.c[i], v, `${c.name} c`));
    c.meanPref.forEach((v, i) =>
      close(result.meanPreference[i], v, `${c.name} meanPref[${i}]`));
  }
});

test('ring pass is a Hamiltonian cycle over every candidate', () => {
  for (const n of [2, 3, 5, 8]) {
    const ring = ringCycle(n, () => 0.42);
    assert.equal(ring.length, n);
    assert.deepEqual([...new Set(ring.map((p) => p[0]))].sort(),
      [...Array(n).keys()]);
    assert.deepEqual([...new Set(ring.map((p) => p[1]))].sort(),
      [...Array(n).keys()]);
  }
  assert.deepEqual(ringCycle(1), []);
});

test('progress prompt text is character-identical to Python', () => {
  for (const c of oracle.progressPrompts) {
    const got = buildProgressPrompt({
      problem: c.problem,
      trajectory: c.trajectory,
      nSteps: c.nSteps,
      checkpoints: c.checkpoints,
      nImages: c.nImages,
    });
    assert.equal(got, c.expected, `progress prompt ${c.name}`);
  }
  assert.equal(formatSteps(['  a  ', 'b']), '=== Agent Step 1 ===\na\n\n'
    + '=== Agent Step 2 ===\nb\n');
});

test('progress score decoding matches Python', () => {
  for (const c of oracle.progress) {
    const got = extractProgressScores(
      { text: c.text, tokens: c.tokens, alts: c.logprobs }, c.n);
    assert.deepEqual(got, c.expected, `progress ${c.name}`);
  }
});

test('progress expectation ignores tokens that are not scale letters', () => {
  assert.equal(expectedValueFromAlts([['zzz', -0.1], ['??', -2]]), null);
  close(expectedValueFromAlts([[' A', 0], [' B', 0]]), 0.5 / 19,
    'A and B equally likely');
  // `n` is a lowercase scale letter, so a bare "no" still counts as N.
  close(expectedValueFromAlts([[' yes', -0.1], ['no', -2]]),
    0.6842105263157895, 'lowercase n is a scale letter');
});
