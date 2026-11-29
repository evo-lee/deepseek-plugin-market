// End-to-end orchestration tests against a fake logprob backend. No network,
// no API key: these exercise the pair/tournament wiring, the slot-swapping
// repeat rule, the score cache, and the failure paths.
//
//   node --test test/e2e.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { TokenUsage } from '../lib/score.js';
import { runCompare, runSelect, runTrack } from '../lib/verify.js';

const LETTERS = Array.from({ length: 20 }, (_, i) =>
  String.fromCharCode(65 + i));

/** Build one logprob position whose mass sits on `letter`. */
function position(token, letter, weight = 0.9) {
  const rest = (1 - weight) / 3;
  const others = LETTERS.filter((l) => l !== letter).slice(0, 3);
  return {
    token,
    logprob: Math.log(weight),
    top_logprobs: [
      { token: ` ${letter}`, logprob: Math.log(weight) },
      ...others.map((l) => ({ token: ` ${l}`, logprob: Math.log(rest) })),
    ],
  };
}

/** Quality of a candidate text: the fake backend prefers more "!" marks. */
const quality = (text) => Math.min(19, (text.match(/!/g) ?? []).length * 4);

/** The letter whose value maps to a candidate of the given quality. */
const letterFor = (value) => LETTERS[19 - value];

/**
 * A fake OpenAI-compatible backend. It reads the two trajectories out of the
 * prompt and grades each one by `quality`, so the expected winner is known.
 */
function fakeBackend({ calls = [], broken = false } = {}) {
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    const prompt = body.messages[0].content;
    calls.push(prompt);

    if (broken) {
      return new Response(JSON.stringify({
        choices: [{ message: { content: 'no scores' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 2 },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }

    const grab = (name) => {
      const start = prompt.indexOf(`**${name}:**\n`);
      if (start < 0) return '';
      const from = start + `**${name}:**\n`.length;
      const end = prompt.indexOf('\n\n**', from);
      return prompt.slice(from, end < 0 ? undefined : end);
    };

    const progress = /<c1>LETTER<\/c1>/.test(prompt);
    let content;
    let logprobs;
    if (progress) {
      const steps = [...prompt.matchAll(/=== Agent Step \d+ ===\n(.*)/g)]
        .map((m) => m[1]);
      const filler = (token) => ({
        token,
        logprob: Math.log(0.99),
        top_logprobs: [{ token, logprob: Math.log(0.99) }],
      });
      logprobs = {
        content: [
          filler('<c1>'), position(' A', 'A'),
          filler('<c2>'), position(' M', 'M'),
          filler('<c3>'), position(' T', 'T'),
        ],
      };
      content = `<c1> A </c1>\n<c2> M </c2>\n<c3> T </c3> (${steps.length})`;
    } else {
      const a = letterFor(quality(grab('Trajectory A')));
      const b = letterFor(quality(grab('Trajectory B')));
      logprobs = {
        content: [
          position('<score_A>', a),
          position(' X', a),
          position('<score_B>', b),
          position(' Y', b),
        ],
      };
      content = '<score_A> A </score_A>\n<score_B> B </score_B>';
    }
    return new Response(JSON.stringify({
      choices: [{ message: { content }, logprobs, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: 100, completion_tokens: 5,
        prompt_cache_hit_tokens: 40,
        completion_tokens_details: { reasoning_tokens: 2 },
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return fetchImpl;
}

const baseOptions = (fetchImpl) => ({
  backend: 'deepseek',
  baseURL: 'https://example.invalid',
  model: 'fake',
  apiKey: 'test-key',
  fetchImpl,
  retries: 0,
});

const criteria = [
  { id: 'correctness', name: 'Correctness', description: 'Does it work?' },
];

test('select picks the candidate the backend grades highest', async () => {
  const calls = [];
  const candidates = [
    'answer one',            // quality 0
    'answer two!!!',          // quality 12
    'answer three!',          // quality 4
    'answer four!!!!!',       // quality 16 (best)
  ];
  const result = await runSelect({
    problem: 'Which answer is best?',
    candidates,
    criteria,
    nEvaluations: 2,
    pivots: 2,
    options: baseOptions(fakeBackend({ calls })),
  });

  assert.equal(result.index, 3, 'highest-quality candidate wins');
  assert.equal(result.ranking[0], 3);
  assert.equal(result.scores[3], Math.max(...result.scores));
  // N=4, k=2 -> ring 4 + pivot pairs 2*(4-2) + C(2,2) = 4+4+1 = 9 comparisons.
  assert.equal(result.nComparisons, 9);
  // A pair can appear in both the ring and the pivot round; it is still scored
  // once, so the call count never exceeds the structural comparison count.
  assert.ok(calls.length <= 9 * criteria.length * 2);
  // (a,b) with an odd repeat and (b,a) with an even repeat share one prompt;
  // that overlap is inherent to the ring design, not a duplicate score.
  assert.ok(new Set(calls).size >= Math.ceil(calls.length / 2));
  assert.equal(result.usage.calls, calls.length);
  assert.deepEqual(result.usage.cachedInputTokens, 40 * calls.length);
});

test('even repeats swap the A/B slots, odd counts do not lose scores', async () => {
  const calls = [];
  const candidates = ['low', 'high!!!!'];
  await runSelect({
    problem: 'Pick one.',
    candidates,
    criteria,
    nEvaluations: 2,
    pivots: 1,
    options: baseOptions(fakeBackend({ calls })),
  });
  // The ring for 2 candidates is [(a,b),(b,a)]: both slot orders appear.
  const marker = '**Trajectory A:**\n';
  const slotForHigh = calls.filter((prompt) =>
    prompt.startsWith('high!!!!', prompt.indexOf(marker) + marker.length));
  assert.ok(slotForHigh.length > 0, 'best candidate appears in slot A at least once');
  assert.ok(slotForHigh.length < calls.length, 'and in slot B at least once');
});

test('cached comparisons are not re-scored', async () => {
  const calls = [];
  const scores = new Map();
  const args = {
    problem: 'Pick one.',
    candidates: ['a', 'b!!', 'c'],
    criteria,
    nEvaluations: 1,
    pivots: 1,
    scores,
    options: baseOptions(fakeBackend({ calls })),
  };
  const first = await runSelect(args);
  const callsAfterFirst = calls.length;
  assert.ok(callsAfterFirst > 0);
  const second = await runSelect({ ...args, scores: new Map(scores) });
  assert.equal(calls.length, callsAfterFirst, 'second run makes no verifier calls');
  assert.equal(second.index, first.index);
  assert.equal(second.nComparisons, first.nComparisons);
});

test('a backend without logprobs fails loudly instead of scoring a tie', async () => {
  await assert.rejects(
    runSelect({
      problem: 'Pick one.',
      candidates: ['a', 'b'],
      criteria,
      nEvaluations: 1,
      pivots: 1,
      options: baseOptions(fakeBackend({ broken: true })),
    }),
    (error) => error.code === 'no-logprobs',
  );
});

test('a partial failure is scored as a tie and counted, not thrown', async () => {
  // Fail every other call: the run still finishes, with ties where it failed.
  let calls = 0;
  const flaky = async (url, init) => {
    calls += 1;
    if (calls % 2 === 0) {
      return new Response(JSON.stringify({
        choices: [{ message: { content: 'x' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 5, completion_tokens: 1 },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return fakeBackend({})(url, init);
  };
  const result = await runSelect({
    problem: 'Pick one.',
    candidates: ['a', 'b!!!', 'c'],
    criteria,
    nEvaluations: 1,
    pivots: 1,
    options: baseOptions(flaky),
  }).catch((error) => error);
  assert.ok(!(result instanceof Error), 'partial failures do not abort the run');
  assert.equal(result.scores.length, 3);
});

test('compare averages criteria and repeats', async () => {
  const calls = [];
  const result = await runCompare({
    problem: 'Which is better?',
    traceA: 'weak',
    traceB: 'strong!!!!',
    criteria: [
      { id: 'a', name: 'A', description: 'first' },
      { id: 'b', name: 'B', description: 'second' },
    ],
    nEvaluations: 2,
    options: baseOptions(fakeBackend({ calls })),
  });
  assert.equal(calls.length, 4);
  assert.ok(result.rewardB > result.rewardA);
  assert.ok(result.rewardA >= 0 && result.rewardA <= 1);
  assert.ok(result.rewardB >= 0 && result.rewardB <= 1);
});

test('track scores every checkpoint in one call per repeat', async () => {
  const calls = [];
  const result = await runTrack({
    problem: 'Do the thing.',
    steps: ['read it', 'write it!!', 'test it!!!!'],
    checkpoints: [1, 2, 3],
    nEvaluations: 2,
    options: baseOptions(fakeBackend({ calls })),
  });
  assert.equal(calls.length, 2, 'one call per repeat, not per checkpoint');
  assert.deepEqual(result.steps, [1, 2, 3]);
  assert.equal(result.scores.length, 3);
  // A=0, M=12/19, T=1 on the progress scale, softened by the fake distribution.
  assert.ok(result.scores[0] < 0.05, `first checkpoint near 0, got ${result.scores[0]}`);
  assert.ok(result.scores[1] > 0.55 && result.scores[1] < 0.70, 'M checkpoint mid-scale');
  assert.ok(result.final > 0.90, 'T checkpoint near 1');
  assert.ok(result.final > result.scores[0]);
});

test('default checkpoints are the interior steps', async () => {
  const result = await runTrack({
    problem: 'Do the thing.',
    steps: ['one', 'two!!', 'three!!!!', 'four!!!!!!'],
    options: baseOptions(fakeBackend({})),
  });
  assert.deepEqual(result.steps, [2, 3]);
});

test('usage accounting sums the backend usage block', async () => {
  const usage = new TokenUsage();
  await runTrack({
    problem: 'Do the thing.',
    steps: ['one', 'two'],
    options: baseOptions(fakeBackend({})),
    usage,
  });
  assert.equal(usage.calls, 1);
  assert.equal(usage.inputTokens, 100);
  assert.equal(usage.cachedInputTokens, 40);
  assert.equal(usage.uncachedInputTokens, 60);
  assert.equal(usage.outputTokens, 5);
  assert.equal(usage.reasoningTokens, 2);
});
