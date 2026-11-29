// Backend configuration for the verifier MCP server and the doctor command.
//
// Settings come from the process environment first, then `$DSH_HOME/.env`.
// The key follows key-sources.mjs. Nothing here logs the key.

import {
  DEFAULT_MODEL,
  DEEPSEEK_BASE_URL,
  VerifierError,
} from './lib/score.js';
import {
  dshEnvPath,
  parseDotEnv,
  resolveDeepSeekKey,
} from './key-sources.mjs';

/** Resolve a setting from the environment first, then the .env file. */
function readEnvValue(env, name, dotenvVars) {
  const fromEnv = env[name];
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

/**
 * Build backend options from the environment, `$DSH_HOME/.env`, and optional
 * per-call overrides.
 *
 * `allowMissingKey` lets a diagnostic path report the endpoint/model even when
 * no key exists; the MCP server keeps the default (throw).
 *
 * @returns {{
 *   verifierOptions: object,
 *   concurrency: number,
 *   keySource: string | null,
 *   keyRef: string,
 *   envFile: string,
 * }}
 */
export function resolveBackendOptions(overrides = {}, signal, env = process.env, {
  allowMissingKey = false,
} = {}) {
  const envFile = dshEnvPath(env);
  const dotenvVars = parseDotEnv(envFile);
  const backend = (
    overrides.backend
    || readEnvValue(env, 'LLM_VERIFIER_BACKEND', dotenvVars)
    || 'deepseek'
  ).trim();
  const keyRef = readEnvValue(env, 'LLM_VERIFIER_API_KEY_REF', dotenvVars)
    || (backend === 'deepseek' ? 'DEEPSEEK_API_KEY' : 'OPENAI_API_KEY');

  const resolved = backend === 'deepseek'
    ? resolveDeepSeekKey({ apiKeyRef: keyRef, env, dotenvVars })
    : (() => {
      const value = readEnvValue(env, keyRef, dotenvVars)
        || (keyRef !== 'DEEPSEEK_API_KEY'
          ? readEnvValue(env, 'DEEPSEEK_API_KEY', dotenvVars)
          : undefined);
      return value === undefined ? null : { value, source: `env:${keyRef}` };
    })();

  if (resolved === null && !allowMissingKey) {
    throw new VerifierError(
      `No verifier API key found: set ${keyRef} in the environment, in `
      + `${envFile}, or in ~/.config/claude-driven-ai-providers/deepseek-api-key. `
      + 'Under clds, ANTHROPIC_AUTH_TOKEN is reused only when '
      + 'ANTHROPIC_BASE_URL points at api.deepseek.com. Verification requires '
      + 'a backend that returns token-level logprobs.',
      { code: 'missing-api-key' },
    );
  }

  const baseURL = (
    overrides.baseURL
    || readEnvValue(env, 'LLM_VERIFIER_BASE_URL', dotenvVars)
    || (backend === 'deepseek'
      ? DEEPSEEK_BASE_URL
      : readEnvValue(env, 'OPENAI_BASE_URL', dotenvVars) || DEEPSEEK_BASE_URL)
  ).trim();

  const model = (
    overrides.model
    || readEnvValue(env, 'LLM_VERIFIER_MODEL', dotenvVars)
    || DEFAULT_MODEL
  ).trim();

  const reasoningEffort = (
    overrides.reasoningEffort
    || readEnvValue(env, 'LLM_VERIFIER_REASONING_EFFORT', dotenvVars)
    || readEnvValue(env, 'DEEPSEEK_EFFORT', dotenvVars)
    || 'high'
  ).trim();

  const maxTokens = readPositiveInt(
    overrides.maxTokens
      ?? readEnvValue(env, 'LLM_VERIFIER_MAX_TOKENS', dotenvVars)
      ?? readEnvValue(env, 'DEEPSEEK_MAX_TOKENS', dotenvVars),
    backend === 'deepseek' ? 65536 : 4096,
  );

  const concurrency = readPositiveInt(
    readEnvValue(env, 'LLM_VERIFIER_CONCURRENCY', dotenvVars),
    8,
  );

  return {
    verifierOptions: {
      backend,
      baseURL,
      model,
      apiKey: resolved?.value,
      reasoningEffort,
      maxTokens,
      signal,
    },
    concurrency,
    keySource: resolved?.source ?? null,
    keyRef,
    envFile,
  };
}
