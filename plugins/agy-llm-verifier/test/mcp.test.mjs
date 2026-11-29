import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_PATH = join(PLUGIN_ROOT, 'mcp_server.mjs');

function makeLogprobTokens(pairs) {
  return pairs.map(([token, alts]) => ({
    token,
    logprob: alts[0][1],
    top_logprobs: alts.map(([t, lp]) => ({ token: t, logprob: lp })),
  }));
}

function buildPairwiseStubResponse(prompt) {
  const split = prompt.split('**Trajectory B:**');
  const partA = split[0] ?? '';
  const partB = split[1] ?? '';
  const letterA = partA.includes('GOOD_SOLUTION') ? 'A' : 'T';
  const letterB = partB.includes('GOOD_SOLUTION') ? 'A' : 'T';
  const text = `<score_A> ${letterA} </score_A>\n<score_B> ${letterB} </score_B>`;
  const content = makeLogprobTokens([
    ['<score_A>', [['<score_A>', 0]]],
    [` ${letterA}`, [[` ${letterA}`, 0]]],
    [' </score_A>\n<score_B>', [[' </score_A>\n<score_B>', 0]]],
    [` ${letterB}`, [[` ${letterB}`, 0]]],
    [' </score_B>', [[' </score_B>', 0]]],
  ]);
  return {
    choices: [{
      finish_reason: 'stop',
      message: { content: text },
      logprobs: { content },
    }],
    usage: { prompt_tokens: 120, completion_tokens: 12 },
  };
}

function buildProgressStubResponse() {
  const text = '<c1>B</c1>\n<c2>S</c2>';
  const content = makeLogprobTokens([
    ['<c1>', [['<c1>', 0]]],
    ['B', [['B', 0]]],
    ['</c1>\n<c2>', [['</c1>\n<c2>', 0]]],
    ['S', [['S', 0]]],
    ['</c2>', [['</c2>', 0]]],
  ]);
  return {
    choices: [{
      finish_reason: 'stop',
      message: { content: text },
      logprobs: { content },
    }],
    usage: { prompt_tokens: 90, completion_tokens: 10 },
  };
}

function startMcpClient(extraEnv = {}) {
  const env = { ...process.env };
  delete env.DEEPSEEK_API_KEY;
  delete env.OPENAI_API_KEY;
  delete env.OPENAI_BASE_URL;
  delete env.LLM_VERIFIER_BACKEND;
  delete env.LLM_VERIFIER_BASE_URL;
  delete env.LLM_VERIFIER_MODEL;
  delete env.LLM_VERIFIER_API_KEY_REF;
  delete env.LLM_VERIFIER_REASONING_EFFORT;
  Object.assign(env, extraEnv);

  const child = spawn(process.execPath, [SERVER_PATH], {
    cwd: PLUGIN_ROOT,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const rl = createInterface({ input: child.stdout });
  const pending = new Map();
  let nextId = 1;

  rl.on('line', (line) => {
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  });

  return {
    request(method, params = {}) {
      const id = nextId;
      nextId += 1;
      return new Promise((resolveReq) => {
        pending.set(id, resolveReq);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    notify(method, params = {}) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    },
    async close() {
      child.stdin.end();
      await new Promise((done) => child.once('exit', done));
    },
  };
}

describe('agy-llm-verifier manifest & structure', () => {
  test('plugin manifest, mcp_config, package.json, logo, and skill are valid', () => {
    const pluginJson = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'plugin.json'), 'utf8'));
    assert.equal(pluginJson.name, 'llm-verifier');
    assert.equal(pluginJson.logo, 'assets/logo.svg');
    assert.ok(existsSync(join(PLUGIN_ROOT, pluginJson.logo)));

    const mcpConfig = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'mcp_config.json'), 'utf8'));
    assert.equal(mcpConfig.mcpServers['llm-verifier'].command, 'node');
    assert.deepEqual(mcpConfig.mcpServers['llm-verifier'].args, ['mcp_server.mjs']);

    const pkg = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'package.json'), 'utf8'));
    assert.equal(pkg.type, 'module');
    assert.equal(pkg.dsh, undefined, 'Antigravity plugins must not carry a dsh manifest');

    const skill = readFileSync(join(PLUGIN_ROOT, 'skills/llm-verifier/SKILL.md'), 'utf8');
    assert.match(skill, /^---\nname: llm-verifier\ndescription: /);
  });
});

describe('agy-llm-verifier stdio MCP server (offline)', () => {
  let server;
  let baseURL;
  const authHeaders = [];
  let tempDshHome;

  before(async () => {
    tempDshHome = mkdtempSync(join(tmpdir(), 'agy-llm-verifier-dsh-'));
    server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      authHeaders.push(req.headers.authorization);
      const prompt = body.messages?.[0]?.content ?? '';
      const payload = prompt.includes('<c1>')
        ? buildProgressStubResponse()
        : buildPairwiseStubResponse(prompt);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address();
    baseURL = `http://127.0.0.1:${port}/v1`;
  });

  after(async () => {
    await new Promise((done) => server.close(done));
    rmSync(tempDshHome, { recursive: true, force: true });
  });

  test('initialize, ping, tools/list, and unknown method handling', async () => {
    const client = startMcpClient({ DSH_HOME: tempDshHome });
    try {
      const init = await client.request('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'test', version: '1.0.0' },
      });
      assert.equal(init.result.protocolVersion, '2025-03-26');
      assert.equal(init.result.serverInfo.name, 'llm-verifier');
      client.notify('notifications/initialized');

      const ping = await client.request('ping');
      assert.deepEqual(ping.result, {});

      const list = await client.request('tools/list');
      assert.deepEqual(
        list.result.tools.map((t) => t.name),
        ['verifier_select', 'verifier_compare', 'verifier_track'],
      );
      for (const tool of list.result.tools) {
        assert.equal(tool.inputSchema.type, 'object');
        assert.ok(Array.isArray(tool.inputSchema.required));
      }

      const unknown = await client.request('nonexistent/method');
      assert.equal(unknown.error.code, -32601);
    } finally {
      await client.close();
    }
  });

  test('returns clear configuration error when no API key exists', async () => {
    const emptyHome = mkdtempSync(join(tmpdir(), 'agy-llm-verifier-empty-'));
    const client = startMcpClient({
      DSH_HOME: emptyHome,
      LLM_VERIFIER_BASE_URL: baseURL,
    });
    try {
      const res = await client.request('tools/call', {
        name: 'verifier_compare',
        arguments: {
          problem: 'Reverse string',
          candidateA: 'GOOD_SOLUTION',
          candidateB: 'BAD_SOLUTION',
          criteria: [{ name: 'Correctness', description: 'Check correctness' }],
        },
      });
      assert.equal(res.result.isError, true);
      assert.match(res.result.content[0].text, /missing-api-key/);
      assert.match(res.result.content[0].text, /DEEPSEEK_API_KEY/);
    } finally {
      await client.close();
      rmSync(emptyHome, { recursive: true, force: true });
    }
  });

  test('loads DEEPSEEK_API_KEY from $DSH_HOME/.env and executes select, compare, and track', async () => {
    writeFileSync(
      join(tempDshHome, '.env'),
      '# comment\nexport DEEPSEEK_API_KEY="from-dsh-dotenv"\n',
      'utf8',
    );
    authHeaders.length = 0;

    const client = startMcpClient({
      DSH_HOME: tempDshHome,
      LLM_VERIFIER_BASE_URL: baseURL,
    });
    try {
      const cmp = await client.request('tools/call', {
        name: 'verifier_compare',
        arguments: {
          problem: 'Reverse a string',
          candidateA: 'GOOD_SOLUTION',
          candidateB: 'BAD_SOLUTION',
          criteria: [{ name: 'Correctness', description: 'Must reverse string.' }],
          nEvaluations: 1,
        },
      });
      assert.equal(Boolean(cmp.result.isError), false);
      assert.match(cmp.result.content[0].text, /Reward A: 1\.0000/);
      assert.match(cmp.result.content[0].text, /Reward B: 0\.0000/);
      assert.equal(authHeaders.at(-1), 'Bearer from-dsh-dotenv');

      const sel = await client.request('tools/call', {
        name: 'verifier_select',
        arguments: {
          problem: 'Reverse a string',
          candidates: ['BAD_1', 'GOOD_SOLUTION', 'BAD_2'],
          criteria: [{ name: 'Correctness', description: 'Must reverse string.' }],
          pivots: 1,
          nEvaluations: 1,
        },
      });
      assert.equal(Boolean(sel.result.isError), false);
      assert.match(sel.result.content[0].text, /Winner: candidate 1 \(0-based\)/);

      const trk = await client.request('tools/call', {
        name: 'verifier_track',
        arguments: {
          problem: 'Reverse a string',
          steps: ['Read prompt', 'Implemented wrong draft', 'Fixed and verified'],
          checkpoints: [1, 3],
          nEvaluations: 1,
        },
      });
      assert.equal(Boolean(trk.result.isError), false);
      assert.match(trk.result.content[0].text, /after step 1: 0\.053/);
      assert.match(trk.result.content[0].text, /after step 3: 0\.947/);
    } finally {
      await client.close();
    }
  });

  test('environment DEEPSEEK_API_KEY takes precedence over $DSH_HOME/.env', async () => {
    authHeaders.length = 0;
    const client = startMcpClient({
      DSH_HOME: tempDshHome,
      DEEPSEEK_API_KEY: 'from-process-env',
      LLM_VERIFIER_BASE_URL: baseURL,
    });
    try {
      const cmp = await client.request('tools/call', {
        name: 'verifier_compare',
        arguments: {
          problem: 'Reverse a string',
          candidateA: 'GOOD_SOLUTION',
          candidateB: 'BAD_SOLUTION',
          criteria: [{ name: 'Correctness', description: 'Must reverse string.' }],
        },
      });
      assert.equal(Boolean(cmp.result.isError), false);
      assert.equal(authHeaders.at(-1), 'Bearer from-process-env');
    } finally {
      await client.close();
    }
  });
});
