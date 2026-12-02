const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('./db.cjs');
const { messageBody, flushQueued, taskNotifications } = require('./messaging.cjs');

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

test('taskNotifications: created pings the team (or Milk), done the creator, blocked Milk', () => {
  const db = fresh();
  const [milk, boo, aeva] = db.listSlots();
  const task = { id: 7, title: 'ship it', createdBy: 'Aeva VM' };

  // created, no team -> Milk (the default), not the creator
  const created = taskNotifications(db, { kind: 'created', task, byLabel: 'Aeva VM' });
  assert.deepEqual(
    created.map((n) => n.toSlot),
    [milk.id],
  );
  assert.match(created[0].text, /new task #7 "ship it".*Milk/);

  // created with a team -> each member except the creator
  const team = db.createTeam({ name: 'Writers' });
  db.updateTeam(team.id, { slotIds: [milk.id, boo.id, aeva.id] });
  const teamPing = taskNotifications(db, { kind: 'created', task, byLabel: 'Aeva VM', team: 'Writers' });
  assert.deepEqual(teamPing.map((n) => n.toSlot).sort(), [milk.id, boo.id].sort()); // Aeva (creator) skipped

  // done -> the creator, unless they marked it done themselves
  assert.deepEqual(
    taskNotifications(db, { kind: 'done', task, byLabel: 'Boo VM' }).map((n) => n.toSlot),
    [aeva.id],
  );
  assert.equal(taskNotifications(db, { kind: 'done', task, byLabel: 'Aeva VM' }).length, 0);

  // blocked -> Milk, carrying the reason
  const blocked = taskNotifications(db, { kind: 'blocked', task, byLabel: 'Boo VM', reason: 'waiting on the API' });
  assert.deepEqual(
    blocked.map((n) => n.toSlot),
    [milk.id],
  );
  assert.match(blocked[0].text, /blocked by Boo VM\. Reason: waiting on the API/);
});
