// Delivers one message (and any files) to one account's Muse page, the way you would by hand.
// Shared by broadcasts, flows, @mention hand-offs and triggers. Typing needs keyboard focus,
// which only one page can have, so deliveries queue behind each other.
const { sendTo } = require('./broadcast.cjs');
const { attachFiles } = require('./attach.cjs');
const { memoryDigest } = require('./text.cjs');

function createDelivery({ db, panes, monitor, profiles }) {
  let queue = Promise.resolve();
  const rolesSent = new Set(); // accounts given their role this session
  const pointerSent = new Set(); // accounts given the memory pointer this session

  // Auto-injected shared memory, per the memoryMode setting:
  //   'off'       never
  //   'new-chat'  only at the start of a new chat (like the role)
  //   'always'    every message (the default)
  // Skipped when the message already contains the digest (e.g. it used {{memory}}), so an agent
  // never gets the same facts twice in one message.
  function memoryPrefix(newChat, text) {
    const mode = db.getSettings().memoryMode;
    if (mode === 'off' || (mode === 'new-chat' && !newChat)) return '';
    const digest = memoryDigest(db.listMemory(), { nameOf: (id) => db.getSlot(id)?.name ?? 'an agent' });
    if (!digest || (text && text.includes(digest))) return '';
    return `Shared memory (what the team has recorded so far):\n${digest}`;
  }

  // The pull-model pointer: a tiny constant line telling the agent it has a team memory to query
  // (via the muse-memory CLI over SSH). Injected like the role — new chat / first of session — and
  // only when there is memory to pull and the setting is on. Replaces the old digest dump.
  const MEMORY_POINTER =
    'You share a team memory. When a question touches team projects, decisions or people, search it first (`muse-memory search "<topic>"`) and record durable findings (`muse-memory add`). Never put health, money, credentials, addresses or contact details in it.';
  function memoryPointerText() {
    if (!db.getSettings().memoryPointer) return '';
    return db.listMemory().length ? MEMORY_POINTER : '';
  }

  // Returns { status: 'sent' | 'unconfirmed' | 'failed', error?, sentText }
  function deliver(slotId, text, { files = [], broadcastId = null, meta = null, withRole = true } = {}) {
    const job = queue.then(() => deliverNow(slotId, text, { files, broadcastId, meta, withRole }));
    queue = job.catch(() => {});
    return job;
  }

  async function deliverNow(slotId, text, { files, broadcastId, meta, withRole }) {
    const slot = db.getSlot(slotId);
    if (!slot) return { status: 'failed', error: 'Account no longer exists', sentText: text };
    const g = db.getSettings();
    const own = slot.selectors ?? {};
    // This account's own page selectors win over the ones in Settings
    const composerSelector = own.composer || g.composerSelector;
    const sendSelector = own.send || g.sendSelector;
    const fileInputSelector = own.fileInput || g.fileInputSelector;
    const roleMode = g.roleMode;
    let sentText = text;
    let roleApplied = false;
    let pointerApplied = false;
    let r;
    try {
      r = await panes.withInput(slotId, async (wc) => {
        const { newChat } = await monitor.beginTurn(slotId, { broadcastId, prompt: text, meta });
        let body = text;
        // Standing role: re-introduced at the start of a new chat (and the first message each session)
        if (withRole && slot.role.trim() && roleMode !== 'off' && (newChat || !rolesSent.has(slotId))) {
          body = `Your role: ${slot.role.trim()}\n\n${body}`;
          roleApplied = true;
        }
        // Shared memory, auto-injected per memoryMode (leading context block; off by default)
        const mem = memoryPrefix(newChat, body);
        if (mem) body = `${mem}\n\n${body}`;
        // Pull-model pointer at the start of a new chat / first message this session
        if (newChat || !pointerSent.has(slotId)) {
          const ptr = memoryPointerText();
          if (ptr) {
            body = `${ptr}\n\n${body}`;
            pointerApplied = true;
          }
        }
        sentText = body;
        if (sentText !== text) await monitor.beginTurn(slotId, { broadcastId, prompt: sentText, meta });
        let note = '';
        if (files.length) {
          const a = await attachFiles(wc, files, { composerSelector, fileInputSelector });
          if (!a.ok) return { status: 'failed', error: a.error };
          if (a.partial) note = 'This page only took the first file. ';
          else if (!a.confirmed) note = "Files attached, but the page didn't show them; check the pane. ";
        }
        const sent = await sendTo(wc, sentText, { composerSelector, sendSelector, keepContent: files.length > 0 });
        return note && sent.status !== 'failed' ? { ...sent, error: (note + (sent.error || '')).trim() } : sent;
      });
    } catch (e) {
      r = { status: 'failed', error: e.message };
    }
    if (broadcastId) db.setTarget(broadcastId, slotId, { sentPrompt: sentText, status: r.status, error: r.error || '' });
    if (r.status !== 'failed') {
      if (roleApplied) rolesSent.add(slotId);
      if (pointerApplied) pointerSent.add(slotId);
      db.logActivity(slotId, 'prompt_sent', `${files.length ? `📎${files.length} ` : ''}${sentText}`.slice(0, 200));
      profiles.touch(slotId);
      monitor.markSent(slotId);
    } else {
      db.logActivity(slotId, 'prompt_failed', r.error);
      monitor.markFailed(slotId, r.error);
    }
    return { ...r, sentText };
  }

  return { deliver };
}

module.exports = { createDelivery };
