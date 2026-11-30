const { test } = require('node:test');
const assert = require('node:assert/strict');
const { scan, scanDirect } = require('./tier3.cjs');

test('tier3 denylist: clean text passes', () => {
  assert.equal(scan('my favorite color is blue'), null);
  assert.equal(scan('we decided to launch on March 3'), null);
  assert.equal(scan('the editor tightens copy, never adds facts'), null);
  // project money talk (no symbol, no long digit run) is not blanket-blocked
  assert.equal(scan('the launch budget is about five thousand'), null);
});

test('tier3 denylist: flags each sensitive category', () => {
  assert.equal(scan('password: hunter2plztho').category, 'credentials');
  assert.equal(scan('token is ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345').category, 'credentials');
  assert.equal(scan('AKIA1234567890ABCDEF').category, 'credentials');
  assert.equal(scan('card 4111 1111 1111 1111').category, 'bank');
  assert.equal(scan('routing number: 021000021').category, 'bank');
  assert.equal(scan('takes 50 mg twice daily').category, 'health');
  assert.equal(scan('was diagnosed last spring').category, 'health');
  assert.equal(scan('lives at 42 Maple Street').category, 'address');
  assert.equal(scan('reach them at jo@example.com').category, 'contact');
  assert.equal(scan('call (415) 555-0137').category, 'contact');
});

test('money figures: pass the gated path, blocked on the direct path', () => {
  // scan() (proposal/human-gated) lets project money through; scanDirect() (un-gated) blocks it
  assert.equal(scan('the launch budget is $5k'), null);
  assert.equal(scanDirect('the launch budget is $5k').category, 'money');
  assert.equal(scanDirect('we spent $5,000 on ads').category, 'money');
  assert.equal(scanDirect('revenue was 2.3 million dollars').category, 'money');
  // scanDirect still catches everything scan() does
  assert.equal(scanDirect('password: hunter2plztho').category, 'credentials');
  // clean text passes both
  assert.equal(scanDirect('ship the editor flow on Friday'), null);
});
