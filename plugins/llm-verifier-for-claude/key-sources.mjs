// Where the Claude Code verifier finds its DeepSeek key.
//
// clds starts Claude Code with:
//   ANTHROPIC_BASE_URL=https://api.deepseek.com/anthropic
//   ANTHROPIC_AUTH_TOKEN=$DEEPSEEK_API_KEY
//   CLAUDE_CONFIG_DIR=~/.claude-deepseek
// and does not necessarily export DEEPSEEK_API_KEY itself. clkc/clki use the
// same Anthropic token but for Kimi/Moonshot, so the token is only accepted
// when the endpoint host is DeepSeek: a Kimi key must never reach DeepSeek and
// a DeepSeek key must never reach Kimi.
//
// The value is never logged. Callers report `source`, not `value`.

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** clai stores the provider key here; the clds plugin reads the same file. */
const CLAI_CONFIG_DIR = 'claude-driven-ai-providers';
const CLAI_DEEPSEEK_KEY = 'deepseek-api-key';

/** ${VAR}-style text that Claude Code failed to expand, e.g. an unset userConfig. */
const UNEXPANDED = /^\$\{[^}]+\}$/;

export function dshHome(env = process.env) {
  const home = env.DSH_HOME;
  return typeof home === 'string' && home.trim() ? home.trim() : join(homedir(), '.dsh');
}

export function dshEnvPath(env = process.env) {
  return join(dshHome(env), '.env');
}

export function claiDeepseekKeyFile(env = process.env) {
  const base = env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim()
    ? env.XDG_CONFIG_HOME.trim()
    : join(homedir(), '.config');
  return join(base, CLAI_CONFIG_DIR, CLAI_DEEPSEEK_KEY);
}

/** Parse a .env file into a map without touching process.env. */
export function parseDotEnv(filePath) {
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

/** A real secret: non-empty and not an unexpanded ${...} template. */
export function isUsableSecret(value) {
  return typeof value === 'string' && value.trim() !== '' && !UNEXPANDED.test(value.trim());
}

/** True only for the DeepSeek API host; api.kimi.com / api.anthropic.com fail. */
export function isDeepSeekEndpoint(baseURL) {
  if (typeof baseURL !== 'string' || baseURL.trim() === '') return false;
  try {
    const host = new URL(baseURL.trim()).hostname.toLowerCase();
    return host === 'api.deepseek.com' || host.endsWith('.deepseek.com');
  } catch {
    return false;
  }
}

function readKeyFile(file) {
  try {
    const value = readFileSync(file, 'utf8').trim();
    return value === '' ? undefined : value;
  } catch {
    return undefined;
  }
}

/**
 * Ordered candidates for the verifier key. DeepSeek only; the OpenAI-compatible
 * path keeps its own `OPENAI_API_KEY` lookup in mcp_server.mjs.
 *
 * 1. the plugin's `deepseek_api_key` config (`LLM_VERIFIER_USER_KEY`)
 * 2. the configured reference, from the environment
 * 3. `DEEPSEEK_API_KEY`, when the reference points somewhere else
 * 4. clai's deepseek-api-key file (what clds actually stores)
 * 5. `ANTHROPIC_AUTH_TOKEN`, only when ANTHROPIC_BASE_URL is DeepSeek
 * 6. `$DSH_HOME/.env` (or ~/.dsh/.env), for people who already use DSH
 *
 * @returns {{value: string, source: string} | null}
 */
export function resolveDeepSeekKey({
  apiKeyRef = 'DEEPSEEK_API_KEY',
  env = process.env,
  dotenvVars = {},
} = {}) {
  const candidates = [
    [env.LLM_VERIFIER_USER_KEY, 'plugin-config:deepseek_api_key'],
    [env[apiKeyRef], `env:${apiKeyRef}`],
  ];
  if (apiKeyRef !== 'DEEPSEEK_API_KEY') {
    candidates.push([env.DEEPSEEK_API_KEY, 'env:DEEPSEEK_API_KEY']);
  }
  candidates.push([
    readKeyFile(claiDeepseekKeyFile(env)),
    `file:${CLAI_CONFIG_DIR}/${CLAI_DEEPSEEK_KEY}`,
  ]);
  if (apiKeyRef === 'DEEPSEEK_API_KEY' && isDeepSeekEndpoint(env.ANTHROPIC_BASE_URL)) {
    candidates.push([
      env.ANTHROPIC_AUTH_TOKEN,
      'env:ANTHROPIC_AUTH_TOKEN (DeepSeek endpoint)',
    ]);
  }
  candidates.push([dotenvVars[apiKeyRef], `dsh-env:${apiKeyRef}`]);
  if (apiKeyRef !== 'DEEPSEEK_API_KEY') {
    candidates.push([dotenvVars.DEEPSEEK_API_KEY, 'dsh-env:DEEPSEEK_API_KEY']);
  }

  for (const [value, source] of candidates) {
    if (isUsableSecret(value)) return { value: value.trim(), source };
  }
  return null;
}
