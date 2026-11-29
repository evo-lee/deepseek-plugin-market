// Orchestration for the three entry points, ported from
// llm_verifier/__init__.py (select, compare) and progress.py (track).
//
// Cost control is the point of the design: `select` scores only the directed
// pairs the Probabilistic Pivot Tournament actually needs, and every
// (criterion, repeat) result is cached by directed pair.

import {
  accumulate, ringCycle, selectBest, pivotRoundPairs, selectPivots,
  seededRandom,
} from './ppt.js';
import {
  VerifierError, TokenUsage, callVerifier, extractProgressScores,
  extractScore,
} from './score.js';
import { buildPrompt, buildProgressPrompt, formatSteps } from './prompts.js';

export const CACHE_NAMESPACE = 'task';

export function cacheKey(criteriaId, a, b, rep) {
  return `${criteriaId}|${CACHE_NAMESPACE}|${a},${b}|${rep}`;
}

/** Concurrency-limited map that preserves order. */
export async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from(
    { length: Math.max(1, Math.min(limit, items.length)) }, async () => {
      for (;;) {
        const index = next;
        next += 1;
        if (index >= items.length) return;
        results[index] = await worker(items[index], index);
      }
    });
  await Promise.all(runners);
  return results;
}

/** Fine-grained rewards (R_a, R_b) averaged over criteria and repeats. */
export function directedReward(scores, a, b, criteriaIds, nReps) {
  if (a === b) return [0.5, 0.5];
  let sa = 0;
  let sb = 0;
  let count = 0;
  for (const cid of criteriaIds) {
    for (let rep = 0; rep < nReps; rep += 1) {
      const entry = scores.get(cacheKey(cid, a, b, rep));
      sa += entry?.score_A ?? 0.5;
      sb += entry?.score_B ?? 0.5;
      count += 1;
    }
  }
  return count ? [sa / count, sb / count] : [0.5, 0.5];
}

/**
 * Score every (criterion, repeat) of the requested directed pairs and merge
 * into `scores`.
 *
 * Odd repeats swap the prompt slots (scores are recorded back in candidate
 * order), so with nReps >= 2 the verifier's positional bias cancels within
 * each comparison. One job per distinct prompt prefix runs first to populate
 * the backend's prefix cache before the rest fan out.
 */
export async function scoreDirectedPairs({
  problem, candidates, pairs, criteria, note = '', nReps = 1,
  options, usage, scores, concurrency = 8, signal, onError = 'tie',
  onProgress,
}) {
  const jobs = [];
  for (const [a, b] of pairs) {
    for (const criterion of criteria) {
      for (let rep = 0; rep < nReps; rep += 1) {
        const key = cacheKey(criterion.id, a, b, rep);
        if (scores.has(key)) continue;
        const swap = rep % 2 === 1;
        jobs.push({
          key,
          swap,
          criterion,
          rep,
          // Jobs sharing a (task, slot-A, slot-B) triple share a prompt
          // prefix on the backend, so they are warmed together.
          prefix: swap ? `${b},${a}` : `${a},${b}`,
          traceA: swap ? candidates[b] : candidates[a],
          traceB: swap ? candidates[a] : candidates[b],
        });
      }
    }
  }
  // Warm one job per distinct prompt prefix first, then fan out the rest
  // against the now-populated prefix cache.
  const seenPrefix = new Set();
  const warm = [];
  const rest = [];
  for (const job of jobs) {
    if (seenPrefix.has(job.prefix)) rest.push(job);
    else {
      seenPrefix.add(job.prefix);
      warm.push(job);
    }
  }

  const errors = [];
  let done = 0;

  const runOne = async (job) => {
    const prompt = buildPrompt({
      problem,
      traceA: job.traceA,
      traceB: job.traceB,
      criterion: job.criterion,
      note,
    });
    const response = await callVerifier(options, prompt, { usage });
    let ra = extractScore(response, '<score_A>');
    let rb = extractScore(response, '<score_B>');
    if (job.swap) [ra, rb] = [rb, ra];
    scores.set(job.key, { score_A: ra, score_B: rb });
  };

  const runPhase = async (phaseJobs) => {
    await mapLimit(phaseJobs, concurrency, async (job) => {
      try {
        await runOne(job);
      } catch (error) {
        if (onError === 'raise') throw error;
        errors.push(error);
        // A failed call counts as a tie for this run only; it is never
        // persisted, so a retry can score it properly.
        scores.set(job.key, { score_A: 0.5, score_B: 0.5, error: true });
      }
      done += 1;
      onProgress?.({ done, total: jobs.length, errors: errors.length });
    });
  };

  await runPhase(warm);
  await runPhase(rest);
  return { scores, errors, calls: jobs.length };
}

/**
 * Best-of-N selection with the Probabilistic Pivot Tournament.
 * Returns the winner, the ranking, and the accounting for the run.
 */
export async function runSelect({
  problem, candidates, criteria, note = '', nEvaluations = 2, pivots = 2,
  seed = 0, options, usage = new TokenUsage(), scores = new Map(),
  concurrency = 8, signal, onProgress,
}) {
  const n = candidates.length;
  const criteriaIds = criteria.map((c) => c.id);
  if (!n) throw new VerifierError('need at least one candidate');
  if (n === 1) {
    return {
      index: 0, best: candidates[0], scores: [1], nComparisons: 0,
      ranking: [0], criteriaIds, pivots: [], usage: usage.snapshot(),
    };
  }
  const k = Math.min(Math.max(1, pivots), n);

  // Phase A: the ring pass; slot bias cancels around the cycle.
  const ring = ringCycle(n, seededRandom(seed));
  const failures = [];
  const trackFailure = (phase) => { failures.push(...phase.errors); };
  trackFailure(await scoreDirectedPairs({
    problem, candidates, pairs: ring, criteria, note,
    nReps: nEvaluations, options, usage, scores, concurrency, signal,
    onProgress,
  }));

  const score = (a, b) => directedReward(scores, a, b, criteriaIds,
    nEvaluations);
  const ringW = new Array(n).fill(0);
  const ringC = new Array(n).fill(0);
  accumulate(ring, score, ringW, ringC);
  const pivotSet = selectPivots(ringW, ringC, k);

  // Phase B: every non-pivot vs pivot, plus pivot vs pivot.
  const pivotPairs = pivotRoundPairs(n, pivotSet);
  trackFailure(await scoreDirectedPairs({
    problem, candidates, pairs: pivotPairs, criteria, note,
    nReps: nEvaluations, options, usage, scores, concurrency, signal,
    onProgress,
  }));

  // A partial failure is a tie for this run; a run with no readable score at
  // all is a broken backend, and a ranking built entirely from ties would be
  // meaningless.
  const scored = [...scores.values()].filter((entry) => !entry.error);
  if (scores.size > 0 && scored.length === 0) throw failures[0];

  const final = selectBest(n, ring, k, score);
  const ranking = Array.from({ length: n }, (_, i) => i).sort((x, y) => {
    const d = final.meanPreference[y] - final.meanPreference[x];
    return d !== 0 ? d : x - y;
  });
  return {
    index: final.best,
    best: candidates[final.best],
    scores: final.meanPreference,
    ranking,
    nComparisons: final.nComparisons,
    pivots: final.pivots,
    failures: failures.length,
    ring,
    pivotPairs,
    criteriaIds,
    usage: usage.snapshot(),
  };
}

/**
 * Raw pairwise rewards for one directed comparison. A single directed call
 * does not cancel slot bias the way `select`'s ring pass does.
 */
export async function runCompare({
  problem, traceA, traceB, criteria, note = '', nEvaluations = 1,
  options, usage = new TokenUsage(), concurrency = 8, signal,
}) {
  const jobs = [];
  for (const criterion of criteria) {
    for (let rep = 0; rep < nEvaluations; rep += 1) jobs.push(criterion);
  }
  const pairs = await mapLimit(jobs, Math.min(concurrency, jobs.length),
    async (criterion) => {
      const prompt = buildPrompt({
        problem, traceA, traceB, criterion, note,
      });
      const response = await callVerifier(options, prompt, { usage });
      return [
        extractScore(response, '<score_A>'),
        extractScore(response, '<score_B>'),
      ];
    });
  let ra = 0;
  let rb = 0;
  for (const [a, b] of pairs) {
    ra += a;
    rb += b;
  }
  return {
    rewardA: ra / pairs.length,
    rewardB: rb / pairs.length,
    criteriaIds: criteria.map((c) => c.id),
    usage: usage.snapshot(),
  };
}

/** Default checkpoints: the interior steps (every step when short). */
export function defaultCheckpoints(totalSteps) {
  if (totalSteps <= 0) return [];
  if (totalSteps > 2) {
    return Array.from({ length: totalSteps - 2 }, (_, i) => i + 2);
  }
  return Array.from({ length: totalSteps }, (_, i) => i + 1);
}

/**
 * Per-step progress curve for a finished trajectory: one verifier call per
 * repeat scores every checkpoint at once.
 */
export async function runTrack({
  problem, steps, checkpoints, nEvaluations = 1, options,
  usage = new TokenUsage(), concurrency = 8, signal,
}) {
  const total = steps.length;
  if (!total) throw new VerifierError('need at least one step');
  const points = checkpoints?.length ? [...checkpoints] : defaultCheckpoints(total);
  const bad = points.filter((k) => !Number.isInteger(k) || k < 1 || k > total);
  if (bad.length) {
    throw new VerifierError(
      `checkpoints out of range 1..${total}: ${JSON.stringify(bad)}`);
  }
  if (nEvaluations < 1) throw new VerifierError('nEvaluations must be >= 1');

  const prompt = buildProgressPrompt({
    problem,
    trajectory: formatSteps(steps),
    nSteps: total,
    checkpoints: points,
  });
  const reps = await mapLimit(
    Array.from({ length: nEvaluations }, (_, i) => i),
    Math.min(concurrency, nEvaluations),
    async () => {
      const response = await callVerifier(options, prompt, { usage });
      return extractProgressScores(response, points.length);
    },
  );

  const scores = points.map((_, i) => {
    const values = reps.map((rep) => rep[i]).filter((v) => v !== null);
    return values.length
      ? values.reduce((a, b) => a + b, 0) / values.length
      : 0.5;
  });
  return {
    steps: points,
    scores,
    perRepScores: reps,
    final: scores[scores.length - 1] ?? 0,
    usage: usage.snapshot(),
  };
}
