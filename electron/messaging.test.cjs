const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('./db.cjs');
const { messageBody, flushQueued } = require('./messaging.cjs');

const fresh = () => {
  let t = 1_000;
  return openDb(':memory:', { now: () => (t += 1000) });
};

test('messageBody prefixes the sender', () => {
  assert.equal(messageBody('Milk VM', 'check these numbers'), 'From Milk VM:\n\ncheck these numbers');
});

test('flushQueued delivers reachable messages and leaves the rest queued for the next pass', async () => {
  const db = fresh();
  const [, boo, aeva] = db.listSlots();
  const m1 = db.addMessage({ fromLabel: 'Milk VM', toSlot: boo.id, text: 'one' }).message;
  const m2 = db.addMessage({ fromLabel: 'Milk VM', toSlot: aeva.id, text: 'two' }).message;
  assert.equal(db.pendingMessages().length, 2);

  // Boo's pane is reachable this round; Aeva's is not.
  const reached = [];
  const res = await flushQueued({
    db,
    deliver: (toSlot, from, text) => {
      reached.push({ toSlot, from, text });
      return toSlot === boo.id;
    },
  });
  assert.equal(res.attempted, 2);
  assert.equal(res.delivered, 1);
  assert.equal(db.getMessage(m1.id).status, 'delivered');
  assert.equal(db.getMessage(m2.id).status, 'queued'); // kept for when Aeva's pane wakes
  assert.equal(db.pendingMessages().length, 1);

  // Next pass Aeva is reachable too.
  await flushQueued({ db, deliver: () => true });
  assert.equal(db.getMessage(m2.id).status, 'delivered');
  assert.equal(db.pendingMessages().length, 0);
});
