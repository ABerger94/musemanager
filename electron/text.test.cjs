const { test } = require('node:test');
const assert = require('node:assert/strict');
const { similarity, findMentions, findProposals, findMemoryProposals, memoryDigest, labelled, fillFlowVars, splitParts } = require('./text.cjs');

test('similarity', () => {
  assert.equal(similarity('the launch is on Friday', 'the launch is on Friday'), 1);
  assert.ok(similarity('Launch on Friday with three headlines', 'Launch Friday, three headlines ready') > 0.5);
  assert.ok(similarity('Launch on Friday', 'Bananas are yellow fruit') < 0.1);
});

test('mentions and brief proposals', () => {
  const slots = [
    { id: 'm', name: 'Milk' },
    { id: 'b', name: 'Boo' },
  ];
  const reply = 'Here is the draft.\n@Boo: please check the numbers\n@milk: note to self\n@Nobody: hi\nBRIEF+: Launch is March 3\nbrief+: Audience: founders"';
  assert.deepEqual(findMentions(reply, slots, 'm'), [{ to: slots[1], text: 'please check the numbers' }]);
  assert.deepEqual(findProposals(reply), ['Launch is March 3', 'Audience: founders']);
});

test('memory proposals: kinds, trailing-quote trim, cap at extraction, ignores prose', () => {
  const reply = 'answer\nMEM+: limit is 60/min\nMEM+decision: ship Firefox"\nMEM+open: which tz?\nnot a mem line';
  assert.deepEqual(findMemoryProposals(reply), [
    { kind: 'fact', text: 'limit is 60/min', truncated: false },
    { kind: 'decision', text: 'ship Firefox', truncated: false },
    { kind: 'open', text: 'which tz?', truncated: false },
  ]);
  // a normal multi-sentence line is kept in full (no truncation under the 2000-char cap)
  const full = findMemoryProposals('MEM+: ' + 'x'.repeat(300))[0];
  assert.equal(full.text.length, 300);
  assert.equal(full.truncated, false);
  // only an entry over the cap is truncated, and it is flagged (never silently cut)
  const long = findMemoryProposals('MEM+: ' + 'x'.repeat(2500))[0];
  assert.equal(long.text.length, 2000);
  assert.equal(long.truncated, true);
});

test('memory digest: author per line, pinned bypasses the budget, (+N) marker', () => {
  const entries = [
    { kind: 'decision', text: 'ship it', slotId: 's1', pinned: true },
    { kind: 'fact', text: 'limit 60', slotId: null, pinned: false },
  ];
  assert.equal(memoryDigest(entries, { nameOf: () => 'Milk' }), '- [decision] ship it — Milk\n- [fact] limit 60 — you');
  assert.equal(memoryDigest(entries, { budget: 5, nameOf: () => 'Milk' }), '- [decision] ship it — Milk\n(+1 older entries)');
  assert.equal(memoryDigest([]), '');
});

test('flow variables, labelled replies, splitting plans', () => {
  assert.equal(fillFlowVars('Edit: {{previous}} for {{name}} {{ROUND}}', { previous: 'draft', round: 2 }), 'Edit: draft for {{name}} 2');
  assert.equal(
    labelled([
      { name: 'Milk', text: 'A' },
      { name: 'Boo', text: '' },
    ]),
    '### Milk\nA\n\n### Boo\n(no reply)',
  );
  assert.deepEqual(splitParts('Plan:\n1. Research rivals\n2) Draft copy\n   with examples\n- Pick images\nThanks'), [
    'Research rivals',
    'Draft copy with examples',
    'Pick images',
  ]);
  assert.deepEqual(splitParts('First idea.\n\nSecond idea.'), ['First idea.', 'Second idea.']);
});
