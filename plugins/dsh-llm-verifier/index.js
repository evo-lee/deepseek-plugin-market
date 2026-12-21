/**
 * Host half of `dsh-llm-verifier`.
 *
 * Exposes LLM-as-a-Verifier as three model-facing tools and one authenticated
 * route for the Web panel:
 *
 *   - `verifier_select`  best-of-N ranking with the Probabilistic Pivot
 *                        Tournament (O(Nk) pairwise verifications).
 *   - `verifier_compare` raw fine-grained rewards for one A/B comparison.
 *   - `verifier_track`   per-step progress curve for one agent trajectory.
 *   - GET /api/llm-verifier/state — the runs this process performed, for the
 *                        panel in the Web GUI.
 *
 * The verifier backend is called directly, not through `ctx.llm`: the method
 * needs the token-level logprob distribution at the score position, and the
 * Harness LLM stream carries text/tool-calls only. The key is resolved from
 * the `DEEPSEEK_API_KEY` credential record, then from the process environment.
 *
 * A run costs real tokens: each directed pair is scored once per criterion
 * and per repeat. `nEvaluations` and `pivots` are the cost dials.
 */

import { readFileSync } from 'node:fs'

import { resolveCriteria } from './lib/prompts.js'
import { DEEPSEEK_BASE_URL, TokenUsage, VerifierError } from './lib/score.js'
import { runSelect, runCompare, runTrack } from './lib/verify.js'

/** Plugin name used by the loader. */
export const name = 'llm-verifier'

/** The tool registry is the only hard dependency of the Host half. */
export const inject = ['tools']

/** Exact path under the shared `/api` channel owned by this plugin. */
const ROUTE_PATH = '/api/llm-verifier/state'

/** Recent runs kept for the panel; older runs are dropped. */
const MAX_RUNS = 20

/** Hard ceiling on candidates, so one call cannot fan out without bound. */
const MAX_CANDIDATES = 12

/** Longest trace text accepted per candidate. */
const MAX_TRACE_CHARS = 200_000

/**
 * Read the row configuration defensively: an unrecognized value falls back to
 * the documented default instead of failing activation.
 * @param raw - the row's `config` mapping, if any.
 * @returns resolved options.
 */
function resolveOptions(raw) {
  const given = raw !== null && typeof raw === 'object' ? raw : {}
  const text = (value, fallback) =>
    typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback
  const count = (value, fallback) =>
    typeof value === 'number' && Number.isInteger(value) && value > 0
      ? value
      : fallback
  const backend = text(given.backend, 'deepseek')
  return {
    backend,
    baseURL: text(given.baseURL, backend === 'deepseek' ? DEEPSEEK_BASE_URL : ''),
    model: text(given.model, 'deepseek-flash'),
    apiKeyRef: text(given.apiKeyRef, 'DEEPSEEK_API_KEY'),
    reasoningEffort: text(given.reasoningEffort, 'high'),
    maxTokens: count(given.maxTokens, backend === 'deepseek' ? 65536 : 4096),
    nEvaluations: count(given.nEvaluations, 2),
    pivots: count(given.pivots, 2),
    concurrency: count(given.concurrency, 8),
  }
}

/**
 * Resolve the verifier key from the credential store, then the environment.
 * @returns the key text, or undefined when neither source has one.
 */
async function resolveKey(ctx, apiKeyRef) {
  const credentials = ctx.get('credentials')
  if (credentials !== undefined && typeof credentials.resolve === 'function') {
    const hit = await credentials.resolve(apiKeyRef)
    if (hit !== null && typeof hit === 'object'
      && typeof hit.value === 'string' && hit.value.length > 0) {
      return hit.value
    }
  }
  const fromEnv = process.env[apiKeyRef]
  return typeof fromEnv === 'string' && fromEnv.length > 0 ? fromEnv : undefined
}

/** Bound one trace so a single call cannot send an unbounded prompt. */
function clip(text, limit = MAX_TRACE_CHARS) {
  const value = typeof text === 'string' ? text : String(text ?? '')
  if (value.length <= limit) return value
  return `${value.slice(0, limit)}\n\n[truncated ${value.length - limit} characters]`
}

/** One-line-per-fact rendering of a run for the model. */
function renderSelect(value) {
  const ranking = value.ranking
    .map((i) => `${i}=${value.scores[i].toFixed(3)}`)
    .join(', ')
  const lines = [
    `Winner: candidate ${value.winner} (0-based), mean preference ${value.scores[value.winner].toFixed(3)}`,
    `Ranking: ${ranking}`,
    `Criteria: ${value.criteria.join(', ')}`,
    `Verifier comparisons: ${value.comparisons}`,
    `Tokens: ${value.usage.calls} calls, ${value.usage.uncachedInputTokens} uncached input, ${value.usage.outputTokens} output`,
  ]
  if (value.failures > 0) {
    lines.push(`Note: ${value.failures} verifier call(s) failed and were scored as ties (0.5)`)
  }
  return lines.join('\n')
}

function renderCompare(value) {
  return [
    `Reward A: ${value.rewardA.toFixed(4)}`,
    `Reward B: ${value.rewardB.toFixed(4)}`,
    `Criteria: ${value.criteria.join(', ')}`,
    `Tokens: ${value.usage.calls} calls, ${value.usage.uncachedInputTokens} uncached input, ${value.usage.outputTokens} output`,
  ].join('\n')
}

function renderTrack(value) {
  const lines = value.steps.map((step, i) =>
    `after step ${step}: ${value.scores[i].toFixed(3)}`)
  lines.push(`Final progress: ${value.final.toFixed(3)}`)
  lines.push(`Tokens: ${value.usage.calls} calls, ${value.usage.uncachedInputTokens} uncached input, ${value.usage.outputTokens} output`)
  return lines.join('\n')
}

const usageSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['calls', 'inputTokens', 'uncachedInputTokens', 'outputTokens',
    'reasoningTokens'],
  properties: {
    calls: { type: 'integer' },
    inputTokens: { type: 'integer' },
    uncachedInputTokens: { type: 'integer' },
    outputTokens: { type: 'integer' },
    reasoningTokens: { type: 'integer' },
  },
}

const criteriaParameter = {
  type: 'array',
  description: 'What the verifier checks, 2-4 narrow criteria rather than one broad one. Each criterion is scored independently for every comparison.',
  items: {
    type: 'object',
    additionalProperties: false,
    properties: {
      name: {
        type: 'string',
        description: 'Short criterion name, e.g. "Final Answer Correctness".',
      },
      description: {
        type: 'string',
        description: 'How to score it: say where to look, what scores high, what scores low, and what to ignore.',
      },
    },
    required: ['name', 'description'],
  },
}

const criteriaFileParameter = {
  type: 'string',
  description: 'Criteria file path, or a bundled name such as "swe_bench" or "terminal_bench". Use this instead of `criteria` for a reusable checklist; a ground-truth note in the file is passed to the verifier.',
}

/** The criteria argument, with an explicit message when neither form is given. */
function criteriaArgument(args) {
  if (args.criteriaFile !== undefined) return args.criteriaFile
  if (args.criteria !== undefined) return args.criteria
  throw new Error('Provide `criteria` (what the verifier should check) or '
    + '`criteriaFile` (a bundled checklist name such as "swe_bench", or a '
    + 'Markdown file path).')
}

/** Shared `execute` wrapper: key resolution, run recording, error capture. */
function createRunner(ctx, options, runs) {
  return async (kind, exec, body) => {
    const apiKey = await resolveKey(ctx, options.apiKeyRef)
    if (apiKey === undefined) {
      throw new Error(
        `No verifier API key: set the ${options.apiKeyRef} credential or export `
        + `it in the environment. Verification needs a backend that returns `
        + 'token-level logprobs (DeepSeek, or an OpenAI-compatible server).')
    }
    const started = Date.now()
    const usage = new TokenUsage()
    const verifierOptions = {
      backend: options.backend,
      baseURL: options.baseURL,
      model: options.model,
      apiKey,
      reasoningEffort: options.reasoningEffort,
      maxTokens: options.maxTokens,
      signal: exec.signal,
    }
    const record = {
      id: `${started.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      at: started,
      kind,
      status: 'running',
      model: options.model,
    }
    runs.unshift(record)
    if (runs.length > MAX_RUNS) runs.length = MAX_RUNS
    try {
      const result = await body({ verifierOptions, usage, record })
      record.status = 'done'
      record.durationMs = Date.now() - started
      record.usage = result.usage
      return result
    } catch (error) {
      record.status = 'error'
      record.durationMs = Date.now() - started
      record.error = error instanceof VerifierError
        ? `${error.code}: ${error.message}`
        : String(error?.message ?? error)
      record.failures = usage.failedCalls
      throw error
    }
  }
}

/**
 * Register the three verification tools and the panel route.
 * @param ctx - plugin context carrying the tool registry.
 * @param config - optional row configuration (`backend`, `model`, `baseURL`,
 *   `apiKeyRef`, `nEvaluations`, `pivots`, `concurrency`, `maxTokens`,
 *   `reasoningEffort`).
 */
export function apply(ctx, config) {
  const options = resolveOptions(config)
  const runs = []

  /** The directory relative criteria paths resolve against. */
  const cwdOf = (exec) => {
    try {
      const working = ctx.get('workingDirectory')
      if (working !== undefined && exec?.agent?.session !== undefined) {
        const dir = working.get(exec.agent.session)
        if (typeof dir === 'string' && dir.length > 0) return dir
      }
    } catch {
      // Fall through to the process directory.
    }
    return process.cwd()
  }

  const run = createRunner(ctx, options, runs)

  ctx.effect(() => ctx.tools.register({
    name: 'verifier_select',
    description:
      'Rank several candidate answers or trajectories for one task and pick the '
      + 'best. Each candidate is scored by the probability mass the verifier '
      + 'model assigns to a graded letter, so the score is fine-grained rather '
      + 'than a single label. Costs one verifier call per criterion, repeat and '
      + 'compared pair; raise `pivots` for accuracy, lower it for cost.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        problem: {
          type: 'string',
          description: 'The task the candidates were trying to solve, including any constraints a correct result must satisfy.',
        },
        candidates: {
          type: 'array',
          description: 'One entry per candidate answer or agent trajectory (2-12). Put the full text in, not a file path.',
          items: {
            type: 'string',
            description: 'One candidate answer or trajectory, including the observed output that proves it worked.',
          },
        },
        criteria: criteriaParameter,
        criteriaFile: criteriaFileParameter,
        pivots: {
          type: 'integer',
          description: 'How many leading candidates become pivots (default 2). Cost grows as O(N*P); higher compares the top candidates more carefully.',
        },
        nEvaluations: {
          type: 'integer',
          description: 'Independent verifier repeats per comparison (default 2). Odd repeats swap the A/B slots so positional bias cancels.',
        },
        seed: {
          type: 'integer',
          description: 'Seed for the random comparison cycle (default 0). Same seed and inputs replay the same tournament.',
        },
      },
      required: ['problem', 'candidates'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['winner', 'ranking', 'scores', 'comparisons', 'failures',
          'criteria', 'usage'],
        properties: {
          winner: { type: 'integer' },
          ranking: { type: 'array', items: { type: 'integer' } },
          scores: { type: 'array', items: { type: 'number' } },
          comparisons: { type: 'integer' },
          failures: { type: 'integer' },
          criteria: { type: 'array', items: { type: 'string' } },
          usage: usageSchema,
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderSelect(value) }],
    },
    presentCall: (args) => ({
      card: 'generic',
      title: `Verifier: best of ${args.candidates?.length ?? 0}`,
      kind: 'other',
      rawInput: args.problem,
    }),
    async execute(args, exec) {
      if (!Array.isArray(args.candidates) || args.candidates.length === 0) {
        throw new Error('`candidates` must list at least one candidate')
      }
      if (args.candidates.length > MAX_CANDIDATES) {
        throw new Error(`\`candidates\` is limited to ${MAX_CANDIDATES} entries; `
          + 'rank a shortlist instead of every option')
      }
      const { note, criteria } = await resolveCriteria(
        criteriaArgument(args), { cwd: cwdOf(exec) })
      const candidates = args.candidates.map((c) => clip(c))

      return run('select', exec, async ({ verifierOptions, usage, record }) => {
        record.problem = clip(args.problem, 400)
        record.candidates = candidates.length
        record.criteria = criteria.map((c) => c.id)
        record.criteriaFile = args.criteriaFile
        const result = await runSelect({
          problem: args.problem,
          candidates,
          criteria,
          note,
          nEvaluations: Math.max(1, args.nEvaluations ?? options.nEvaluations),
          pivots: Math.max(1, args.pivots ?? options.pivots),
          seed: Number.isInteger(args.seed) ? args.seed : 0,
          options: verifierOptions,
          usage,
          concurrency: options.concurrency,
          signal: exec.signal,
          onProgress: (progress) => {
            record.progress = progress
          },
        })
        record.winner = result.index
        record.scores = result.scores
        record.ranking = result.ranking
        record.comparisons = result.nComparisons
        record.pivots = result.pivots
        record.failures = result.failures
        record.usage = result.usage
        return {
          winner: result.index,
          ranking: result.ranking,
          scores: result.scores,
          comparisons: result.nComparisons,
          failures: result.failures,
          criteria: result.criteriaIds,
          usage: pickUsage(result.usage),
        }
      })
    },
  }), 'llm-verifier: verifier_select')

  ctx.effect(() => ctx.tools.register({
    name: 'verifier_compare',
    description:
      'Score one pair of candidate answers against a task and report both '
      + 'fine-grained rewards in [0, 1]. Use it to decide between two options, '
      + 'or to score a revised answer against the original.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        problem: {
          type: 'string',
          description: 'The task both candidates were trying to solve.',
        },
        candidateA: {
          type: 'string',
          description: 'First candidate, shown to the verifier in slot A.',
        },
        candidateB: {
          type: 'string',
          description: 'Second candidate, shown to the verifier in slot B.',
        },
        criteria: criteriaParameter,
        criteriaFile: criteriaFileParameter,
        nEvaluations: {
          type: 'integer',
          description: 'Independent verifier repeats per criterion (default 1). The rewards are their mean; repeats do not swap slots here.',
        },
      },
      required: ['problem', 'candidateA', 'candidateB'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['rewardA', 'rewardB', 'criteria', 'usage'],
        properties: {
          rewardA: { type: 'number' },
          rewardB: { type: 'number' },
          criteria: { type: 'array', items: { type: 'string' } },
          usage: usageSchema,
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderCompare(value) }],
    },
    presentCall: () => ({
      card: 'generic',
      title: 'Verifier: compare two candidates',
      kind: 'other',
    }),
    async execute(args, exec) {
      const { note, criteria } = await resolveCriteria(
        criteriaArgument(args), { cwd: cwdOf(exec) })
      return run('compare', exec, async ({ verifierOptions, usage, record }) => {
        record.problem = clip(args.problem, 400)
        record.criteria = criteria.map((c) => c.id)
        const result = await runCompare({
          problem: args.problem,
          traceA: clip(args.candidateA),
          traceB: clip(args.candidateB),
          criteria,
          note,
          nEvaluations: Math.max(1, args.nEvaluations ?? 1),
          options: verifierOptions,
          usage,
          concurrency: options.concurrency,
          signal: exec.signal,
        })
        record.scores = [result.rewardA, result.rewardB]
        record.usage = result.usage
        return {
          rewardA: result.rewardA,
          rewardB: result.rewardB,
          criteria: result.criteriaIds,
          usage: pickUsage(result.usage),
        }
      })
    },
  }), 'llm-verifier: verifier_compare')

  ctx.effect(() => ctx.tools.register({
    name: 'verifier_track',
    description:
      'Score how close an agent trajectory was to done after each step, on a '
      + '0-1 progress scale. One verifier call covers every checkpoint, so cost '
      + 'does not grow with trajectory length. Use it to compare two attempts, '
      + 'or to find the step where an attempt went wrong.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        problem: {
          type: 'string',
          description: 'The task the agent was given.',
        },
        steps: {
          type: 'array',
          description: 'The agent steps in order, each one action plus the output it produced.',
          items: {
            type: 'string',
            description: 'One step: what the agent did and what it observed.',
          },
        },
        checkpoints: {
          type: 'array',
          description: '1-based step numbers to score, e.g. [2, 5, 9]. Defaults to the interior steps.',
          items: { type: 'integer' },
        },
        nEvaluations: {
          type: 'integer',
          description: 'Independent repeats of the whole curve (default 1); the reported curve is their mean.',
        },
      },
      required: ['problem', 'steps'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['steps', 'scores', 'final', 'usage'],
        properties: {
          steps: { type: 'array', items: { type: 'integer' } },
          scores: { type: 'array', items: { type: 'number' } },
          final: { type: 'number' },
          usage: usageSchema,
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderTrack(value) }],
    },
    presentCall: (args) => ({
      card: 'generic',
      title: `Verifier: progress over ${args.steps?.length ?? 0} steps`,
      kind: 'other',
    }),
    async execute(args, exec) {
      if (!Array.isArray(args.steps) || args.steps.length === 0) {
        throw new Error('`steps` must list at least one step')
      }
      return run('track', exec, async ({ verifierOptions, usage, record }) => {
        record.problem = clip(args.problem, 400)
        record.steps = args.steps.length
        const result = await runTrack({
          problem: args.problem,
          steps: args.steps.map((s) => clip(s)),
          checkpoints: Array.isArray(args.checkpoints) ? args.checkpoints : undefined,
          nEvaluations: Math.max(1, args.nEvaluations ?? 1),
          options: verifierOptions,
          usage,
          concurrency: options.concurrency,
          signal: exec.signal,
        })
        record.scores = result.scores
        record.checkpoints = result.steps
        record.final = result.final
        record.usage = result.usage
        return {
          steps: result.steps,
          scores: result.scores,
          final: result.final,
          usage: pickUsage(result.usage),
        }
      })
    },
  }), 'llm-verifier: verifier_track')

  // A skill teaches the agent when the tools are worth their token cost.
  ctx.inject(['skills'], (child) => {
    if (typeof child.skills?.register !== 'function') return
    let content
    try {
      content = readFileSync(new URL('./skill/SKILL.md', import.meta.url),
        'utf8')
    } catch {
      return
    }
    child.effect(() => child.skills.register({
      name: 'llm-verifier',
      description: 'Rank candidate answers or score an agent trajectory\'s '
        + 'progress with a graded verifier reward. Use when several plausible '
        + 'answers compete, after revising an answer, or when a long agent run '
        + 'needs a progress check; not for a single answer you can verify by '
        + 'running it.',
      source: 'bundled',
      content,
      invocation: { modelInvocable: true, userInvocable: true },
    }), 'llm-verifier: skill')
  })

  // The panel route: the runs this process performed, plus backend readiness.
  ctx.inject(['connection'], (child) => {
    const connection = child.get('connection')
    if (connection === undefined
      || typeof connection.fetch?.register !== 'function') {
      return
    }
    child.effect(() => connection.fetch.register({
      path: ROUTE_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => {
        let configured = false
        try {
          configured = (await resolveKey(ctx, options.apiKeyRef)) !== undefined
        } catch {
          configured = false
        }
        const body = {
          version: 1,
          fetchedAt: Date.now(),
          backend: { configured, model: options.model, baseUrl: options.baseURL, keyRef: options.apiKeyRef },
          runs: runs.slice(0, MAX_RUNS),
        }
        return new Response(JSON.stringify(body), {
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          },
        })
      },
    }), 'llm-verifier: state route')
  })
}

/** The subset of a usage snapshot the tool output schema carries. */
function pickUsage(usage) {
  return {
    calls: usage.calls,
    inputTokens: usage.inputTokens,
    uncachedInputTokens: usage.uncachedInputTokens,
    outputTokens: usage.outputTokens,
    reasoningTokens: usage.reasoningTokens,
  }
}
