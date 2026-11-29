import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';

import {
  claiDeepseekKeyFile,
  isDeepSeekEndpoint,
  isUsableSecret,
  parseDotEnv,
  resolveDeepSeekKey,
} from '../key-sources.mjs';

let root;
let deepseekFile;

before(() => {
  root = mkdtempSync(join(tmpdir(), 'llm-verifier-for-claude-keys-'));
  const dir = join(root, 'claude-driven-ai-providers');
  mkdirSync(dir, { recursive: true });
  deepseekFile = join(dir, 'deepseek-api-key');
  writeFileSync(deepseekFile, 'from-clai-file\n', 'utf8');
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

const envWith = (extra = {}) => ({
  HOME: root,
  XDG_CONFIG_HOME: root,
  ...extra,
});

describe('endpoint gate', () => {
  test('only DeepSeek hosts pass', () => {
    assert.equal(isDeepSeekEndpoint('https://api.deepseek.com/anthropic'), true);
    assert.equal(isDeepSeekEndpoint('https://api.deepseek.com/v1'), true);
    assert.equal(isDeepSeekEndpoint('https://api.kimi.com/coding'), false);
    assert.equal(isDeepSeekEndpoint('https://api.anthropic.com'), false);
    assert.equal(isDeepSeekEndpoint('http://127.0.0.1:8000/v1'), false);
    assert.equal(isDeepSeekEndpoint(''), false);
    assert.equal(isDeepSeekEndpoint(undefined), false);
  });

  test('unexpanded ${...} templates are not secrets', () => {
    assert.equal(isUsableSecret('${user_config.deepseek_api_key}'), false);
    assert.equal(isUsableSecret('${DEEPSEEK_API_KEY}'), false);
    assert.equal(isUsableSecret('  '), false);
    assert.equal(isUsableSecret('sk-real'), true);
  });
});

describe('resolveDeepSeekKey order', () => {
  test('the plugin config outranks the environment', () => {
    const hit = resolveDeepSeekKey({
      env: envWith({
        LLM_VERIFIER_USER_KEY: 'from-plugin-config',
        DEEPSEEK_API_KEY: 'from-env',
      }),
    });
    assert.deepEqual(hit, {
      value: 'from-plugin-config',
      source: 'plugin-config:deepseek_api_key',
    });
  });

  test('environment beats the clai file', () => {
    const hit = resolveDeepSeekKey({
      env: envWith({ DEEPSEEK_API_KEY: 'from-env' }),
    });
    assert.deepEqual(hit, { value: 'from-env', source: 'env:DEEPSEEK_API_KEY' });
  });

  test('falls back to the clai deepseek-api-key file', () => {
    const hit = resolveDeepSeekKey({ env: envWith() });
    assert.deepEqual(hit, {
      value: 'from-clai-file',
      source: 'file:claude-driven-ai-providers/deepseek-api-key',
    });
    assert.equal(claiDeepseekKeyFile(envWith()), deepseekFile);
  });

  test('a custom reference is honoured first', () => {
    const hit = resolveDeepSeekKey({
      apiKeyRef: 'ACME_VERIFIER_KEY',
      env: envWith({ ACME_VERIFIER_KEY: 'custom-key', DEEPSEEK_API_KEY: 'from-env' }),
    });
    assert.equal(hit.value, 'custom-key');
    assert.equal(hit.source, 'env:ACME_VERIFIER_KEY');
  });

  test('clds token is accepted on a DeepSeek endpoint', () => {
    // Remove the file source so the token is what gets tested.
    const empty = mkdtempSync(join(tmpdir(), 'llm-verifier-for-claude-empty-'));
    try {
      const hit = resolveDeepSeekKey({
        env: {
          HOME: empty,
          XDG_CONFIG_HOME: empty,
          ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
          ANTHROPIC_AUTH_TOKEN: 'deepseek-token',
        },
      });
      assert.equal(hit.value, 'deepseek-token');
      assert.match(hit.source, /ANTHROPIC_AUTH_TOKEN/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  test('clds token is refused on a Kimi endpoint', () => {
    const empty = mkdtempSync(join(tmpdir(), 'llm-verifier-for-claude-empty-'));
    try {
      const hit = resolveDeepSeekKey({
        env: {
          HOME: empty,
          XDG_CONFIG_HOME: empty,
          ANTHROPIC_BASE_URL: 'https://api.kimi.com/coding',
          ANTHROPIC_AUTH_TOKEN: 'kimi-token',
          ANTHROPIC_API_KEY: 'kimi-key',
        },
      });
      assert.equal(hit, null);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  test('an unexpanded userConfig template is ignored', () => {
    const empty = mkdtempSync(join(tmpdir(), 'llm-verifier-for-claude-empty-'));
    try {
      const hit = resolveDeepSeekKey({
        env: {
          HOME: empty,
          XDG_CONFIG_HOME: empty,
          DEEPSEEK_API_KEY: '${user_config.deepseek_api_key}',
        },
      });
      assert.equal(hit, null);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  test('$DSH_HOME/.env is the last fallback', () => {
    const empty = mkdtempSync(join(tmpdir(), 'llm-verifier-for-claude-empty-'));
    try {
      writeFileSync(join(empty, '.env'), 'DEEPSEEK_API_KEY=from-dsh-env\n', 'utf8');
      const hit = resolveDeepSeekKey({
        env: { HOME: empty, XDG_CONFIG_HOME: empty, DSH_HOME: empty },
        dotenvVars: parseDotEnv(join(empty, '.env')),
      });
      assert.equal(hit.value, 'from-dsh-env');
      assert.equal(hit.source, 'dsh-env:DEEPSEEK_API_KEY');
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
