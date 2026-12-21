// Regression tests for the model-facing tool schemas. Kimi's OpenAI-compatible
// endpoint rejects function tools whose `parameters` is not a JSON Schema
// object, so the private descriptor shorthand used by earlier DSH releases is
// not safe here.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { apply } from '../index.js';

/** Run `apply` against the smallest context that captures its tool rows. */
function registeredTools() {
  const tools = [];
  const child = {
    effect: (fn) => fn(),
    get: () => undefined,
    skills: { register: () => () => {} },
  };
  const ctx = {
    effect: (fn) => fn(),
    get: () => undefined,
    tools: {
      register: (tool) => {
        tools.push(tool);
        return () => {};
      },
    },
    inject: (_deps, callback) => callback(child),
  };
  apply(ctx, {});
  return tools;
}

/** Every nested property schema must use JSON Schema, not `required: true`. */
function assertObjectSchemas(node, path = 'parameters') {
  if (node === null || typeof node !== 'object') return;
  if (Object.hasOwn(node, 'properties')) {
    assert.equal(node.type, 'object', `${path} has properties but is not an object`);
    assert.ok(Array.isArray(node.required), `${path} needs a required array`);
    for (const [key, property] of Object.entries(node.properties)) {
      assert.notEqual(property.required, true,
        `${path}.properties.${key} uses the non-standard required: true form`);
      assertObjectSchemas(property, `${path}.properties.${key}`);
    }
  }
  if (Object.hasOwn(node, 'items')) assertObjectSchemas(node.items, `${path}.items`);
}

test('all verifier tools expose OpenAI-compatible object parameter schemas', () => {
  const tools = registeredTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    'verifier_compare', 'verifier_select', 'verifier_track',
  ]);
  for (const tool of tools) {
    assert.equal(tool.parameters.type, 'object', `${tool.name} parameters type`);
    assert.ok(Array.isArray(tool.parameters.required), `${tool.name} required array`);
    assertObjectSchemas(tool.parameters, `${tool.name}.parameters`);
  }
});

test('required fields stay required after conversion to JSON Schema', () => {
  const byName = Object.fromEntries(registeredTools().map((tool) => [tool.name, tool]));
  assert.deepEqual(byName.verifier_select.parameters.required, ['problem', 'candidates']);
  assert.deepEqual(byName.verifier_compare.parameters.required,
    ['problem', 'candidateA', 'candidateB']);
  assert.deepEqual(byName.verifier_track.parameters.required, ['problem', 'steps']);
  const criterion = byName.verifier_select.parameters.properties.criteria.items;
  assert.equal(criterion.type, 'object');
  assert.deepEqual(criterion.required, ['name', 'description']);
});
