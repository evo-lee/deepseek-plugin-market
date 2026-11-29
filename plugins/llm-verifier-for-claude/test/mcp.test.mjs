import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

/** An empty home: no clai key file and no ~/.dsh/.env can leak in. */
function makeIsolatedHome() {
  const home = mkdtempSync(join(tmpdir(), 'llm-verifier-for-claude-home-'));
  return {
    home,
    cleanup: () => rmSync(home, { recursive: true, force: true }),
  };
}

function startMcpClient(isolatedHome, extraEnv = {}) {
  const env = { ...process.env };
  for (const name of [
    'DEEPSEEK_API_KEY',
    'OPENAI_API_KEY',
    'OPENAI_BASE_URL',
    'LLM_VERIFIER_BACKEND',
    'LLM_VERIFIER_BASE_URL',
    'LLM_VERIFIER_MODEL',
    'LLM_VERIFIER_API_KEY_REF',
    'LLM_VERIFIER_REASONING_EFFORT',
    'LLM_VERIFIER_CONCURRENCY',
    'LLM_VERIFIER_USER_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_BASE_URL',
    'CLAUDE_CONFIG_DIR',
  ]) {
    delete env[name];
  }
  // Never read the developer's real ~/.config or ~/.dsh during tests.
  env.HOME = isolatedHome;
  env.XDG_CONFIG_HOME = isolatedHome;
  env.DSH_HOME = isolatedHome;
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

function writeClaiKey(home, value) {
  const dir = join(home, 'claude-driven-ai-providers');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'deepseek-api-key'), `${value}\n`, 'utf8');
}

function writeDshEnv(home, line) {
  writeFileSync(join(home, '.env'), line, 'utf8');
}

describe('llm-verifier-for-claude stdio MCP server (offline)', () => {
  let server;
  let baseURL;
  const authHeaders = [];

  before(async () => {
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
  });

  test('initialize, ping, tools/list, and unknown method handling', async () => {
    const isolated = makeIsolatedHome();
    const client = startMcpClient(isolated.home);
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
      isolated.cleanup();
    }
  });

  test('no key anywhere returns a clear configuration error', async () => {
    const isolated = makeIsolatedHome();
    const client = startMcpClient(isolated.home, {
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
      isolated.cleanup();
    }
  });

  test('loads DEEPSEEK_API_KEY from $DSH_HOME/.env and runs all three tools', async () => {
    const isolated = makeIsolatedHome();
    writeDshEnv(isolated.home, '# comment\nexport DEEPSEEK_API_KEY="from-dsh-dotenv"\n');
    authHeaders.length = 0;

    const client = startMcpClient(isolated.home, {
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
      isolated.cleanup();
    }
  });

  test('environment DEEPSEEK_API_KEY beats $DSH_HOME/.env', async () => {
    const isolated = makeIsolatedHome();
    writeDshEnv(isolated.home, 'DEEPSEEK_API_KEY=from-dsh-dotenv\n');
    authHeaders.length = 0;
    const client = startMcpClient(isolated.home, {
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
      isolated.cleanup();
    }
  });

  test('uses the clai deepseek-api-key file under clds', async () => {
    const isolated = makeIsolatedHome();
    writeClaiKey(isolated.home, 'from-clai-file');
    authHeaders.length = 0;
    const client = startMcpClient(isolated.home, {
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
      assert.equal(authHeaders.at(-1), 'Bearer from-clai-file');
    } finally {
      await client.close();
      isolated.cleanup();
    }
  });

  test('reuses ANTHROPIC_AUTH_TOKEN when the session endpoint is DeepSeek', async () => {
    const isolated = makeIsolatedHome();
    authHeaders.length = 0;
    const client = startMcpClient(isolated.home, {
      ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
      ANTHROPIC_AUTH_TOKEN: 'from-clds-session',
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
      assert.equal(authHeaders.at(-1), 'Bearer from-clds-session');
    } finally {
      await client.close();
      isolated.cleanup();
    }
  });

  test('refuses ANTHROPIC_AUTH_TOKEN on a Kimi endpoint', async () => {
    const isolated = makeIsolatedHome();
    const client = startMcpClient(isolated.home, {
      ANTHROPIC_BASE_URL: 'https://api.kimi.com/coding',
      ANTHROPIC_AUTH_TOKEN: 'kimi-token',
      ANTHROPIC_API_KEY: 'kimi-key',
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
    } finally {
      await client.close();
      isolated.cleanup();
    }
  });

  test('uses a key set through /plugin configure', async () => {
    const isolated = makeIsolatedHome();
    authHeaders.length = 0;
    const client = startMcpClient(isolated.home, {
      LLM_VERIFIER_USER_KEY: 'from-user-config',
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
      assert.equal(authHeaders.at(-1), 'Bearer from-user-config');
    } finally {
      await client.close();
      isolated.cleanup();
    }
  });

  test('ignores an unexpanded userConfig template and uses the next source', async () => {
    const isolated = makeIsolatedHome();
    writeClaiKey(isolated.home, 'from-clai-file');
    authHeaders.length = 0;
    const client = startMcpClient(isolated.home, {
      LLM_VERIFIER_USER_KEY: '${user_config.deepseek_api_key}',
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
      assert.equal(authHeaders.at(-1), 'Bearer from-clai-file');
    } finally {
      await client.close();
      isolated.cleanup();
    }
  });
});
