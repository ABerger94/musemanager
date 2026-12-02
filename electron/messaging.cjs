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
//   event: { kind: 'created' | 'done' | 'blocked' | 'blocked_by_set' | 'comment', task, byLabel, team?, reason?, comment? }
//   - created: the named team (or Milk when none/unknown), minus the creator
//   - done:    whoever created the task (unless they marked it done themselves), plus the
//              owners of tasks that were blocked by it — they are unblocked now
//   - blocked: Milk, with the reason
//   - blocked_by_set: the task's claimer, when someone else set/changed its blocked_by
//   - comment: the task's claimer and creator (deduped), minus the commenter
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
    // Dependents waiting on this task are unblocked now — tell their owners (claimer, else
    // creator), unless they are the one who just marked the blocker done.
    for (const dep of db.listTasks()) {
      if (dep.blockedBy !== t.id || dep.status === 'done') continue;
      const owner = slotByName(firstWord(dep.ownerLabel ?? dep.createdBy));
      if (owner && firstWord(event.byLabel) !== owner.name.toLowerCase())
        out.push({
          toSlot: owner.id,
          text: `Task board: task #${dep.id} "${dep.title}" unblocked — #${t.id} "${t.title}" was marked done by ${event.byLabel}.`,
        });
    }
  } else if (event.kind === 'blocked_by_set') {
    // A claimer learns their task just got (re)blocked — only when someone else set it.
    const claimer = slotByName(firstWord(t.ownerLabel));
    if (claimer && firstWord(event.byLabel) !== claimer.name.toLowerCase())
      out.push({
        toSlot: claimer.id,
        text:
          t.blockedBy != null
            ? `Task board: your task #${t.id} "${t.title}" is now blocked by #${t.blockedBy} (set by ${event.byLabel}).`
            : `Task board: the blocker on your task #${t.id} "${t.title}" was cleared by ${event.byLabel}.`,
      });
  } else if (event.kind === 'blocked') {
    const milk = slotByName('Milk');
    if (milk)
      out.push({
        toSlot: milk.id,
        text: `Task board: task #${t.id} "${t.title}" was blocked by ${event.byLabel}.${event.reason ? ` Reason: ${event.reason}` : ''}`,
      });
  } else if (event.kind === 'comment') {
    // The people with a stake in the task hear about new discussion: the claimer (working
    // it) and the creator (asked for it) — deduped, and never the commenter themselves.
    const seen = new Set();
    const body = String(event.comment?.text ?? ''); // the full comment — never truncated
    for (const label of [t.ownerLabel, t.createdBy]) {
      const slot = slotByName(firstWord(label));
      if (!slot || seen.has(slot.id) || firstWord(event.byLabel) === slot.name.toLowerCase()) continue;
      seen.add(slot.id);
      out.push({
        toSlot: slot.id,
        text: `Task board: new comment on task #${t.id} "${t.title}" from ${event.byLabel}: ${body}`,
      });
    }
  }
  return out;
}

module.exports = { messageBody, flushQueued, taskNotifications };
