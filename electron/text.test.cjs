const { test } = require('node:test');
const assert = require('node:assert/strict');
const { similarity, findMentions, findProposals, labelled, fillFlowVars, splitParts } = require('./text.cjs');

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
