// Verifier backend calls and score decoding, ported from
// llm_verifier/fine_grained_reward.py and llm_verifier/progress.py.
//
// The whole method rests on one thing: the backend must return token-level
// logprobs for the answer position, where the model emits a single letter on
// the A-T scale. The reward is the expectation of the score value under that
// top-k distribution, not the argmax letter.

import { GRANULARITY, LETTER_TO_VALUE, VALID_TOKENS, VALUE_RANGE }
  from './scale.js';

export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com/v1';
export const DEFAULT_MODEL = 'deepseek-flash';
export const DEFAULT_TOP_LOGPROBS = 20;

export class VerifierError extends Error {
  constructor(message, { code = 'verifier-error', status, detail } = {}) {
    super(message);
    this.name = 'VerifierError';
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

/**
 * Process-wide token accounting for one run. Counts come from the backend's
 * own usage block so cost is measured rather than assumed.
 */
export class TokenUsage {
  constructor() {
    this.calls = 0;
    this.inputTokens = 0;
    this.cachedInputTokens = 0;
    this.uncachedInputTokens = 0;
    this.outputTokens = 0;
    this.reasoningTokens = 0;
    this.failedCalls = 0;
  }

  record(usage) {
    this.calls += 1;
    if (!usage) return;
    const input = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0;
    const output = Number(usage.completion_tokens ?? usage.output_tokens ?? 0)
      || 0;
    const cached = Number(
      usage.prompt_cache_hit_tokens
      ?? usage.prompt_tokens_details?.cached_tokens
      ?? 0,
    ) || 0;
    const reasoning = Number(
      usage.completion_tokens_details?.reasoning_tokens
      ?? usage.output_tokens_details?.reasoning_tokens
      ?? 0,
    ) || 0;
    this.inputTokens += input;
    this.cachedInputTokens += cached;
    this.uncachedInputTokens += Math.max(0, input - cached);
    this.outputTokens += output;
    this.reasoningTokens += reasoning;
  }

  snapshot() {
    const billable = this.inputTokens || 1;
    return {
      calls: this.calls,
      failedCalls: this.failedCalls,
      inputTokens: this.inputTokens,
      cachedInputTokens: this.cachedInputTokens,
      uncachedInputTokens: this.uncachedInputTokens,
      outputTokens: this.outputTokens,
      reasoningTokens: this.reasoningTokens,
      cacheHitRate: this.inputTokens
        ? Math.round((this.cachedInputTokens / billable) * 1000) / 1000
        : 0,
    };
  }
}

/**
 * Build the chat-completions request body for one backend.
 * DeepSeek adds its thinking controls; every other OpenAI-compatible server
 * gets a plain logprobs request.
 */
export function buildRequestBody(options, prompt) {
  const {
    backend = 'deepseek',
    model = DEFAULT_MODEL,
    maxTokens,
    temperature = 1,
    topLogprobs = DEFAULT_TOP_LOGPROBS,
    reasoningEffort = 'high',
  } = options;

  const body = {
    model,
    messages: [{ role: 'user', content: prompt }],
    max_tokens: maxTokens
      ?? (backend === 'deepseek' ? 65536 : 4096),
    temperature,
    logprobs: true,
    top_logprobs: Math.min(20, Math.max(1, topLogprobs)),
  };
  if (backend === 'deepseek') {
    body.thinking = reasoningEffort === 'off' || reasoningEffort === 'none'
      ? { type: 'disabled' }
      : { type: 'enabled' };
    if (body.thinking.type === 'enabled') body.reasoning_effort = reasoningEffort;
  }
  return body;
}

/** Flatten one OpenAI-compatible response into (text, tokens, alts). */
export function readResponse(json) {
  const choice = json?.choices?.[0];
  if (!choice) {
    throw new VerifierError('verifier backend returned no choices', {
      code: 'bad-response',
    });
  }
  const text = choice.message?.content ?? '';
  let tokens = null;
  let alts = null;

  const content = choice.logprobs?.content;
  if (Array.isArray(content) && content.length) {
    tokens = [];
    alts = [];
    for (const position of content) {
      tokens.push(position.token);
      let list = (position.top_logprobs ?? [])
        .map((alt) => [alt.token, alt.logprob]);
      if (!list.length) list = [[position.token, position.logprob]];
      alts.push(list);
    }
  }
  return { text, tokens, alts, finishReason: choice.finish_reason };
}

const RETRYABLE_STATUS = new Set([408, 409, 429, 500, 502, 503, 504]);

const sleep = (ms, signal) => new Promise((done, fail) => {
  if (signal?.aborted) {
    fail(new VerifierError('verifier call aborted', { code: 'aborted' }));
    return;
  }
  const timer = setTimeout(done, ms);
  signal?.addEventListener('abort', () => {
    clearTimeout(timer);
    fail(new VerifierError('verifier call aborted', { code: 'aborted' }));
  }, { once: true });
});

/**
 * One verifier call. Returns { text, tokens, alts } with the score-token
 * distribution attached.
 *
 * A call that returns no answer logprobs throws instead of silently scoring
 * a 0.5/0.5 tie: a truncated reasoning trace would otherwise look like a
 * coin flip on every comparison.
 */
export async function callVerifier(options, prompt, { usage } = {}) {
  const {
    baseURL = DEEPSEEK_BASE_URL,
    apiKey,
    signal,
    retries = 3,
    requestTimeoutMs = 900000,
    fetchImpl = globalThis.fetch,
  } = options;
  if (!apiKey) {
    throw new VerifierError(
      'no verifier API key configured: set one in the plugin configuration '
      + 'or export DEEPSEEK_API_KEY', { code: 'missing-api-key' });
  }
  const url = `${baseURL.replace(/\/+$/, '')}/chat/completions`;
  const body = JSON.stringify(buildRequestBody(options, prompt));

  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (attempt > 0) {
      await sleep(Math.min(30000, 800 * 2 ** (attempt - 1)), signal);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body,
        signal: controller.signal,
      });
      if (!response.ok) {
        const detail = (await response.text().catch(() => '')).slice(0, 600);
        const error = new VerifierError(
          `verifier backend returned HTTP ${response.status}`
          + `${detail ? `: ${detail}` : ''}`,
          { code: `http-${response.status}`, status: response.status,
            detail },
        );
        if (RETRYABLE_STATUS.has(response.status) && attempt < retries) {
          lastError = error;
          continue;
        }
        usage && (usage.failedCalls += 1);
        throw error;
      }
      const json = await response.json();
      usage?.record(json.usage);
      const parsed = readResponse(json);
      if (!parsed.alts) {
        const reason = parsed.finishReason;
        usage && (usage.failedCalls += 1);
        if (reason === 'length') {
          throw new VerifierError(
            'verifier returned no answer logprobs (finish_reason="length", '
            + 'reasoning consumed the whole output budget); raise maxTokens '
            + 'or lower reasoningEffort', { code: 'no-logprobs' });
        }
        throw new VerifierError(
          'verifier returned no answer logprobs '
          + `(finish_reason=${JSON.stringify(reason)})`,
          { code: 'no-logprobs' });
      }
      return parsed;
    } catch (error) {
      if (error?.name === 'AbortError') {
        if (signal?.aborted) {
          throw new VerifierError('verifier call aborted', { code: 'aborted' });
        }
        lastError = new VerifierError('verifier call timed out',
          { code: 'timeout' });
        if (attempt >= retries) throw lastError;
        continue;
      }
      if (error instanceof VerifierError && error.code === 'aborted') throw error;
      lastError = error;
      if (attempt >= retries) {
        usage && (usage.failedCalls += 1);
        throw error;
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
  throw lastError;
}

/**
 * Locate the token position that carries the score letter for `tag`.
 *
 * Some tokenizers fuse the closing '>' with the score letter ('>A'), so the
 * exact tag is tried first and then the tag without its trailing '>'. The
 * LAST match wins: the verdict is the score block at the end of the reply,
 * not the model quoting the format mid-analysis.
 */
export function findTagLogprobs(tokens, alts, tag) {
  if (!tokens || !alts) return null;
  for (const suffix of [tag, tag.slice(0, -1)]) {
    let found = null;
    let textSoFar = '';
    for (let i = 0; i < tokens.length; i += 1) {
      textSoFar += tokens[i];
      // An empty or whitespace-only token leaves the stripped text
      // unchanged, so the tag would match a second time and shadow the
      // distribution captured at the previous position.
      if (!tokens[i].trim()) continue;
      if (textSoFar.replace(/\s+$/, '').endsWith(suffix)) {
        if (i + 1 < alts.length) found = alts[i + 1];
      }
    }
    if (found !== null) return found;
  }
  return null;
}

const normalise = (value) => (VALUE_RANGE.max - VALUE_RANGE.min) === 0
  ? 0.5
  : (value - VALUE_RANGE.min) / (VALUE_RANGE.max - VALUE_RANGE.min);

/** Parsed text fallback: the last tagged letter, case-insensitive. */
function scoreFromText(text, tag) {
  const name = tag.replace(/^</, '').replace(/>$/, '');
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`<${escaped}>\\s*(.+?)\\s*</${escaped}>`, 'gi');
  const matches = [...String(text ?? '').matchAll(re)];
  if (!matches.length) return null;
  const token = matches[matches.length - 1][1].trim();
  if (VALID_TOKENS.has(token)) return normalise(VALID_TOKENS.get(token));
  const lower = token.toLowerCase();
  for (const [key, value] of VALID_TOKENS) {
    if (key.toLowerCase() === lower) return normalise(value);
  }
  return null;
}

/**
 * Expected score at `tag`, normalized to [0, 1]; 0.5 when nothing readable
 * is present.
 */
export function extractScore({ text, tokens, alts }, tag) {
  const distribution = findTagLogprobs(tokens, alts, tag);
  const probs = new Map();
  if (distribution) {
    for (const [rawToken, logprob] of distribution) {
      let token = String(rawToken ?? '').trim();
      if (token.startsWith('>')) token = token.slice(1).trim();
      if (!VALID_TOKENS.has(token)) continue;
      const value = VALID_TOKENS.get(token);
      const p = Math.exp(logprob);
      if (!probs.has(value) || p > probs.get(value)) probs.set(value, p);
    }
  }
  if (probs.size) {
    let total = 0;
    let expected = 0;
    for (const [value, p] of probs) {
      total += p;
      expected += value * p;
    }
    return normalise(expected / total);
  }
  const fromText = scoreFromText(text, tag);
  return fromText === null ? 0.5 : fromText;
}

/**
 * Expectation over the letter values present in one position's top-k
 * alternatives, mirroring progress.py's `_expected_value_from_alts`.
 */
export function expectedValueFromAlts(list) {
  const valueToLogprob = new Map();
  for (const [rawToken, logprob] of list ?? []) {
    // Strip a merged '>' so ">B" still counts as the letter B.
    let token = String(rawToken ?? '').replace(/^\s+/, '');
    token = token.replace(/^>+/, '').replace(/^\s+/, '');
    if (!token) continue;
    const c = token[0];
    if (!LETTER_TO_VALUE.has(c)) continue;
    const value = LETTER_TO_VALUE.get(c);
    if (!valueToLogprob.has(value) || logprob > valueToLogprob.get(value)) {
      valueToLogprob.set(value, logprob);
    }
  }
  if (!valueToLogprob.size) return null;
  const max = Math.max(...valueToLogprob.values());
  let total = 0;
  let sum = 0;
  for (const [value, logprob] of valueToLogprob) {
    const p = Math.exp(logprob - max);
    total += p;
    sum += value * p;
  }
  return sum / total;
}

/**
 * Decode the n checkpoint scores from one verifier response: the logprob
 * expectation at the answer position after each `<c{i}>` tag, with a
 * text-parsing fallback.
 */
export function extractProgressScores({ text, tokens, alts }, n) {
  const scores = new Array(n).fill(null);

  if (tokens && alts) {
    let joined = '';
    const positionsAfter = [];
    tokens.forEach((token, j) => {
      joined += token;
      positionsAfter.push([joined.length, j + 1]);
    });
    for (let i = 1; i <= n; i += 1) {
      const tag = `<c${i}>`;
      const idx = joined.indexOf(tag);
      if (idx < 0) continue;
      const targetChar = idx + tag.length;
      for (const [endChar, nextPos] of positionsAfter) {
        if (endChar > targetChar) {
          const answerPos = nextPos - 1;
          if (answerPos >= 0 && answerPos < alts.length) {
            const value = expectedValueFromAlts(alts[answerPos]);
            if (value !== null) scores[i - 1] = value;
          }
          break;
        }
      }
    }
  }

  const body = String(text ?? '');
  for (let i = 1; i <= n; i += 1) {
    if (scores[i - 1] !== null) continue;
    const m = new RegExp(`<c${i}>\\s*([A-Ta-t])\\s*</c${i}>`).exec(body);
    if (m) scores[i - 1] = LETTER_TO_VALUE.get(m[1]);
  }

  if (scores.includes(null)) {
    const bare = body.split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length === 1 && LETTER_TO_VALUE.has(line));
    if (bare.length === n) {
      for (let i = 0; i < n; i += 1) {
        if (scores[i] === null) scores[i] = LETTER_TO_VALUE.get(bare[i]);
      }
    }
  }
  return scores;
}

/** Number of score tokens per answer position (stays in step with scale.js). */
export const SCORE_TOKEN_COUNT = GRANULARITY;
