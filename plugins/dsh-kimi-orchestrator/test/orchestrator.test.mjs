import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  apply,
  resolveOptions,
  DEFAULT_EXECUTOR_PRESET,
  DEFAULT_MODEL,
  DEFAULT_PROVIDER,
  DEFAULT_TOOL_NAME,
} from '../index.js';

/** Apply the plugin against the smallest useful fake tool/subagent services. */
function harness({ config = {}, result, start } = {}) {
  const tools = [];
  const activations = [];
  const activationResult = result ?? {
    output: [{ type: 'text', text: 'Implemented and tested.' }],
    stopReason: 'completed',
  };
  const ctx = {
    effect: (fn) => fn(),
    tools: {
      register: (tool) => {
        tools.push(tool);
        return () => {};
      },
    },
    subagents: {
      startActivation: async (spec) => {
        if (start) return start(spec);
        activations.push(spec);
        return {
          childId: 'child-1',
          name: 'agent-1',
          messageId: 'message-1',
          result: Promise.resolve(activationResult),
          dispose: async () => {},
        };
      },
    },
  };
  apply(ctx, config);
  return { tools, tool: tools[0], activations };
}

test('defaults pin the executor to DeepSeek V4.1 Flash and its own preset', () => {
  assert.deepEqual(resolveOptions({}), {
    toolName: DEFAULT_TOOL_NAME,
    provider: DEFAULT_PROVIDER,
    model: DEFAULT_MODEL,
    agentPreset: DEFAULT_EXECUTOR_PRESET,
    reasoningEffort: undefined,
    maxReportChars: 24_000,
  });
});

test('invalid row settings fail with the setting name', () => {
  assert.throws(() => resolveOptions({ provider: ' ' }), /"provider"/);
  assert.throws(() => resolveOptions({ model: 7 }), /"model"/);
  assert.throws(() => resolveOptions({ maxReportChars: 0 }), /"maxReportChars"/);
  assert.throws(() => resolveOptions({ reasoningEffort: '' }), /"reasoningEffort"/);
});

test('the registered tool has a JSON Schema object parameter and result', () => {
  const { tools, tool } = harness();
  assert.equal(tools.length, 1);
  assert.equal(tool.name, DEFAULT_TOOL_NAME);
  assert.equal(tool.parameters.type, 'object');
  assert.equal(tool.parameters.additionalProperties, false);
  assert.deepEqual(tool.parameters.required, ['task']);
  assert.equal(tool.parameters.properties.task.type, 'string');
  assert.equal(Object.hasOwn(tool.parameters.properties.task, 'required'), false);
  assert.equal(tool.output.schema.type, 'object');
  assert.deepEqual(tool.output.schema.required, ['status', 'report']);
});

test('execute blocks on a caller-delivered child with the configured route', async () => {
  const { tool, activations } = harness({
    config: { reasoningEffort: 'low' },
    result: {
      output: [
        { type: 'reasoning', text: 'not part of the report' },
        { type: 'text', text: 'Status: completed\nSummary: added the feature.' },
      ],
      stopReason: 'completed',
      diagnostic: '',
    },
  });
  const parent = { id: 'parent-session' };
  const signal = new AbortController().signal;
  const value = await tool.execute(
    { task: 'Add validation to the signup form and run its tests.' },
    { agent: parent, signal },
  );

  assert.equal(activations.length, 1);
  const activation = activations[0];
  assert.equal(activation.provider, 'spawn');
  assert.equal(activation.delivery, 'caller');
  assert.equal(activation.parent, parent);
  assert.equal(activation.signal, signal);
  assert.equal(activation.agentPreset, DEFAULT_EXECUTOR_PRESET);
  assert.equal(activation.maxDepth, 0);
  assert.deepEqual(activation.agentOptions, {
    provider: DEFAULT_PROVIDER,
    model: DEFAULT_MODEL,
    reasoningEffort: 'low',
  });
  assert.deepEqual(activation.prompt, [{
    type: 'text',
    text: 'Add validation to the signup form and run its tests.',
  }]);
  assert.deepEqual(value, {
    status: 'completed',
    report: 'Status: completed\nSummary: added the feature.',
    childId: 'child-1',
  });
});

test('an omitted effort stays absent and reports are bounded loudly', async () => {
  const { tool, activations } = harness({
    config: { maxReportChars: 5 },
    result: {
      output: [{ type: 'text', text: '0123456789' }],
      stopReason: 'blocked',
    },
  });
  const value = await tool.execute(
    { task: 'Probe one thing.' },
    { agent: { id: 'parent' }, signal: new AbortController().signal },
  );
  assert.equal(Object.hasOwn(activations[0].agentOptions, 'reasoningEffort'), false);
  assert.equal(value.status, 'blocked');
  assert.equal(value.report, '01234… [truncated: 5 more characters]');
});

test('the same tool can pin Kimi K2.8 Preview for the Kimi executor mode', async () => {
  const { tool, activations } = harness({
    config: { provider: 'kimi-coding', model: 'kimi-for-coding' },
  });
  const value = await tool.execute(
    { task: 'Run one scoped task.' },
    { agent: { id: 'parent' }, signal: new AbortController().signal },
  );
  assert.equal(activations.length, 1);
  assert.deepEqual(activations[0].agentOptions, {
    provider: 'kimi-coding',
    model: 'kimi-for-coding',
  });
  assert.equal(activations[0].agentPreset, DEFAULT_EXECUTOR_PRESET);
  assert.equal(value.status, 'completed');
});

test('empty output and a child diagnostic are kept observable', async () => {
  const { tool } = harness({
    result: {
      output: [{ type: 'reasoning', text: 'only internal reasoning' }],
      stopReason: 'error',
      diagnostic: 'Subagent failure (code: RATE_LIMIT; HTTP status: 429)',
    },
  });
  const value = await tool.execute(
    { task: 'Probe one thing.' },
    { agent: { id: 'parent' }, signal: new AbortController().signal },
  );
  assert.equal(value.status, 'error');
  assert.equal(value.report, '(executor returned no text report)');
  assert.match(value.diagnostic, /RATE_LIMIT/);
  assert.match(tool.output.render({}, value)[0].text, /RATE_LIMIT/);
});

test('a missing calling agent is rejected instead of starting an orphan child', async () => {
  const { tool, activations } = harness();
  await assert.rejects(
    () => tool.execute({ task: 'Anything.' }, { signal: new AbortController().signal }),
    /requires a calling agent/,
  );
  assert.equal(activations.length, 0);
});

test('activation failures propagate to the tool pipeline', async () => {
  const { tool } = harness({
    start: async () => {
      throw new Error('MODEL_ROUTE_NOT_ALLOWED');
    },
  });
  await assert.rejects(
    () => tool.execute(
      { task: 'Anything.' },
      { agent: { id: 'parent' }, signal: new AbortController().signal },
    ),
    /MODEL_ROUTE_NOT_ALLOWED/,
  );
});
