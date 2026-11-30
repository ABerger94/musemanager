'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createGitUpdate } = require('./git-update.cjs');

function fakeDb() {
  const settings = new Map();
  const activity = [];
  return {
    activity,
    getSetting: (k, fallback = null) => (settings.has(k) ? settings.get(k) : fallback),
    setSetting: (k, v) => settings.set(k, v),
    logActivity: (slotId, kind, detail) => activity.push({ slotId, kind, detail }),
  };
}

// A directory that looks like a checkout (has .git) and one that doesn't.
function checkoutDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-git-update-'));
  fs.mkdirSync(path.join(dir, '.git'));
  return dir;
}
function plainDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mm-git-update-'));
}

// Fake git: answers by subcommand from a script, records every call.
function fakeGit(script) {
  const calls = [];
  const git = async (dir, args) => {
    calls.push(args);
    const key = args[0];
    if (script[key] instanceof Error) throw script[key];
    return script[key] ?? '';
  };
  return { git, calls };
}

test('not a checkout: silent, git never runs', async () => {
  const db = fakeDb();
  const { git, calls } = fakeGit({});
  const gu = createGitUpdate({ dir: plainDir(), db, git });
  const s = await gu.check();
  assert.equal(s.status, 'not-a-checkout');
  assert.equal(calls.length, 0);
  assert.equal(db.activity.length, 0);
});

test('behind: reports the count and tells Activity once per new head', async () => {
  const db = fakeDb();
  const { git } = fakeGit({ fetch: '', 'rev-parse': 'will differ per call', 'rev-list': '3' });
  // rev-parse is called for HEAD then origin/main; serve them in order.
  const answers = ['aaa111', 'bbb222'];
  const ordered = async (dir, args) => (args[0] === 'rev-parse' ? answers.shift() : git(dir, args));
  const gu = createGitUpdate({ dir: checkoutDir(), db, git: ordered });
  const s = await gu.check();
  assert.equal(s.status, 'behind');
  assert.equal(s.behind, 3);
  assert.equal(db.activity.length, 1);
  assert.equal(db.activity[0].kind, 'update_available');

  // Same remote head on the next check: no second announcement.
  answers.push('aaa111', 'bbb222');
  await gu.check();
  assert.equal(db.activity.length, 1);
});

test('up to date: current, no announcement', async () => {
  const db = fakeDb();
  const { git } = fakeGit({ fetch: '', 'rev-parse': 'same00', 'rev-list': '0' });
  const gu = createGitUpdate({ dir: checkoutDir(), db, git });
  const s = await gu.check();
  assert.equal(s.status, 'current');
  assert.equal(db.activity.length, 0);
});

test('git failure: error state, no announcement, check does not throw', async () => {
  const db = fakeDb();
  const { git } = fakeGit({ fetch: new Error('network unreachable') });
  const gu = createGitUpdate({ dir: checkoutDir(), db, git });
  const s = await gu.check();
  assert.equal(s.status, 'error');
  assert.match(s.error, /network unreachable/);
  assert.equal(db.activity.length, 0);
});

test('apply: pulls fast-forward only, then relaunches', async () => {
  const db = fakeDb();
  const { git, calls } = fakeGit({ pull: '' });
  let relaunched = 0;
  const gu = createGitUpdate({ dir: checkoutDir(), db, git, relaunch: () => relaunched++ });
  await gu.apply();
  assert.deepEqual(calls, [['pull', '--ff-only']]);
  assert.equal(relaunched, 1);
});
