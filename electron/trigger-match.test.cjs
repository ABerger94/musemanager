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

const { lastScheduledOccurrence } = require('./trigger-match.cjs');

// Local-time helper: Nov 30 2026 is a Monday.
const at = (day, hh, mm = 0) => new Date(2026, 10, day, hh, mm, 0, 0).getTime();

test('lastScheduledOccurrence: daily routine due earlier today', () => {
  assert.equal(lastScheduledOccurrence({ time: '09:00' }, at(30, 10, 30)), at(30, 9));
});

test('lastScheduledOccurrence: not yet due today falls back to yesterday', () => {
  assert.equal(lastScheduledOccurrence({ time: '09:00' }, at(30, 8, 0)), at(29, 9));
});

test('lastScheduledOccurrence: weekday-only routine skips the weekend', () => {
  // Monday 08:00, routine runs Mon–Fri at 09:00: last due was Friday Nov 27.
  assert.equal(lastScheduledOccurrence({ time: '09:00', days: [1, 2, 3, 4, 5] }, at(30, 8, 0)), at(27, 9));
  // Monday 10:00: due today.
  assert.equal(lastScheduledOccurrence({ time: '09:00', days: [1, 2, 3, 4, 5] }, at(30, 10, 0)), at(30, 9));
});

test('lastScheduledOccurrence: unreadable time is null', () => {
  assert.equal(lastScheduledOccurrence({ time: 'nine' }, at(30, 10, 0)), null);
  assert.equal(lastScheduledOccurrence({}, at(30, 10, 0)), null);
});
