#!/usr/bin/env node
/**
 * Report the verifier route this Claude Code session would use.
 *
 * Prints the backend, endpoint, model, key *source* (never the key), which
 * credential files exist, and — with --live — whether the backend really
 * returns token logprobs. Exit code 1 means no usable key.
 */

import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { resolveBackendOptions } from '../backend-options.mjs';
import {
  claiDeepseekKeyFile,
  dshEnvPath,
  isDeepSeekEndpoint,
} from '../key-sources.mjs';
import { callVerifier } from '../lib/score.js';

const LIVE = process.argv.includes('--live');
const env = process.env;

function criteriaNames() {
  const dir = fileURLToPath(new URL('../criteria/', import.meta.url));
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith('.md') && name !== 'TEMPLATE.md')
      .map((name) => name.slice(0, -3))
      .sort();
  } catch {
    return [];
  }
}

function sessionLabel() {
  const base = env.ANTHROPIC_BASE_URL;
  if (isDeepSeekEndpoint(base)) return `clds/DeepSeek (${base})`;
  if (typeof base === 'string' && base.trim() !== '') {
    return `non-DeepSeek endpoint (${base})`;
  }
  if (env.CLAUDE_CONFIG_DIR) return `CLAUDE_CONFIG_DIR=${env.CLAUDE_CONFIG_DIR}`;
  return 'plain Claude Code';
}

function tokenNote() {
  if (!env.ANTHROPIC_AUTH_TOKEN) return 'absent';
  return isDeepSeekEndpoint(env.ANTHROPIC_BASE_URL)
    ? 'present and accepted (DeepSeek endpoint)'
    : 'present but refused (endpoint is not DeepSeek)';
}

function fileNote(file) {
  return `${existsSync(file) ? 'present' : 'absent'} (${file})`;
}

async function liveProbe(options) {
  try {
    const response = await callVerifier(
      { ...options, maxTokens: 2048, reasoningEffort: 'low' },
      'Reply with exactly this and nothing else: <test>A</test>',
    );
    const positions = Array.isArray(response.tokens) ? response.tokens.length : 0;
    return { ok: true, detail: `logprobs present (${positions} tokens)` };
  } catch (error) {
    const detail = error?.code ? `${error.code}: ${error.message}` : String(error);
    return { ok: false, detail };
  }
}

async function main() {
  let resolved;
  try {
    resolved = resolveBackendOptions({}, undefined, env, { allowMissingKey: true });
  } catch (error) {
    console.log('LLM verifier — doctor');
    console.log(`status: failed`);
    console.log(`error: ${error?.message ?? error}`);
    process.exitCode = 1;
    return;
  }

  const { verifierOptions, keySource, keyRef, envFile } = resolved;
  const hasKey = typeof verifierOptions.apiKey === 'string'
    && verifierOptions.apiKey !== '';

  console.log('LLM verifier — doctor');
  console.log(`status: ${hasKey ? 'ready' : 'no-key'}`);
  console.log(`backend: ${verifierOptions.backend}`);
  console.log(`endpoint: ${verifierOptions.baseURL}`);
  console.log(`model: ${verifierOptions.model}`);
  console.log(`reasoning effort: ${verifierOptions.reasoningEffort}`);
  console.log(`output budget: ${verifierOptions.maxTokens} tokens`);
  console.log(`key reference: ${keyRef}`);
  console.log(`key source: ${keySource ?? 'none found — tools will fail with missing-api-key'}`);
  console.log(`session: ${sessionLabel()}`);
  console.log(`ANTHROPIC_AUTH_TOKEN: ${tokenNote()}`);
  console.log(`clai key file: ${fileNote(claiDeepseekKeyFile(env))}`);
  console.log(`DSH env file: ${fileNote(dshEnvPath(env))}`);
  console.log(`criteria: ${criteriaNames().join(', ') || 'none'}`);

  if (!hasKey) {
    console.log('hint: export DEEPSEEK_API_KEY, run /plugin configure llm-verifier-for-claude,');
    console.log('      or start Claude Code with clds so ANTHROPIC_BASE_URL is DeepSeek.');
    process.exitCode = 1;
    return;
  }

  if (!LIVE) {
    console.log('live probe: skipped (pass --live for one small verifier call)');
    return;
  }

  const probe = await liveProbe(verifierOptions);
  console.log(`live probe: ${probe.ok ? 'ok' : 'failed'} — ${probe.detail}`);
  if (!probe.ok) process.exitCode = 1;
}

await main();
