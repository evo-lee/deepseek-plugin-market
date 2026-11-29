#!/usr/bin/env node
/**
 * Zero-dependency Stdio MCP server for the standalone `llm-verifier`
 * Antigravity plugin.
 *
 * Exposes three tools powered by `./lib/`:
 *   - `verifier_select`  Best-of-N selection via Probabilistic Pivot Tournament
 *   - `verifier_compare` Fine-grained A/B pairwise reward comparison
 *   - `verifier_track`   Per-step progress curve over an agent trajectory
 *
 * API key resolution order:
 *   1. Environment variable `DEEPSEEK_API_KEY` (or custom `LLM_VERIFIER_API_KEY_REF`)
 *   2. `~/.dsh/.env`
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

import { resolveCriteria } from './lib/prompts.js';
import {
  DEFAULT_MODEL,
  DEEPSEEK_BASE_URL,
  TokenUsage,
  VerifierError,
} from './lib/score.js';
import { runCompare, runSelect, runTrack } from './lib/verify.js';

const SERVER_INFO = { name: 'llm-verifier', version: '0.1.0' };
const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  '2024-11-05',
  '2025-03-26',
  '2025-06-18',
]);
const DEFAULT_PROTOCOL_VERSION = '2024-11-05';

const MAX_CANDIDATES = 12;
const MAX_TRACE_CHARS = 200_000;

function dshEnvPath() {
  const dshHome = process.env.DSH_HOME && process.env.DSH_HOME.trim()
    ? process.env.DSH_HOME.trim()
    : join(homedir(), '.dsh');
  return join(dshHome, '.env');
}

/** Parse a .env file into a key-value map without mutating process.env. */
function parseDotEnv(filePath) {
  const vars = {};
  if (!existsSync(filePath)) return vars;
  let text = '';
  try {
    text = readFileSync(filePath, 'utf8');
  } catch {
    return vars;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const stripped = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eq = stripped.indexOf('=');
    if (eq <= 0) continue;
    const key = stripped.slice(0, eq).trim();
    let value = stripped.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2)
      || (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    } else {
      const commentIdx = value.indexOf(' #');
      if (commentIdx >= 0) value = value.slice(0, commentIdx).trim();
    }
    if (key) vars[key] = value;
  }
  return vars;
}

/** Resolve a setting from process.env first, then ~/.dsh/.env. */
function readEnvValue(name, dotenvVars) {
  const fromEnv = process.env[name];
  if (typeof fromEnv === 'string' && fromEnv.trim().length > 0) {
    return fromEnv.trim();
  }
  const fromFile = dotenvVars[name];
  if (typeof fromFile === 'string' && fromFile.trim().length > 0) {
    return fromFile.trim();
  }
  return undefined;
}

function readPositiveInt(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/** Build backend options from process.env + $DSH_HOME/.env (+ optional per-call overrides). */
function resolveBackendOptions(overrides = {}, signal) {
  const envFile = dshEnvPath();
  const dotenvVars = parseDotEnv(envFile);
  const backend = (
    overrides.backend
    || readEnvValue('LLM_VERIFIER_BACKEND', dotenvVars)
    || 'deepseek'
  ).trim();
  const apiKeyRef = readEnvValue('LLM_VERIFIER_API_KEY_REF', dotenvVars)
    || (backend === 'deepseek' ? 'DEEPSEEK_API_KEY' : 'OPENAI_API_KEY');
  const apiKey = readEnvValue(apiKeyRef, dotenvVars)
    || (apiKeyRef !== 'DEEPSEEK_API_KEY'
      ? readEnvValue('DEEPSEEK_API_KEY', dotenvVars)
      : undefined);

  if (!apiKey) {
    throw new VerifierError(
      `No verifier API key found: set ${apiKeyRef} in ${envFile} or export it in the environment. `
      + 'Verification requires a backend that returns token-level logprobs.',
      { code: 'missing-api-key' },
    );
  }

  const baseURL = (
    overrides.baseURL
    || readEnvValue('LLM_VERIFIER_BASE_URL', dotenvVars)
    || (backend === 'deepseek'
      ? DEEPSEEK_BASE_URL
      : readEnvValue('OPENAI_BASE_URL', dotenvVars) || DEEPSEEK_BASE_URL)
  ).trim();

  const model = (
    overrides.model
    || readEnvValue('LLM_VERIFIER_MODEL', dotenvVars)
    || DEFAULT_MODEL
  ).trim();

  const reasoningEffort = (
    overrides.reasoningEffort
    || readEnvValue('LLM_VERIFIER_REASONING_EFFORT', dotenvVars)
    || readEnvValue('DEEPSEEK_EFFORT', dotenvVars)
    || 'high'
  ).trim();

  const maxTokens = readPositiveInt(
    overrides.maxTokens
      ?? readEnvValue('LLM_VERIFIER_MAX_TOKENS', dotenvVars)
      ?? readEnvValue('DEEPSEEK_MAX_TOKENS', dotenvVars),
    backend === 'deepseek' ? 65536 : 4096,
  );

  const concurrency = readPositiveInt(
    readEnvValue('LLM_VERIFIER_CONCURRENCY', dotenvVars),
    8,
  );

  return {
    verifierOptions: {
      backend,
      baseURL,
      model,
      apiKey,
      reasoningEffort,
      maxTokens,
      signal,
    },
    concurrency,
  };
}

function clip(text, limit = MAX_TRACE_CHARS) {
  const value = typeof text === 'string' ? text : String(text ?? '');
  if (value.length <= limit) return value;
  return `${value.slice(0, limit)}\n\n[truncated ${value.length - limit} characters]`;
}

function criteriaArgument(args) {
  if (args.criteriaFile !== undefined) return args.criteriaFile;
  if (args.criteria !== undefined) return args.criteria;
  throw new Error(
    'Provide `criteria` (what the verifier should check) or `criteriaFile` '
    + '(a bundled checklist name such as "swe_bench", "terminal_bench", '
    + '"terminalbench4", "medagentbench", or a Markdown file path).',
  );
}

function pickUsage(usage) {
  return {
    calls: usage.calls,
    inputTokens: usage.inputTokens,
    uncachedInputTokens: usage.uncachedInputTokens,
    outputTokens: usage.outputTokens,
    reasoningTokens: usage.reasoningTokens,
  };
}

function renderSelect(value) {
  const ranking = value.ranking
    .map((i) => `${i}=${value.scores[i].toFixed(3)}`)
    .join(', ');
  const lines = [
    `Winner: candidate ${value.winner} (0-based), mean preference ${value.scores[value.winner].toFixed(3)}`,
    `Ranking: ${ranking}`,
    `Criteria: ${value.criteria.join(', ')}`,
    `Verifier comparisons: ${value.comparisons}`,
    `Tokens: ${value.usage.calls} calls, ${value.usage.uncachedInputTokens} uncached input, ${value.usage.outputTokens} output`,
  ];
  if (value.failures > 0) {
    lines.push(
      `Note: ${value.failures} verifier call(s) failed and were scored as ties (0.5)`,
    );
  }
  return `${lines.join('\n')}\n\n${JSON.stringify(value, null, 2)}`;
}

function renderCompare(value) {
  const lines = [
    `Reward A: ${value.rewardA.toFixed(4)}`,
    `Reward B: ${value.rewardB.toFixed(4)}`,
    `Criteria: ${value.criteria.join(', ')}`,
    `Tokens: ${value.usage.calls} calls, ${value.usage.uncachedInputTokens} uncached input, ${value.usage.outputTokens} output`,
  ];
  return `${lines.join('\n')}\n\n${JSON.stringify(value, null, 2)}`;
}

function renderTrack(value) {
  const lines = value.steps.map(
    (step, i) => `after step ${step}: ${value.scores[i].toFixed(3)}`,
  );
  lines.push(`Final progress: ${value.final.toFixed(3)}`);
  lines.push(
    `Tokens: ${value.usage.calls} calls, ${value.usage.uncachedInputTokens} uncached input, ${value.usage.outputTokens} output`,
  );
  return `${lines.join('\n')}\n\n${JSON.stringify(value, null, 2)}`;
}

const criteriaSchema = {
  type: 'array',
  description:
    'What the verifier checks, 2-4 narrow criteria rather than one broad one. Each criterion is scored independently for every comparison.',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['name', 'description'],
    properties: {
      name: {
        type: 'string',
        description: 'Short criterion name, e.g. "Final Answer Correctness".',
      },
      description: {
        type: 'string',
        description:
          'How to score it: say where to look, what scores high, what scores low, and what to ignore.',
      },
    },
  },
};

const criteriaFileSchema = {
  type: 'string',
  description:
    'Criteria file path, or a bundled name such as "swe_bench", "terminal_bench", "terminalbench4", or "medagentbench". Use this instead of `criteria` for a reusable checklist; a ground-truth note in the file is passed to the verifier.',
};

const TOOLS = [
  {
    name: 'verifier_select',
    description:
      'Rank several candidate answers or trajectories for one task and pick the best using LLM-as-a-Verifier fine-grained logprob rewards and Probabilistic Pivot Tournament (O(Nk) pairwise verifications). Costs one verifier call per criterion, repeat, and compared pair.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['problem', 'candidates'],
      properties: {
        problem: {
          type: 'string',
          description:
            'The task the candidates were trying to solve, including any constraints a correct result must satisfy.',
        },
        candidates: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_CANDIDATES,
          description:
            'One entry per candidate answer or agent trajectory (2-12). Put the full text in, not a file path.',
          items: {
            type: 'string',
            description:
              'One candidate answer or trajectory, including observed output proving it worked.',
          },
        },
        criteria: criteriaSchema,
        criteriaFile: criteriaFileSchema,
        pivots: {
          type: 'integer',
          minimum: 1,
          description:
            'How many leading candidates become pivots (default 2). Cost grows as O(N*P); higher compares top candidates more carefully.',
        },
        nEvaluations: {
          type: 'integer',
          minimum: 1,
          description:
            'Independent verifier repeats per comparison (default 2). Odd repeats swap A/B slots so positional bias cancels.',
        },
        seed: {
          type: 'integer',
          description:
            'Seed for the random comparison cycle (default 0). Same seed and inputs replay the same tournament.',
        },
        reasoningEffort: {
          type: 'string',
          enum: ['off', 'low', 'medium', 'high', 'max'],
          description:
            'Optional DeepSeek reasoning effort override (default "high").',
        },
        cwd: {
          type: 'string',
          description:
            'Optional working directory used to resolve relative `criteriaFile` paths.',
        },
      },
    },
  },
  {
    name: 'verifier_compare',
    description:
      'Score one pair of candidate answers against a task and report both fine-grained rewards in [0, 1]. Use it to decide between two options, or to score a revised answer against the original.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['problem', 'candidateA', 'candidateB'],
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
        criteria: criteriaSchema,
        criteriaFile: criteriaFileSchema,
        nEvaluations: {
          type: 'integer',
          minimum: 1,
          description:
            'Independent verifier repeats per criterion (default 1). Rewards are their mean; repeats do not swap slots here.',
        },
        reasoningEffort: {
          type: 'string',
          enum: ['off', 'low', 'medium', 'high', 'max'],
          description:
            'Optional DeepSeek reasoning effort override (default "high").',
        },
        cwd: {
          type: 'string',
          description:
            'Optional working directory used to resolve relative `criteriaFile` paths.',
        },
      },
    },
  },
  {
    name: 'verifier_track',
    description:
      'Score how close an agent trajectory was to done after each step, on a 0-1 progress scale. One verifier call covers every checkpoint, so cost does not grow with trajectory length.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['problem', 'steps'],
      properties: {
        problem: {
          type: 'string',
          description: 'The task the agent was given.',
        },
        steps: {
          type: 'array',
          minItems: 1,
          description:
            'The agent steps in order, each one action plus the output it produced.',
          items: {
            type: 'string',
            description: 'One step: what the agent did and what it observed.',
          },
        },
        checkpoints: {
          type: 'array',
          description:
            '1-based step numbers to score, e.g. [2, 5, 9]. Defaults to interior steps.',
          items: { type: 'integer', minimum: 1 },
        },
        nEvaluations: {
          type: 'integer',
          minimum: 1,
          description:
            'Independent repeats of the whole curve (default 1); the reported curve is their mean.',
        },
        reasoningEffort: {
          type: 'string',
          enum: ['off', 'low', 'medium', 'high', 'max'],
          description:
            'Optional DeepSeek reasoning effort override (default "high").',
        },
      },
    },
  },
];

async function handleToolCall(name, rawArgs, signal) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  if (name === 'verifier_select') {
    if (!Array.isArray(args.candidates) || args.candidates.length === 0) {
      throw new Error('`candidates` must list at least one candidate');
    }
    if (args.candidates.length > MAX_CANDIDATES) {
      throw new Error(
        `\`candidates\` is limited to ${MAX_CANDIDATES} entries; rank a shortlist instead of every option`,
      );
    }
    const { note, criteria } = await resolveCriteria(criteriaArgument(args), {
      cwd: args.cwd || process.cwd(),
    });
    const { verifierOptions, concurrency } = resolveBackendOptions(
      { reasoningEffort: args.reasoningEffort },
      signal,
    );
    const usage = new TokenUsage();
    const result = await runSelect({
      problem: String(args.problem ?? ''),
      candidates: args.candidates.map((c) => clip(c)),
      criteria,
      note,
      nEvaluations: Math.max(1, args.nEvaluations ?? 2),
      pivots: Math.max(1, args.pivots ?? 2),
      seed: Number.isInteger(args.seed) ? args.seed : 0,
      options: verifierOptions,
      usage,
      concurrency,
      signal,
    });
    const payload = {
      winner: result.index,
      ranking: result.ranking,
      scores: result.scores,
      comparisons: result.nComparisons,
      failures: result.failures ?? 0,
      criteria: result.criteriaIds,
      usage: pickUsage(result.usage),
    };
    return {
      content: [{ type: 'text', text: renderSelect(payload) }],
    };
  }

  if (name === 'verifier_compare') {
    const { note, criteria } = await resolveCriteria(criteriaArgument(args), {
      cwd: args.cwd || process.cwd(),
    });
    const { verifierOptions, concurrency } = resolveBackendOptions(
      { reasoningEffort: args.reasoningEffort },
      signal,
    );
    const usage = new TokenUsage();
    const result = await runCompare({
      problem: String(args.problem ?? ''),
      traceA: clip(args.candidateA),
      traceB: clip(args.candidateB),
      criteria,
      note,
      nEvaluations: Math.max(1, args.nEvaluations ?? 1),
      options: verifierOptions,
      usage,
      concurrency,
      signal,
    });
    const payload = {
      rewardA: result.rewardA,
      rewardB: result.rewardB,
      criteria: result.criteriaIds,
      usage: pickUsage(result.usage),
    };
    return {
      content: [{ type: 'text', text: renderCompare(payload) }],
    };
  }

  if (name === 'verifier_track') {
    if (!Array.isArray(args.steps) || args.steps.length === 0) {
      throw new Error('`steps` must list at least one step');
    }
    const { verifierOptions, concurrency } = resolveBackendOptions(
      { reasoningEffort: args.reasoningEffort },
      signal,
    );
    const usage = new TokenUsage();
    const result = await runTrack({
      problem: String(args.problem ?? ''),
      steps: args.steps.map((s) => clip(s)),
      checkpoints: Array.isArray(args.checkpoints) ? args.checkpoints : undefined,
      nEvaluations: Math.max(1, args.nEvaluations ?? 1),
      options: verifierOptions,
      usage,
      concurrency,
      signal,
    });
    const payload = {
      steps: result.steps,
      scores: result.scores,
      final: result.final,
      usage: pickUsage(result.usage),
    };
    return {
      content: [{ type: 'text', text: renderTrack(payload) }],
    };
  }

  throw Object.assign(new Error(`Unknown tool: ${name}`), { rpcCode: -32602 });
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function sendResult(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

const inFlight = new Map();

async function dispatch(msg) {
  const { id, method, params } = msg ?? {};

  // Notifications have no id and must not receive a response.
  if (id === undefined || id === null) {
    if (method === 'notifications/cancelled' && params?.requestId !== undefined) {
      const controller = inFlight.get(params.requestId);
      if (controller) controller.abort();
    }
    return;
  }

  if (method === 'initialize') {
    const requested = params?.protocolVersion;
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested)
      ? requested
      : DEFAULT_PROTOCOL_VERSION;
    sendResult(id, {
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    });
    return;
  }

  if (method === 'ping') {
    sendResult(id, {});
    return;
  }

  if (method === 'tools/list') {
    sendResult(id, { tools: TOOLS });
    return;
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    const toolArgs = params?.arguments;
    const controller = new AbortController();
    inFlight.set(id, controller);
    try {
      const result = await handleToolCall(toolName, toolArgs, controller.signal);
      sendResult(id, result);
    } catch (error) {
      if (error?.rpcCode) {
        sendError(id, error.rpcCode, String(error.message ?? error));
      } else {
        const message = error instanceof VerifierError
          ? `${error.code}: ${error.message}`
          : String(error?.message ?? error);
        sendResult(id, {
          isError: true,
          content: [{ type: 'text', text: message }],
        });
      }
    } finally {
      inFlight.delete(id);
    }
    return;
  }

  sendError(id, -32601, `Method not found: ${method}`);
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error) {
    sendError(null, -32700, `Parse error: ${error.message}`);
    return;
  }
  dispatch(parsed).catch((error) => {
    process.stderr.write(`[llm-verifier] unexpected error: ${error?.stack ?? error}\n`);
  });
});

rl.on('close', () => {
  for (const controller of inFlight.values()) controller.abort();
  inFlight.clear();
});
