const { test } = require('node:test');
const assert = require('node:assert/strict');
const { renderPrompt, usesVariables } = require('./template.cjs');

test('fills per-account variables and leaves unknown ones alone', () => {
  const slot = { name: 'Milk', login: 'milk@x.com', notes: 'write the intro' };
  assert.equal(
    renderPrompt('Hi {{name}}, your task: {{ notes }} ({{team}}) {{other}}', slot, ['Writers', 'Builders']),
    'Hi Milk, your task: write the intro (Writers) {{other}}',
  );
  assert.equal(renderPrompt('{{TEAMS}}', slot, ['A', 'B']), 'A, B');
  assert.equal(usesVariables('plain prompt'), false);
  assert.equal(usesVariables('for {{Name}}'), true);
});
