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

test('taskNotifications: done unblocks dependents; blocked_by_set pings the claimer', () => {
  const db = fresh();
  const [milk, boo] = db.listSlots();
  const blocker = db.createTask({ title: 'blocker', createdBy: 'Milk VM' }).task;
  const dep = db.createTask({ title: 'dependent', createdBy: 'Milk VM', blockedBy: blocker.id }).task;
  db.claimTask(dep.id, { label: 'Boo VM' });
  const doneDep = db.createTask({ title: 'already done dep', createdBy: 'Milk VM', blockedBy: blocker.id }).task;
  db.claimTask(doneDep.id, { label: 'Boo VM' });
  db.setTaskStatus(doneDep.id, 'done', { label: 'Boo VM' });

  // Milk marks the blocker done: no creator ping (she is the creator), but Boo's dependent
  // is unblocked and Boo hears about it. The already-done dependent stays silent.
  const doneByMilk = taskNotifications(db, { kind: 'done', task: blocker, byLabel: 'Milk VM' });
  assert.deepEqual(
    doneByMilk.map((n) => n.toSlot),
    [boo.id],
  );
  assert.match(doneByMilk[0].text, new RegExp(`task #${dep.id} "dependent" unblocked`));

  // Boo marks it done instead: creator Milk hears, Boo does not ping himself about the unblock.
  const doneByBoo = taskNotifications(db, { kind: 'done', task: blocker, byLabel: 'Boo VM' });
  assert.deepEqual(
    doneByBoo.map((n) => n.toSlot),
    [milk.id],
  );

  // blocked_by set/changed on a claimed task -> its claimer, unless they set it themselves.
  const set = taskNotifications(db, { kind: 'blocked_by_set', task: db.getTask(dep.id), byLabel: 'Milk VM' });
  assert.deepEqual(
    set.map((n) => n.toSlot),
    [boo.id],
  );
  assert.match(set[0].text, new RegExp(`blocked by #${blocker.id}`));
  assert.equal(taskNotifications(db, { kind: 'blocked_by_set', task: db.getTask(dep.id), byLabel: 'Boo VM' }).length, 0);
  // clearing the blocker reads as a clear, and an unclaimed task has no claimer to ping
  db.updateTask(dep.id, { blockedBy: null });
  const cleared = taskNotifications(db, { kind: 'blocked_by_set', task: db.getTask(dep.id), byLabel: 'Milk VM' });
  assert.match(cleared[0].text, /blocker on your task .* was cleared/);
  const unclaimed = db.createTask({ title: 'unclaimed', createdBy: 'Milk VM', blockedBy: blocker.id }).task;
  assert.equal(taskNotifications(db, { kind: 'blocked_by_set', task: unclaimed, byLabel: 'Milk VM' }).length, 0);
});

test('taskNotifications: comment pings the claimer and creator, never the commenter', () => {
  const db = fresh();
  const [milk, boo, aeva] = db.listSlots();
  const t = db.createTask({ title: 'needs discussion', createdBy: 'Milk VM' }).task;
  db.claimTask(t.id, { label: 'Boo VM' });
  const task = db.getTask(t.id);
  const comment = { text: 'looks good, one nit' };

  // A third party comments -> claimer Boo and creator Milk both hear it, with the text.
  const pings = taskNotifications(db, { kind: 'comment', task, comment, byLabel: 'Aeva VM' });
  assert.deepEqual(pings.map((n) => n.toSlot).sort(), [milk.id, boo.id].sort());
  assert.match(pings[0].text, new RegExp(`new comment on task #${t.id} "needs discussion" from Aeva VM: looks good`));

  // A long comment is carried in FULL — never truncated in the notification.
  const long = 'x'.repeat(1800) + '_END';
  const longPings = taskNotifications(db, { kind: 'comment', task, comment: { text: long }, byLabel: 'Aeva VM' });
  assert.ok(longPings[0].text.includes(long), 'the whole comment is in the notification');
  assert.ok(longPings[0].text.endsWith('_END'), 'nothing after the comment is cut');

  // The claimer comments -> only the creator hears it; the creator comments -> only the claimer.
  assert.deepEqual(
    taskNotifications(db, { kind: 'comment', task, comment, byLabel: 'Boo VM' }).map((n) => n.toSlot),
    [milk.id],
  );
  assert.deepEqual(
    taskNotifications(db, { kind: 'comment', task, comment, byLabel: 'Milk VM' }).map((n) => n.toSlot),
    [boo.id],
  );

  // Creator == claimer: one ping, not two. An unclaimed task pings only its creator.
  const own = db.createTask({ title: 'mine', createdBy: 'Boo VM' }).task;
  db.claimTask(own.id, { label: 'Boo VM' });
  const ownPings = taskNotifications(db, { kind: 'comment', task: db.getTask(own.id), comment, byLabel: 'Aeva VM' });
  assert.deepEqual(
    ownPings.map((n) => n.toSlot),
    [boo.id],
  );
  const open = db.createTask({ title: 'open one', createdBy: 'Milk VM' }).task;
  assert.deepEqual(
    taskNotifications(db, { kind: 'comment', task: open, comment, byLabel: 'Aeva VM' }).map((n) => n.toSlot),
    [milk.id],
  );
  assert.ok(aeva); // slots exist for all four agents
});
