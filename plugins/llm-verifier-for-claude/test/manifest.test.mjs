import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const readJson = (relative) =>
  JSON.parse(readFileSync(join(PLUGIN_ROOT, relative), 'utf8'));

describe('llm-verifier-for-claude manifest & structure', () => {
  test('plugin.json declares a Claude Code plugin, not a DSH bundle', () => {
    const manifest = readJson('.claude-plugin/plugin.json');
    assert.equal(manifest.name, 'llm-verifier-for-claude');
    assert.equal(manifest.version, '0.1.0');
    assert.equal(manifest.license, 'MIT');
    assert.ok(Array.isArray(manifest.network.hosts));
    assert.ok(manifest.network.hosts.includes('api.deepseek.com'));
    assert.equal(manifest.userConfig.deepseek_api_key.sensitive, true);

    const pkg = readJson('package.json');
    assert.equal(pkg.type, 'module');
    assert.equal(pkg.dsh, undefined, 'Claude Code plugins must not carry a dsh manifest');
    assert.equal(pkg.name, manifest.name);
  });

  test('.mcp.json starts the bundled server with CLAUDE_PLUGIN_ROOT', () => {
    const config = readJson('.mcp.json');
    const server = config.mcpServers['llm-verifier'];
    assert.equal(server.type, 'stdio');
    assert.equal(server.command, 'node');
    assert.deepEqual(server.args, ['${CLAUDE_PLUGIN_ROOT}/mcp_server.mjs']);
    assert.equal(server.env.LLM_VERIFIER_USER_KEY, '${user_config.deepseek_api_key}');
    assert.equal(server.env.DEEPSEEK_API_KEY, undefined,
      'the optional config must not clobber an exported DEEPSEEK_API_KEY');
    assert.ok(existsSync(join(PLUGIN_ROOT, 'mcp_server.mjs')));
  });

  test('the skill carries frontmatter and the full MCP tool names', () => {
    const skill = readFileSync(
      join(PLUGIN_ROOT, 'skills/llm-verifier/SKILL.md'),
      'utf8',
    );
    assert.match(skill, /^---\nname: llm-verifier\ndescription: /);
    for (const tool of ['verifier_select', 'verifier_compare', 'verifier_track']) {
      assert.match(skill, new RegExp(`mcp__plugin_llm-verifier-for-claude_llm-verifier__${tool}`));
    }
  });

  test('the doctor command runs the bundled script via CLAUDE_PLUGIN_ROOT', () => {
    const command = readFileSync(join(PLUGIN_ROOT, 'commands/doctor.md'), 'utf8');
    assert.match(command, /^---\ndescription: /);
    assert.match(command, /allowed-tools: Bash/);
    assert.match(command, /\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/doctor\.mjs/);
    assert.ok(existsSync(join(PLUGIN_ROOT, 'scripts/doctor.mjs')));
  });

  test('bundled criteria and lib are present', () => {
    for (const name of ['swe_bench', 'terminal_bench', 'terminalbench4', 'medagentbench']) {
      assert.ok(existsSync(join(PLUGIN_ROOT, `criteria/${name}.md`)), name);
    }
    for (const name of ['prompts', 'ppt', 'score', 'scale', 'verify']) {
      assert.ok(existsSync(join(PLUGIN_ROOT, `lib/${name}.js`)), name);
    }
  });
});
