const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openDb, normalizeUrl } = require('./db.cjs');

const fresh = () => {
  let t = 1_000;
  return openDb(':memory:', { now: () => (t += 1000) });
};

test('seeds the four default accounts once', () => {
  const db = fresh();
  assert.deepEqual(db.listSlots().map((s) => s.name), ['Milk', 'Boo', 'Aeva', 'Cereal']);
  db.deleteSlot(db.listSlots()[0].id);
  assert.equal(db.listSlots().length, 3);
});

test('create/update only touches editable fields', () => {
  const db = fresh();
  const s = db.createSlot({ name: '  Spare ', isBackup: true, login: 'spare@x.com' });
  assert.equal(s.name, 'Spare');
  assert.equal(s.isBackup, true);
  const u = db.updateSlot(s.id, { notes: 'idle', signedIn: true, lastActiveAt: 5, color: 'not-a-color' });
  assert.equal(u.notes, 'idle');
  assert.equal(u.signedIn, false);
  assert.equal(u.lastActiveAt, null);
  assert.equal(u.color, 'violet');
  assert.throws(() => db.updateSlot(s.id, { name: '  ' }), /Name is required/);
});

test('rejects non-http Muse URLs and normalizes bare hosts', () => {
  assert.equal(normalizeUrl('muse.example.com'), 'https://muse.example.com/');
  assert.throws(() => normalizeUrl('javascript:alert(1)'), /URL/);
  assert.throws(() => normalizeUrl('file:///etc/passwd'), /http/);
  const db = fresh();
  assert.equal(db.updateSettings({ museUrl: 'muse.example.com/app' }).museUrl, 'https://muse.example.com/app');
});

test('sign-in changes are logged once per transition', () => {
  const db = fresh();
  const [milk] = db.listSlots();
  assert.equal(db.setSignedIn(milk.id, true), true);
  assert.equal(db.setSignedIn(milk.id, true), false);
  assert.equal(db.setSignedIn(milk.id, false), true);
  const kinds = db.listActivity({ slotId: milk.id }).map((a) => a.kind);
  assert.deepEqual(kinds, ['signed_out', 'signed_in', 'slot_created']);
});

test('reorder and cascade delete of activity', () => {
  const db = fresh();
  const ids = db.listSlots().map((s) => s.id);
  const reversed = db.reorderSlots([...ids].reverse()).map((s) => s.id);
  assert.deepEqual(reversed, [...ids].reverse());
  db.deleteSlot(ids[0]);
  assert.equal(db.listActivity({ slotId: ids[0] }).length, 0);
});

test('pane layout and broadcast settings are validated', () => {
  const db = fresh();
  const [a, b] = db.listSlots().map((s) => s.id);
  const s = db.updateSettings({ panes: { count: 9, slotIds: [a, 'bogus', b] }, composerSelector: '  textarea#msg ' });
  assert.equal(s.panes.count, 2);
  assert.deepEqual(s.panes.slotIds, [a, null, b, null]);
  assert.equal(s.composerSelector, 'textarea#msg');
  db.logActivity(a, 'prompt_sent', 'hi');
  assert.equal(db.countActivity('prompt_sent', 0), 1);
});
