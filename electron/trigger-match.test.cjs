'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { replyMatches } = require('./trigger-match.cjs');

test('plain occurrence fires', () => {
  assert.equal(replyMatches('**BLOCKED** — one defect', 'BLOCKED'), true);
  assert.equal(replyMatches('This is FOR REVIEW:', 'FOR REVIEW'), true);
});
test('case-insensitive', () => {
  assert.equal(replyMatches('sending this for review now', 'FOR REVIEW'), true);
});
test('substring inside a longer word does not fire', () => {
  assert.equal(replyMatches('All UNBLOCKED, ship it', 'BLOCKED'), false);
  assert.equal(replyMatches('as noted BEFORE REVIEW started', 'FOR REVIEW'), false);
});
test('negated phrase does not fire', () => {
  assert.equal(replyMatches('This is not FOR REVIEW yet', 'FOR REVIEW'), false);
  assert.equal(replyMatches('not BLOCKED anymore', 'BLOCKED'), false);
});
test('a later real occurrence still fires after a negated one', () => {
  assert.equal(replyMatches('Not FOR REVIEW yesterday — but this one is FOR REVIEW', 'FOR REVIEW'), true);
});
test('blank phrase matches everything (caller treats blank as no condition)', () => {
  assert.equal(replyMatches('anything at all', ''), true);
});
