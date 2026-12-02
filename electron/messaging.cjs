// Direct agent-to-agent messaging helpers (B1), kept out of main.cjs so the queue/flush logic is
// testable without Electron. The server is the one place that types into a pane, so delivery is
// injected rather than imported here.

// How a direct message appears in the recipient's chat: the sender, then the text.
function messageBody(fromLabel, text) {
  return `From ${fromLabel}:\n\n${text}`;
}

// Retry every still-queued message. `deliver(toSlot, fromLabel, text)` returns truthy when it
// reached the pane; a message that delivers is marked delivered, the rest stay queued for the next
// pass (the recipient can also read them with `muse-memory inbox`). Returns { attempted, delivered }.
async function flushQueued({ db, deliver }) {
  const pending = db.pendingMessages();
  let delivered = 0;
  for (const m of pending) {
    let ok = false;
    try {
      ok = await deliver(m.toSlot, m.fromLabel, m.text);
    } catch {
      ok = false;
    }
    if (ok) {
      db.setMessageStatus(m.id, 'delivered');
      delivered++;
    }
  }
  return { attempted: pending.length, delivered };
}

// Who the task board notifies, and with what text, for one board event — as [{ toSlot, text }].
// Pure (db is read-only here), so the targeting is unit-testable; main.cjs enqueues each result
// through the message queue (B1) so a ping reaches a closed pane and shows up in inbox.
//   event: { kind: 'created' | 'done' | 'blocked', task, byLabel, team?, reason? }
//   - created: the named team (or Milk when none/unknown), minus the creator
//   - done:    whoever created the task (unless they marked it done themselves)
//   - blocked: Milk, with the reason
function taskNotifications(db, event) {
  const firstWord = (label) =>
    String(label ?? '')
      .trim()
      .split(/\s+/)[0]
      .toLowerCase();
  const slotByName = (n) => db.listSlots().find((s) => s.name.toLowerCase() === String(n ?? '').toLowerCase());
  const t = event.task;
  const out = [];
  if (event.kind === 'created') {
    const team = event.team ? db.listTeams().find((x) => x.name.toLowerCase() === String(event.team).toLowerCase()) : null;
    const ids = team ? team.slotIds.slice() : [slotByName('Milk')?.id].filter(Boolean);
    const where = team ? `team ${team.name}` : 'Milk';
    for (const sid of ids) {
      const slot = db.getSlot(sid);
      if (!slot || firstWord(event.byLabel) === slot.name.toLowerCase()) continue; // don't ping the creator
      out.push({ toSlot: sid, text: `Task board: new task #${t.id} "${t.title}" (for ${where}). Claim it with: muse-memory task-claim ${t.id}` });
    }
  } else if (event.kind === 'done') {
    const creator = slotByName(firstWord(t.createdBy));
    if (creator && firstWord(event.byLabel) !== creator.name.toLowerCase())
      out.push({ toSlot: creator.id, text: `Task board: your task #${t.id} "${t.title}" was marked done by ${event.byLabel}.` });
  } else if (event.kind === 'blocked') {
    const milk = slotByName('Milk');
    if (milk)
      out.push({
        toSlot: milk.id,
        text: `Task board: task #${t.id} "${t.title}" was blocked by ${event.byLabel}.${event.reason ? ` Reason: ${event.reason}` : ''}`,
      });
  }
  return out;
}

module.exports = { messageBody, flushQueued, taskNotifications };
