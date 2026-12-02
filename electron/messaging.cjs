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

module.exports = { messageBody, flushQueued };
