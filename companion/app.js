// Muse Manager phone companion. Talks only to the laptop that served this page.
// Every call carries this phone's device token in the Authorization header (never in a URL).
'use strict';

const TOKEN_KEY = 'mm.deviceToken';
const STATUS = { working: 'Working', ready: 'Waiting for you', idle: 'Signed in', signed_out: 'Not signed in', error: 'Send failed', asleep: 'Asleep' };
const $app = document.getElementById('app');

const S = {
  token: localStorage.getItem(TOKEN_KEY),
  conn: 'ok', // ok | unreachable | revoked
  revokedReason: '',
  lastOk: 0, // when /api/state last loaded cleanly
  stale: false, // true when a refresh failed but older state is still on screen
  tab: 'send',
  state: null,
  replies: [],
  seenReplyAt: Number(localStorage.getItem('mm.seenReplyAt') || 0),
  expanded: new Set(),
  flows: null,
  runId: null,
  run: null,
  targets: new Set(JSON.parse(localStorage.getItem('mm.targets') || '[]')),
  text: '',
  files: [], // { attachmentId, name, size }
  uploading: '',
  sendKey: null,
  lastBroadcast: null,
  sending: false,
  runInput: {},
  approvalText: null,
  toast: '',
  error: '',
  repliesMode: 'latest', // latest | history
  history: [],
  openBroadcast: null, // id shown in the comparison
  sheet: null, // { kind: 'account', id, data } | { kind: 'forward', name, text } | null
  forwardTo: new Set(),
  push: null, // { on, prefs, preview }
  pushMsg: '',
  brief: null,
  memory: null, // { entries, proposals, invite }
  memDup: {}, // proposalId -> matching active entry (a surfaced duplicate to resolve)
  flowDraft: null, // flow being edited in the editor sheet
  flowError: '',
  briefDraft: null, // brief text being edited (null = untouched)
  briefInvite: null, // brief invite toggle being edited (null = untouched)
  tplDraft: null, // template being edited in the templates sheet { id?, name, body }
  paneId: null, // agent whose chat page is open in the Panes tab
  paneText: '',
  paneSending: false,
  paneTickets: {}, // slotId -> single-use ticket for the preview image
  paneGone: {}, // slotId -> true when the laptop has no preview for it
  paneTimer: null,
  search: '', // replies/history search filter
  outbox: [], // broadcasts composed offline, flushed on reconnect (persisted in localStorage)
  trigDraft: null, // trigger being edited in the editor sheet
  trigError: '',
  activity: null, // recent team activity for the More tab
};
try {
  S.outbox = JSON.parse(localStorage.getItem('mm.outbox') || '[]');
} catch {}

// Open a given tab / run from the address (used by notification taps): /#tab=flows&run=12
function readRoute() {
  const q = new URLSearchParams(location.hash.slice(1));
  if (q.get('tab')) S.tab = q.get('tab');
  if (q.get('run')) S.runId = Number(q.get('run'));
}
readRoute();
window.addEventListener('hashchange', () => {
  readRoute();
  refreshAll();
});

// ---------- tiny DOM helper (text only, never innerHTML) ----------
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    // Through the style API: the page's security policy (rightly) blocks inline style attributes
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
  return el;
}
const ago = (t) => {
  if (!t) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return new Date(t).toLocaleDateString();
};
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now());
const slotById = (id) => S.state?.slots.find((s) => s.id === id);
// The agent's profile picture, or a colored initial when none is set.
const avatarEl = (slot, cls = 'avatar') =>
  slot?.avatar
    ? h('img', { class: cls, src: slot.avatar, alt: '' })
    : h('span', { class: `${cls} avatar-initial c-${slot?.color || 'violet'}` }, (slot?.name || '?').trim().charAt(0).toUpperCase());

// ---------- network ----------
async function api(path, opts = {}) {
  // A hung request must not leave the UI waiting forever: abort after `timeout`
  // (default 15s; uploads pass longer) and treat it like any other unreachable.
  const { timeout = 15000, ...rest } = opts;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  let res;
  try {
    res = await fetch(path, {
      ...rest,
      signal: ctrl.signal,
      headers: { ...(rest.headers || {}), Authorization: `Bearer ${S.token}`, ...(rest.json ? { 'Content-Type': 'application/json' } : {}) },
      body: rest.json ? JSON.stringify(rest.json) : rest.body,
      cache: 'no-store',
    });
  } catch {
    setConn('unreachable');
    throw new Error('unreachable');
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 401) {
    const j = await res.json().catch(() => ({}));
    setConn('revoked', j.error);
    throw new Error('revoked');
  }
  setConn('ok');
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Error ${res.status}`);
  return body;
}

function setConn(c, reason = '') {
  if (S.conn === c && S.revokedReason === reason) return;
  const was = S.conn;
  S.conn = c;
  S.revokedReason = reason;
  if (c === 'ok' && was !== 'ok') {
    connectEvents();
    refreshAll();
    flushOutbox();
  }
  if (c !== 'ok') closeEvents();
  render();
}

// Health: reachable + paired, reachable + revoked (401), or unreachable (Tailscale off, laptop
// asleep, app closed or companion turned off — the phone can't tell those apart).
async function health() {
  if (!S.token) return;
  try {
    await api('/api/health');
  } catch {}
}
setInterval(() => (S.conn === 'unreachable' ? health() : null), 5000);
setInterval(health, 30000);
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && health().then(refreshAll));

// Live updates: a short-lived ticket opens the event stream, so the token never goes in a URL
let es = null;
async function connectEvents() {
  closeEvents();
  if (!S.token || S.conn !== 'ok') return;
  try {
    const { ticket } = await api('/api/events/ticket', { method: 'POST' });
    es = new EventSource(`/api/events?ticket=${encodeURIComponent(ticket)}`);
    es.addEventListener('changed', () => debouncedRefresh());
    es.addEventListener('reply', (e) => {
      const d = JSON.parse(e.data || '{}');
      const name = S.state?.slots.find((s) => s.id === d.slotId)?.name;
      if (name) showToast(`${name} replied`);
      loadReplies();
      debouncedRefresh();
    });
    es.onerror = () => {
      closeEvents();
      setTimeout(() => health().then(() => S.conn === 'ok' && connectEvents()), 3000);
    };
  } catch {}
}
function closeEvents() {
  if (es) es.close();
  es = null;
}

let refreshTimer = null;
function debouncedRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refreshAll, 250);
}
async function refreshAll() {
  if (!S.token || S.conn !== 'ok') return;
  try {
    S.state = await api('/api/state');
    S.lastOk = Date.now();
    S.stale = false;
    if (S.lastBroadcast) S.lastBroadcast = await api(`/api/broadcasts/${S.lastBroadcast.id}`);
    if (S.tab === 'replies' || !S.replies.length) await loadReplies(false);
    if (S.tab === 'replies' && S.repliesMode === 'history') await loadHistory(false);
    if (S.tab === 'flows' || S.state.pendingApprovals) await loadFlows(false);
    if (S.tab === 'more') await loadMore(false);
    if (S.sheet?.kind === 'account') S.sheet.data = await api(`/api/accounts/${S.sheet.id}`);
  } catch {
    // Keep showing the last good state, but say so (see banner()).
    if (S.state) S.stale = true;
  }
  render();
}
async function loadReplies(draw = true) {
  try {
    S.replies = await api('/api/replies');
  } catch {}
  if (draw) render();
}
async function loadHistory(draw = true) {
  try {
    S.history = await api('/api/broadcasts?limit=30');
  } catch {}
  if (draw) render();
}
async function loadMore(draw = true) {
  const [push, brief, memory] = await Promise.allSettled([api('/api/push'), api('/api/brief'), api('/api/memory')]);
  if (push.status === 'fulfilled') S.push = push.value;
  if (brief.status === 'fulfilled') S.brief = brief.value;
  if (memory.status === 'fulfilled') S.memory = memory.value;
  if (!S.flows) await loadFlows(false);
  try {
    S.activity = await api('/api/activity?limit=40');
  } catch {}
  if (draw) render();
}
async function openAccount(id) {
  S.sheet = { kind: 'account', id, data: null };
  render();
  try {
    S.sheet.data = await api(`/api/accounts/${id}`);
  } catch {}
  render();
}

async function loadFlows(draw = true) {
  try {
    S.flows = await api('/api/flows');
    const active = S.flows.activeRuns;
    if (!S.runId && active[0]) S.runId = active[0].runId;
    if (S.runId) S.run = await api(`/api/runs/${S.runId}`);
  } catch {}
  if (draw) render();
}

let toastTimer = null;
function showToast(t) {
  S.toast = t;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ((S.toast = ''), render()), 3000);
  render();
}

// ---------- actions ----------
async function pair(code, label) {
  try {
    const res = await fetch('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, label }) });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error || 'Pairing failed');
    localStorage.setItem(TOKEN_KEY, j.token);
    S.token = j.token;
    history.replaceState(null, '', '/'); // drop the used pairing code from the address bar
    S.error = '';
    S.conn = 'ok';
    connectEvents();
    refreshAll();
  } catch (e) {
    S.error = e.message === 'Failed to fetch' ? 'Can’t reach the laptop. Is Tailscale on?' : e.message;
    render();
  }
}

function forget() {
  localStorage.removeItem(TOKEN_KEY);
  S.token = null;
  closeEvents();
  render();
}

async function uploadFiles(list) {
  for (const f of list) {
    S.uploading = `Uploading ${f.name}…`;
    render();
    try {
      const r = await api('/api/attachments', {
        method: 'POST',
        timeout: 120000,
        body: f,
        headers: { 'Content-Type': f.type || 'application/octet-stream', 'X-Filename': encodeURIComponent(f.name) },
      });
      S.files.push(r);
    } catch (e) {
      if (e.message !== 'unreachable' && e.message !== 'revoked') showToast(`${f.name}: ${e.message}`);
    }
  }
  S.uploading = '';
  render();
}

// ---------- offline outbox: compose anywhere, sends itself on reconnect ----------
function saveOutbox() {
  try {
    localStorage.setItem('mm.outbox', JSON.stringify(S.outbox));
  } catch {}
}
function queueBroadcast({ key, targets, text, attachmentIds }) {
  const names = Object.fromEntries((S.state?.slots || []).map((x) => [x.id, x.name]));
  S.outbox.push({
    key: key || uuid(),
    targets,
    text,
    attachmentIds: attachmentIds || [],
    at: Date.now(),
    names: targets.map((id) => names[id] || 'an account'),
    error: '',
  });
  saveOutbox();
}
let flushing = false;
async function flushOutbox() {
  if (flushing || S.conn !== 'ok') return;
  flushing = true;
  let sent = 0;
  while (S.outbox.length && S.conn === 'ok') {
    const item = S.outbox[0];
    try {
      await api('/api/broadcast', {
        method: 'POST',
        headers: { 'Idempotency-Key': item.key },
        json: { targets: item.targets, text: item.text, attachmentIds: item.attachmentIds },
      });
      S.outbox.shift();
      sent++;
      saveOutbox();
    } catch (e) {
      if (e.message === 'unreachable' || e.message === 'revoked') break;
      item.error = e.message; // e.g. a staged attachment expired — keep it queued, say why
      saveOutbox();
      break;
    }
  }
  flushing = false;
  if (sent) showToast(sent === 1 ? 'Queued message sent' : `${sent} queued messages sent`);
  render();
}
function discardQueued(item) {
  S.outbox = S.outbox.filter((x) => x !== item);
  saveOutbox();
  render();
}

async function send() {
  if (S.sending) return;
  const text = S.text;
  const targets = [...S.targets];
  const attachmentIds = S.files.map((f) => f.attachmentId);
  if (!text.trim() && !attachmentIds.length) return;
  if (S.conn !== 'ok') {
    queueBroadcast({ key: uuid(), targets, text, attachmentIds });
    S.text = '';
    S.files = [];
    S.sendKey = null;
    showToast('Queued — sends when the laptop is back');
    render();
    return;
  }
  S.sending = true;
  S.sendKey = S.sendKey || uuid(); // same key if this exact send is retried
  render();
  try {
    const r = await api('/api/broadcast', {
      method: 'POST',
      headers: { 'Idempotency-Key': S.sendKey },
      json: { targets, text, attachmentIds },
    });
    S.lastBroadcast = await api(`/api/broadcasts/${r.broadcastId}`);
    S.text = '';
    S.files = [];
    S.sendKey = null;
    showToast(`Sent to ${r.targets.length} account${r.targets.length === 1 ? '' : 's'}`);
  } catch (e) {
    if (e.message === 'unreachable') {
      queueBroadcast({ key: S.sendKey, targets, text, attachmentIds });
      S.text = '';
      S.files = [];
      S.sendKey = null;
      showToast('Queued — sends when the laptop is back');
    } else if (e.message !== 'revoked') showToast(e.message);
  }
  S.sending = false;
  render();
}

async function runFlow(f) {
  const key = (S.runInput[`${f.id}:key`] ||= uuid());
  try {
    const r = await api(`/api/flows/${f.id}/run`, { method: 'POST', headers: { 'Idempotency-Key': key }, json: { input: S.runInput[f.id] || '' } });
    S.runInput[f.id] = '';
    delete S.runInput[`${f.id}:key`];
    S.runId = r.runId;
    showToast(`Started “${r.name}”`);
    await loadFlows();
  } catch (e) {
    if (e.message !== 'unreachable' && e.message !== 'revoked') showToast(e.message);
  }
}
async function stopRun(id) {
  try {
    await api(`/api/runs/${id}/stop`, { method: 'POST' });
    showToast('Stopping…');
    await loadFlows();
  } catch (e) {
    if (e.message !== 'unreachable' && e.message !== 'revoked') showToast(e.message);
  }
}
async function decide(id, action) {
  try {
    await api(`/api/runs/${id}/decide`, {
      method: 'POST',
      json: { action, text: action === 'approve' && S.approvalText != null ? S.approvalText : undefined },
    });
    S.approvalText = null;
    await loadFlows();
  } catch (e) {
    if (e.message !== 'unreachable' && e.message !== 'revoked') showToast(e.message);
  }
}

// ---------- Panes tab: live pane mirrors + per-agent chat ----------
function syncPaneTimer() {
  const want = !!S.token && S.tab === 'panes';
  if (want && !S.paneTimer) {
    refreshPaneTickets();
    S.paneTimer = setInterval(refreshPaneTickets, 4000);
  } else if (!want && S.paneTimer) {
    clearInterval(S.paneTimer);
    S.paneTimer = null;
  }
}
async function refreshPaneTickets() {
  try {
    const r = await api('/api/panes/tickets', { method: 'POST' });
    S.paneTickets = r.tickets || {};
    S.paneGone = {};
  } catch {}
  if (S.paneId) await loadHistory(false);
  const typing = ['TEXTAREA', 'INPUT'].includes(document.activeElement?.tagName);
  if (S.tab === 'panes' && !typing) render();
}
function paneImg(slot, cls) {
  const t = S.paneTickets[slot.id];
  if (!t) return h('div', { class: `${cls} pane-none` }, 'Loading preview…');
  return h('img', { class: cls, src: `/api/panes/${slot.id}.jpg?ticket=${t}`, alt: '', onerror: () => ((S.paneGone[slot.id] = true), render()) });
}
function panesView() {
  const slots = S.state?.slots || [];
  if (S.paneId) {
    const slot = slots.find((x) => x.id === S.paneId);
    if (slot) return paneChatView(slot);
    S.paneId = null;
  }
  return h(
    'div',
    { class: 'wrap' },
    h('h2', {}, 'Panes'),
    h('p', { class: 'dim' }, 'Live mirrors of the chats on the laptop. Tap one to open it.'),
    h(
      'div',
      { class: 'pane-grid' },
      slots.map((slot) => {
        const inner = [
          S.paneGone[slot.id] ? h('div', { class: 'pane-img pane-none' }, 'No preview — this pane isn’t open on the laptop') : paneImg(slot, 'pane-img'),
          h(
            'div',
            { class: 'row', style: 'margin-top:8px' },
            avatarEl(slot),
            h('b', { class: 'grow' }, slot.name),
            h('span', { class: `pill ${slot.status}` }, STATUS[slot.status] || slot.status),
          ),
        ];
        if (slot.status === 'asleep')
          return h(
            'div',
            { class: 'card pane-card' },
            inner,
            h('button', { class: 'btn', style: 'margin-top:8px;width:100%', onclick: () => wakePane(slot.id) }, 'Wake'),
          );
        return h('button', { class: 'card pane-card', onclick: () => ((S.paneId = slot.id), loadHistory(), render()) }, inner);
      }),
    ),
  );
}
function paneChatView(slot) {
  const thread = [...S.history].filter((b) => b.targets.some((t) => t.slotId === slot.id)).sort((a, b) => a.createdAt - b.createdAt);
  return h(
    'div',
    { class: 'wrap' },
    h(
      'div',
      { class: 'row' },
      h('button', { class: 'btn ghost', onclick: () => ((S.paneId = null), render()) }, '← Panes'),
      avatarEl(slot, 'avatar avatar-lg'),
      h('b', { class: 'grow' }, slot.name),
      h('span', { class: `pill ${slot.status}` }, STATUS[slot.status] || slot.status),
      slot.status === 'asleep' ? h('button', { class: 'btn', onclick: () => wakePane(slot.id) }, 'Wake') : null,
    ),
    S.paneGone[slot.id] ? h('div', { class: 'pane-img-lg pane-none' }, 'No preview — this pane isn’t open on the laptop') : paneImg(slot, 'pane-img-lg'),
    h('h2', {}, 'Chat'),
    thread.length ? null : h('p', { class: 'dim' }, 'No messages with this agent yet. Send the first one below.'),
    h(
      'div',
      { class: 'thread' },
      thread.flatMap((b) => {
        const t = b.targets.find((x) => x.slotId === slot.id);
        return [
          h('div', { class: 'bub you' }, h('div', { class: 'bub-text' }, b.prompt), h('div', { class: 'bub-at' }, ago(b.createdAt))),
          t?.reply
            ? h('div', { class: 'bub agent' }, h('div', { class: 'bub-text' }, t.reply), h('div', { class: 'bub-at dim' }, ago(t.repliedAt || b.createdAt)))
            : h('div', { class: 'bub agent dim' }, t?.status === 'failed' ? 'That send failed on the laptop.' : 'Waiting for a reply…'),
        ];
      }),
    ),
    h('textarea', {
      'aria-label': `Message ${slot.name}`,
      placeholder: `Message ${slot.name}…`,
      value: S.paneText,
      oninput: (e) => (S.paneText = e.target.value),
      style: 'min-height:64px;margin-top:10px',
    }),
    h(
      'button',
      { class: 'btn big', style: 'margin-top:8px', disabled: S.paneSending, onclick: sendToPane },
      S.paneSending ? 'Sending…' : `Send to ${slot.name}`,
    ),
  );
}
async function sendToPane() {
  const id = S.paneId;
  const text = S.paneText.trim();
  if (!id || !text || S.paneSending) return;
  S.paneSending = true;
  render();
  const key = uuid();
  try {
    await api('/api/broadcast', { method: 'POST', headers: { 'Idempotency-Key': key }, json: { targets: [id], text, attachmentIds: [] } });
    S.paneText = '';
    showToast('Sent');
    await loadHistory(false);
  } catch (e) {
    if (e.message === 'unreachable') {
      queueBroadcast({ key, targets: [id], text, attachmentIds: [] });
      S.paneText = '';
      showToast('Queued — sends when the laptop is back');
    } else if (e.message !== 'revoked') showToast(e.message);
  }
  S.paneSending = false;
  render();
}

// ---------- companion build-out: flow editor, brief editor, triggers, templates ----------
const STEP_TYPES = { ask: 'Ask', loop: 'Draft, critique, revise', split: 'Split the work', roundtable: 'Roundtable' };
// Prompt fields the runner fills from its own defaults when a step leaves them out.
const STEP_PROMPTS = {
  ask: [['prompt', 'Message ({{input}}, {{previous}}, {{replies}}, {{brief}})']],
  loop: [
    ['draftPrompt', 'Draft prompt (default: {{input}})'],
    ['critiquePrompt', 'Critique prompt (uses {{draft}})'],
    ['revisePrompt', 'Revise prompt (uses {{critique}} and {{draft}})'],
  ],
  split: [
    ['planPrompt', 'Plan prompt (uses {{input}} and {{count}})'],
    ['helperPrompt', 'Helper prompt (uses {{part}})'],
    ['combinePrompt', 'Combine prompt (uses {{parts}})'],
  ],
  roundtable: [
    ['openPrompt', 'Opening prompt (uses {{input}})'],
    ['turnPrompt', 'Turn prompt (uses {{discussion}})'],
  ],
};
function newStep(type) {
  return {
    ask: { type, label: '', agents: [], prompt: '{{previous}}' },
    loop: { type, label: '', writer: null, critic: null, maxRounds: 3, stopWord: 'APPROVED' },
    split: { type, label: '', lead: null, helpers: [], maxParts: 8 },
    roundtable: { type, label: '', agents: [], rounds: 2 },
  }[type];
}
const agentSlots = () => (S.state?.slots || []).filter((x) => !x.isBackup);
function agentChips(selected, onToggle) {
  return h(
    'div',
    { class: 'wrapline' },
    agentSlots().map((x) =>
      h(
        'button',
        { class: `chip${selected.includes(x.id) ? ' on' : ''}`, onclick: () => onToggle(x.id), 'aria-pressed': String(selected.includes(x.id)) },
        avatarEl(x),
        x.name,
      ),
    ),
  );
}
function agentSelect(value, onChange, ariaLabel) {
  return h(
    'select',
    { class: 'sel', 'aria-label': ariaLabel, onchange: (e) => onChange(e.target.value || null) },
    h('option', { value: '', selected: !value }, 'Pick an agent…'),
    agentSlots().map((x) => h('option', { value: x.id, selected: x.id === value }, x.name)),
  );
}
// The desktop's "Start from" presets, filled in with this phone's accounts (backup slots left out).
function flowPresets() {
  const a = agentSlots().map((x) => x.id);
  const pick = (i) => a[i % Math.max(1, a.length)] ?? null;
  return [
    {
      key: 'relay',
      name: 'Relay chain',
      blurb: 'Each agent works on the previous one’s output: draft → edit → fact-check → polish.',
      steps: [
        { type: 'ask', label: 'Draft', agents: [pick(0)], prompt: '{{input}}' },
        { type: 'ask', label: 'Edit', agents: [pick(1)], prompt: 'Edit this for clarity and tone. Reply with the full edited version.\n\n{{previous}}' },
        {
          type: 'ask',
          label: 'Fact-check',
          agents: [pick(2)],
          prompt: 'Fact-check this. Fix anything wrong and reply with the corrected version.\n\n{{previous}}',
        },
        { type: 'ask', label: 'Polish', agents: [pick(3)], prompt: 'Give this a final polish. Reply with the finished version only.\n\n{{previous}}' },
      ],
      options: { approval: 'auto', maxMessages: 10 },
    },
    {
      key: 'critique',
      name: 'Draft, critique, revise',
      blurb: 'One agent writes, another critiques, the writer revises — until the critic says APPROVED.',
      steps: [{ type: 'loop', label: 'Critique loop', writer: pick(0), critic: pick(1), maxRounds: 3 }],
      options: { approval: 'auto', maxMessages: 10 },
    },
    {
      key: 'split',
      name: 'Lead and helpers',
      blurb: 'A lead breaks the task into parts, helpers do them at the same time, the lead combines.',
      steps: [{ type: 'split', label: 'Split the work', lead: pick(0), helpers: a.slice(1) }],
      options: { approval: 'auto', maxMessages: 16 },
    },
    {
      key: 'judge',
      name: 'Everyone answers, a judge picks',
      blurb: 'Ask all but one agent, then the judge compares the answers and merges the best parts.',
      steps: [
        { type: 'ask', label: 'Everyone answers', agents: a.slice(0, -1).length ? a.slice(0, -1) : a, prompt: '{{input}}' },
        {
          type: 'ask',
          label: 'Judge',
          agents: [a[a.length - 1] ?? null],
          prompt:
            'Here are several answers to: "{{input}}"\n\n{{replies}}\n\nSay which is best and why, then write one improved answer that combines their strongest parts.',
        },
      ],
      options: { approval: 'auto', maxMessages: 10 },
    },
    {
      key: 'agreement',
      name: 'Agreement check',
      blurb: 'Ask everyone, then have one agent list where the answers agree and where they differ.',
      steps: [
        { type: 'ask', label: 'Everyone answers', agents: a.slice(0, -1).length ? a.slice(0, -1) : a, prompt: '{{input}}' },
        {
          type: 'ask',
          label: 'Compare',
          agents: [a[a.length - 1] ?? null],
          prompt:
            'Compare these answers to "{{input}}". List (1) points they all agree on, (2) where they disagree and who says what, (3) what I should double-check.\n\n{{replies}}',
        },
      ],
      options: { approval: 'auto', maxMessages: 10 },
    },
  ];
}
function openPreset(p) {
  S.flowDraft = JSON.parse(JSON.stringify({ name: p.name, steps: p.steps, options: p.options }));
  S.flowError = '';
  S.sheet = { kind: 'flow' };
  render();
}

function openFlowEditor(f) {
  S.flowDraft = f
    ? JSON.parse(JSON.stringify({ id: f.id, name: f.name, steps: f.steps, options: f.options || {} }))
    : { name: '', steps: [newStep('ask')], options: { approval: 'auto', maxMessages: 20 } };
  S.flowError = '';
  S.sheet = { kind: 'flow' };
  render();
}
function cleanStep(step) {
  const out = { ...step };
  for (const [key] of STEP_PROMPTS[step.type] || []) if (!String(out[key] ?? '').trim()) delete out[key];
  if (!out.label) delete out.label;
  return out;
}
async function saveFlowDraft() {
  const d = S.flowDraft;
  if (!d) return;
  const body = { name: d.name, steps: d.steps.map(cleanStep), options: d.options };
  try {
    if (d.id) await api(`/api/flows/${d.id}`, { method: 'PUT', json: body });
    else await api('/api/flows', { method: 'POST', json: body });
    S.flowDraft = null;
    S.sheet = null;
    showToast('Flow saved');
    await loadFlows();
  } catch (e) {
    S.flowError = e.message;
    render();
  }
}
async function deleteFlowDraft() {
  const d = S.flowDraft;
  if (!d?.id) return;
  try {
    await api(`/api/flows/${d.id}`, { method: 'DELETE' });
    S.flowDraft = null;
    S.sheet = null;
    showToast('Flow deleted');
    await loadFlows();
  } catch (e) {
    S.flowError = e.message;
    render();
  }
}
async function rerun(run) {
  if (!run.flowId) return;
  try {
    const full = await api(`/api/runs/${run.id}`);
    const r = await api(`/api/flows/${run.flowId}/run`, { method: 'POST', json: { input: full.input || '' } });
    S.runId = r.runId;
    showToast(`Started “${r.name}” again`);
    await loadFlows();
  } catch (e) {
    if (e.message !== 'unreachable' && e.message !== 'revoked') showToast(e.message);
  }
}
async function toggleTrigger(t) {
  try {
    await api(`/api/triggers/${t.id}/toggle`, { method: 'POST', json: { enabled: !t.enabled } });
    await loadFlows();
  } catch (e) {
    if (e.message !== 'unreachable' && e.message !== 'revoked') showToast(e.message);
  }
}
async function runTriggerNow(t) {
  try {
    await api(`/api/triggers/${t.id}/run`, { method: 'POST' });
    showToast(`Running ${t.name || 'routine'} now`);
    await loadFlows(false);
  } catch (e) {
    showToast(e.message);
  }
  render();
}

function triggerSummary(t) {
  if (t.kind === 'schedule') return `${daysText(t.days)}${t.time ? ` at ${t.time}` : ''}${t.lastRun ? ` · last ran ${ago(t.lastRun)}` : ''}`;
  const from = t.from === 'any' || !t.from ? 'Any agent' : (S.state?.slots || []).find((x) => x.id === t.from)?.name || 'An agent';
  return `${from} replies${t.contains ? ` containing "${t.contains}"` : ''}${t.lastRun ? ` · last fired ${ago(t.lastRun)}` : ''}`;
}

// ---------- trigger editor (phone parity with the desktop Automations editor) ----------
function openTriggerEditor(t) {
  S.trigDraft = t
    ? {
        id: t.id,
        name: t.name || '',
        kind: t.kind || 'schedule',
        enabled: !!t.enabled,
        time: t.time || '09:00',
        days: [...(t.days || [])],
        from: t.from || 'any',
        contains: t.contains || '',
        action: t.action || 'flow',
        flowId: t.flowId || S.flows?.flows[0]?.id || '',
        to: [...(t.to || [])],
        prompt: t.prompt || '',
        input: t.input || '',
        approval: !!t.approval,
      }
    : {
        name: '',
        kind: 'schedule',
        enabled: true,
        time: '09:00',
        days: [],
        from: 'any',
        contains: '',
        action: 'flow',
        flowId: S.flows?.flows[0]?.id || '',
        to: [],
        prompt: '',
        input: '',
        approval: false,
      };
  S.trigError = '';
  S.sheet = { kind: 'trigger' };
  render();
}
async function saveTrigDraft() {
  const d = S.trigDraft;
  if (!d) return;
  if (!d.name.trim()) {
    S.trigError = 'Give it a name';
    render();
    return;
  }
  const body = { name: d.name.trim(), kind: d.kind, enabled: !!d.enabled, action: d.action, approval: !!d.approval };
  if (d.kind === 'schedule') {
    body.time = d.time;
    body.days = [...d.days];
    body.input = d.input;
  } else {
    body.from = d.from;
    if (d.contains.trim()) body.contains = d.contains.trim();
  }
  if (d.action === 'flow') body.flowId = d.flowId;
  else {
    body.to = [...d.to];
    body.prompt = d.prompt;
  }
  try {
    if (d.id) await api(`/api/triggers/${d.id}`, { method: 'PUT', json: body });
    else await api('/api/triggers', { method: 'POST', json: body });
    S.sheet = null;
    S.trigDraft = null;
    showToast('Trigger saved');
    await loadFlows(false);
  } catch (e) {
    S.trigError = e.message;
  }
  render();
}
async function deleteTrigDraft() {
  const d = S.trigDraft;
  if (!d?.id || !confirm(`Delete the trigger "${d.name}"?`)) return;
  try {
    await api(`/api/triggers/${d.id}`, { method: 'DELETE' });
    S.sheet = null;
    S.trigDraft = null;
    showToast('Trigger deleted');
    await loadFlows(false);
  } catch (e) {
    S.trigError = e.message;
  }
  render();
}
function triggerEditorBody() {
  const d = S.trigDraft;
  if (!d) return [h('p', { class: 'dim' }, 'Loading…')];
  const R = () => render();
  const dayChip = (n) =>
    h(
      'button',
      {
        class: `chip${d.days.includes(n) ? ' on' : ''}`,
        onclick: () => ((d.days = d.days.includes(n) ? d.days.filter((x) => x !== n) : [...d.days, n]), R()),
        'aria-pressed': String(d.days.includes(n)),
      },
      DAY_SHORT[n],
    );
  return [
    h('h1', {}, d.id ? 'Edit trigger' : 'New trigger'),
    h('label', { class: 'fld' }, 'Name'),
    h('input', { type: 'text', value: d.name, placeholder: 'e.g. Morning roll call', oninput: (e) => (d.name = e.target.value) }),
    h('label', { class: 'fld' }, 'Kind'),
    h(
      'select',
      { onchange: (e) => ((d.kind = e.target.value), R()) },
      h('option', { value: 'schedule', selected: d.kind === 'schedule' }, 'Routine — runs at a set time'),
      h('option', { value: 'on_reply', selected: d.kind === 'on_reply' }, 'Reply trigger — runs when an agent replies'),
    ),
    d.kind === 'schedule'
      ? [
          h('label', { class: 'fld' }, 'Time'),
          h('input', { type: 'time', value: d.time, onchange: (e) => (d.time = e.target.value) }),
          h('label', { class: 'fld' }, 'Days (none picked = every day)'),
          h('div', { class: 'wrapline' }, [1, 2, 3, 4, 5, 6, 0].map(dayChip)),
          h('label', { class: 'fld' }, 'Input for the flow / message'),
          h('input', { type: 'text', value: d.input, placeholder: 'e.g. Morning roll call.', oninput: (e) => (d.input = e.target.value) }),
        ]
      : [
          h('label', { class: 'fld' }, 'When this agent replies'),
          h(
            'select',
            { onchange: (e) => ((d.from = e.target.value), R()) },
            h('option', { value: 'any', selected: d.from === 'any' }, 'Any agent'),
            agentSlots().map((x) => h('option', { value: x.id, selected: d.from === x.id }, x.name)),
          ),
          h('label', { class: 'fld' }, 'Only when the reply contains (blank = every reply)'),
          h('input', { type: 'text', value: d.contains, placeholder: 'e.g. FOR REVIEW', oninput: (e) => (d.contains = e.target.value) }),
        ],
    h('label', { class: 'fld' }, 'Then'),
    h(
      'select',
      { onchange: (e) => ((d.action = e.target.value), R()) },
      h('option', { value: 'flow', selected: d.action === 'flow' }, 'Run a flow'),
      h('option', { value: 'prompt', selected: d.action === 'prompt' }, 'Send a message'),
    ),
    d.action === 'flow'
      ? h(
          'select',
          { 'aria-label': 'Flow', onchange: (e) => (d.flowId = e.target.value) },
          (S.flows?.flows || []).map((f) => h('option', { value: f.id, selected: d.flowId === f.id }, f.name)),
        )
      : [
          h('label', { class: 'fld' }, 'Send to'),
          agentChips(d.to, (id) => ((d.to = d.to.includes(id) ? d.to.filter((x) => x !== id) : [...d.to, id]), R())),
          h('label', { class: 'fld' }, 'Message ({{input}} = the reply or the routine input)'),
          h('textarea', { style: 'min-height:70px', value: d.prompt, placeholder: '{{input}}', oninput: (e) => (d.prompt = e.target.value) }),
        ],
    h(
      'label',
      { class: 'row toggle', style: 'margin-top:10px' },
      h('input', { type: 'checkbox', checked: !!d.approval, onchange: (e) => ((d.approval = e.target.checked), R()) }),
      'Ask me before it sends',
    ),
    h(
      'label',
      { class: 'row toggle' },
      h('input', { type: 'checkbox', checked: !!d.enabled, onchange: (e) => ((d.enabled = e.target.checked), R()) }),
      'Enabled',
    ),
    S.trigError ? h('p', { class: 'dim', style: 'color:#f87171' }, S.trigError) : null,
    h('button', { class: 'btn big', style: 'margin-top:12px', onclick: saveTrigDraft }, 'Save trigger'),
    d.id ? h('button', { class: 'btn danger', style: 'margin-top:8px', onclick: deleteTrigDraft }, 'Delete trigger') : null,
  ];
}

// ---------- automation clock helpers (same math as the server's routine check) ----------
const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function daysText(days) {
  if (!days?.length) return 'Daily';
  const key = [...days].sort((a, b) => a - b).join(',');
  if (key === '1,2,3,4,5') return 'Weekdays';
  if (key === '0,6') return 'Weekends';
  if (days.length === 1) return ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'][days[0]];
  return [...days]
    .sort((a, b) => a - b)
    .map((d) => DAY_SHORT[d])
    .join(' ');
}
function nextFire(t, now = new Date()) {
  if (!t.time) return null;
  const [hh, mm] = t.time.split(':').map(Number);
  for (let off = 0; off < 8; off++) {
    const d = new Date(now);
    d.setDate(d.getDate() + off);
    d.setHours(hh, mm, 0, 0);
    if (d <= now) continue;
    if (t.days?.length && !t.days.includes(d.getDay())) continue;
    return d;
  }
  return null;
}
function fmtClock(d, now = new Date()) {
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const day =
    d.toDateString() === now.toDateString()
      ? 'today'
      : d.toDateString() === tomorrow.toDateString()
        ? 'tomorrow'
        : `${DAY_SHORT[d.getDay()]} ${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
  const mins = Math.max(1, Math.round((d - now) / 60000));
  const rel =
    mins < 60 ? `in ${mins} min` : mins < 1440 ? `in ${Math.floor(mins / 60)} h${mins % 60 ? ` ${mins % 60} min` : ''}` : `in ${Math.floor(mins / 1440)} d`;
  return `${day} ${time} · ${rel}`;
}
function clockCard() {
  const triggers = S.flows?.triggers;
  if (!triggers) return h('div', { class: 'card dim' }, 'Loading…');
  if (!triggers.length) return h('div', { class: 'card dim' }, 'No automations yet — create one in Flows.');
  const now = new Date();
  const routines = triggers.filter((t) => t.kind === 'schedule');
  const watchers = triggers.filter((t) => t.kind !== 'schedule');
  const row = (inner) =>
    h(
      'button',
      { class: 'row', style: 'width:100%;text-align:left;background:none;border:none;padding:6px 0', onclick: () => ((S.tab = 'flows'), loadFlows()) },
      inner,
    );
  return h(
    'div',
    { class: 'card', 'data-testid': 'clock' },
    routines.map((t) => {
      const nf = t.enabled ? nextFire(t, now) : null;
      return row([
        h('span', { class: 'grow' }, h('b', {}, t.name || 'Routine'), h('div', { class: 'dim' }, `${daysText(t.days)}${t.time ? ` ${t.time}` : ''}`)),
        h('span', { class: 'dim' }, t.enabled ? (nf ? fmtClock(nf, now) : '') : 'Off'),
      ]);
    }),
    watchers.map((t) =>
      row([
        h('span', { class: 'grow' }, h('b', {}, t.name || 'Reply trigger'), h('div', { class: 'dim' }, triggerSummary(t))),
        h('span', { class: 'dim' }, t.enabled ? h('span', {}, h('span', { style: 'color:#34d399' }, '● '), 'Always watching') : 'Off'),
      ]),
    ),
    h('p', { class: 'dim', style: 'margin:8px 0 0' }, 'Routines fire only while Muse Manager is running on the laptop.'),
  );
}

async function wakePane(id) {
  try {
    await api(`/api/panes/${id}/wake`, { method: 'POST' });
    S.paneGone[id] = false;
    showToast('Waking that pane on the laptop…');
    setTimeout(() => refreshAll(), 900);
  } catch (e) {
    showToast(e.message);
  }
  render();
}

async function saveBrief() {
  const B = S.brief;
  if (!B) return;
  try {
    await api('/api/brief', { method: 'PUT', json: { text: S.briefDraft ?? B.brief, invite: S.briefInvite ?? B.invite } });
    S.briefDraft = null;
    S.briefInvite = null;
    showToast('Brief saved');
    await loadMore();
  } catch (e) {
    if (e.message !== 'unreachable' && e.message !== 'revoked') showToast(e.message);
  }
}
async function saveTplDraft() {
  const d = S.tplDraft;
  if (!d) return;
  try {
    if (d.id) await api(`/api/templates/${d.id}`, { method: 'PUT', json: { name: d.name, body: d.body } });
    else await api('/api/templates', { method: 'POST', json: { name: d.name, body: d.body } });
    S.tplDraft = null;
    showToast('Template saved');
    await refreshAll();
    render();
  } catch (e) {
    if (e.message !== 'unreachable' && e.message !== 'revoked') showToast(e.message);
  }
}
async function deleteTemplate(id) {
  try {
    await api(`/api/templates/${id}`, { method: 'DELETE' });
    if (S.tplDraft?.id === id) S.tplDraft = null;
    showToast('Template deleted');
    await refreshAll();
    render();
  } catch (e) {
    if (e.message !== 'unreachable' && e.message !== 'revoked') showToast(e.message);
  }
}

function copyText(t) {
  const done = () => showToast('Copied');
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(t).then(done, () => fallbackCopy(t));
  else fallbackCopy(t);
}
function fallbackCopy(t) {
  const ta = h('textarea', { style: 'position:fixed;opacity:0' });
  ta.value = t;
  document.body.append(ta);
  ta.select();
  document.execCommand('copy');
  ta.remove();
  showToast('Copied');
}
function useAsPrompt(t) {
  S.text = t;
  S.sheet = null;
  S.tab = 'send';
  render();
}
async function forward() {
  const { name, text } = S.sheet;
  const targets = [...S.forwardTo];
  try {
    const r = await api('/api/broadcast', { method: 'POST', headers: { 'Idempotency-Key': uuid() }, json: { targets, text: `From ${name}:\n\n${text}` } });
    S.lastBroadcast = await api(`/api/broadcasts/${r.broadcastId}`);
    S.sheet = null;
    S.forwardTo = new Set();
    showToast(`Forwarded to ${r.targets.map((t) => t.name).join(', ')}`);
  } catch (e) {
    if (e.message !== 'unreachable' && e.message !== 'revoked') showToast(e.message);
  }
  render();
}
async function reread(broadcastId, slotId) {
  try {
    await api(`/api/broadcasts/${broadcastId}/reread`, { method: 'POST', json: { slotId } });
    showToast('Read again');
    await Promise.all([loadReplies(false), loadHistory(false)]);
  } catch (e) {
    if (e.message !== 'unreachable' && e.message !== 'revoked') showToast(e.message);
  }
  render();
}

// Notifications: needs HTTPS, and on iPhone the app added to the Home Screen (iOS 16.4+)
const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent);
const standalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
function pushSupport() {
  if (!window.isSecureContext || !('serviceWorker' in navigator)) return 'https';
  if (!('PushManager' in window)) return isIos && !standalone ? 'homescreen' : 'unsupported';
  return 'ok';
}
const b64uToBytes = (s) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
async function pushOn(prefs) {
  S.pushMsg = '';
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error('Notifications were not allowed. You can allow them in the phone’s Settings → Notifications.');
    const reg = await navigator.serviceWorker.ready;
    const { publicKey } = await api('/api/push/key');
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(publicKey) });
    await api('/api/push/subscribe', { method: 'POST', json: { subscription: sub.toJSON(), prefs: prefs || S.push?.prefs || {} } });
    S.pushMsg = 'Notifications are on.';
  } catch (e) {
    if (e.message !== 'unreachable' && e.message !== 'revoked') S.pushMsg = e.message;
  }
  await loadMore();
}
async function pushOff() {
  try {
    const reg = await navigator.serviceWorker?.ready;
    const sub = await reg?.pushManager?.getSubscription();
    if (sub) await sub.unsubscribe();
  } catch {}
  try {
    await api('/api/push/subscribe', { method: 'DELETE' });
  } catch {}
  S.pushMsg = 'Notifications are off.';
  await loadMore();
}
async function pushTest() {
  try {
    const r = await api('/api/push/test', { method: 'POST' });
    S.pushMsg = r.ok ? 'Sent. It should arrive in a few seconds.' : `Didn’t send: ${r.error || `push service answered ${r.status}`}`;
  } catch (e) {
    S.pushMsg = e.message;
  }
  render();
}
async function setPushPref(kind, on) {
  const prefs = { ...(S.push?.prefs || {}), [kind]: on };
  if (S.push?.on) await pushOn(prefs);
}
async function decideProposal(id, accept) {
  try {
    await api(`/api/proposals/${id}`, { method: 'POST', json: { accept } });
  } catch {}
  await loadMore();
}
async function decideMemory(id, accept) {
  try {
    const r = await api(`/api/memory/${id}/decide`, { method: 'POST', json: { accept } });
    if (r && r.status === 'duplicate') {
      S.memDup = { ...S.memDup, [id]: r.match };
      render();
      return;
    }
  } catch {}
  delete S.memDup[id];
  await loadMore();
}
async function resolveMemory(id, action, matchId) {
  try {
    await api(`/api/memory/${id}/resolve`, { method: 'POST', json: { action, matchId } });
  } catch {}
  delete S.memDup[id];
  await loadMore();
}

if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('/sw.js').catch(() => {});

// ---------- views ----------
function banner() {
  if (S.conn === 'unreachable')
    return h(
      'div',
      { class: 'banner unreachable', role: 'status', 'data-conn': 'unreachable' },
      'Can’t reach the laptop. Check that Tailscale is on (here and on the laptop), the laptop is awake, and Muse Manager is open. Retrying…',
    );
  if (S.conn === 'revoked')
    return h(
      'div',
      { class: 'banner revoked', role: 'alert', 'data-conn': 'revoked' },
      'This phone’s access was turned off on the desktop. Pair again from Settings → Phone companion.',
      h('button', { onclick: forget }, 'Forget this phone'),
    );
  if (S.stale && S.state)
    return h('div', { class: 'banner stale', role: 'status', 'data-conn': 'stale' }, `Couldn't refresh — showing the last known state from ${ago(S.lastOk)}.`);
  return null;
}

function strip() {
  const st = S.state;
  if (!st) return h('div', { class: 'strip dim' }, 'Loading…');
  return h(
    'div',
    { class: 'strip', 'data-testid': 'strip' },
    st.slots.map((s) =>
      h(
        'button',
        { class: 'chip', title: STATUS[s.status], onclick: () => openAccount(s.id) },
        avatarEl(s),
        s.name,
        h('small', { class: `st-${s.status}` }, STATUS[s.status] || s.status),
      ),
    ),
    h('span', { class: 'chip' }, h('small', {}, `${st.sentToday} sent today`)),
    st.desktopLocked ? h('span', { class: 'chip' }, h('small', {}, '🔒 desktop locked')) : null,
  );
}

function sendView() {
  const st = S.state;
  if (!st) return null;
  const toggle = (id) => {
    S.targets.has(id) ? S.targets.delete(id) : S.targets.add(id);
    localStorage.setItem('mm.targets', JSON.stringify([...S.targets]));
    render();
  };
  const pick = (ids) => {
    S.targets = new Set(ids);
    localStorage.setItem('mm.targets', JSON.stringify(ids));
    render();
  };
  const fileInput = h('input', { type: 'file', multiple: true, hidden: true, onchange: (e) => uploadFiles([...e.target.files]) });
  const b = S.lastBroadcast;
  return h(
    'div',
    { class: 'wrap' },
    h('h2', {}, 'Send to'),
    h(
      'div',
      { class: 'wrapline', 'data-testid': 'targets' },
      st.slots.map((s) =>
        h(
          'button',
          { class: `chip${S.targets.has(s.id) ? ' on' : ''}`, onclick: () => toggle(s.id), 'aria-pressed': String(S.targets.has(s.id)) },
          avatarEl(s),
          s.name,
        ),
      ),
    ),
    h(
      'div',
      { class: 'wrapline', style: 'margin-top:8px' },
      st.teams.map((t) => h('button', { class: 'link', onclick: () => pick(t.slotIds) }, t.name)),
      h('button', { class: 'link', onclick: () => pick(st.slots.filter((s) => s.signedIn && !s.isBackup).map((s) => s.id)) }, 'All signed in'),
      h('button', { class: 'link', onclick: () => pick([]) }, 'None'),
    ),
    h(
      'div',
      { class: 'row', style: 'margin-top:18px;margin-bottom:8px' },
      h('h2', { class: 'grow', style: 'margin:0' }, 'Message'),
      st.templates?.length
        ? h(
            'select',
            {
              class: 'link',
              'aria-label': 'Template',
              onchange: (e) => {
                const t = st.templates.find((x) => x.id === e.target.value);
                if (t) S.text = t.body;
                render();
              },
            },
            h('option', { value: '' }, 'Templates…'),
            st.templates.map((t) => h('option', { value: t.id }, t.name)),
          )
        : null,
      h('button', { class: 'link', onclick: () => ((S.sheet = { kind: 'templates' }), render()) }, 'Manage'),
    ),
    h('textarea', {
      'aria-label': 'Message',
      placeholder: 'One message for every selected account…',
      value: S.text,
      oninput: (e) => ((S.text = e.target.value), updateSendBtn()),
    }),
    S.files.length || S.uploading
      ? h(
          'div',
          { class: 'files' },
          S.files.map((f) =>
            h(
              'span',
              { class: 'file' },
              `📎 ${f.name} `,
              h('button', { 'aria-label': `Remove ${f.name}`, onclick: () => ((S.files = S.files.filter((x) => x !== f)), render()) }, '✕'),
            ),
          ),
          S.uploading ? h('span', { class: 'dim' }, S.uploading) : null,
        )
      : null,
    h(
      'div',
      { class: 'row', style: 'margin-top:10px' },
      fileInput,
      h('button', { class: 'btn ghost', onclick: () => fileInput.click() }, '📎 Attach'),
      h('span', { class: 'grow' }),
      h('button', { class: 'btn', id: 'sendBtn', onclick: send, disabled: true }, S.sending ? 'Sending…' : `Send to ${S.targets.size}`),
    ),
    S.outbox.length
      ? h(
          'div',
          { class: 'card', style: 'margin-top:14px', 'data-testid': 'outbox' },
          h('div', { class: 'row' }, h('b', { class: 'grow' }, `Queued (${S.outbox.length})`), h('span', { class: 'dim' }, 'sends when the laptop is back')),
          S.outbox.map((q) =>
            h(
              'div',
              { class: 'proposal' },
              h('div', { class: 'clamp2' }, q.text || '📎 attachment'),
              q.error ? h('div', { class: 'dim', style: 'color:#f87171' }, q.error) : null,
              h(
                'div',
                { class: 'row dim' },
                h('span', { class: 'grow' }, `to ${q.names.join(', ')} · ${ago(q.at)}`),
                h('button', { class: 'btn ghost', onclick: () => discardQueued(q) }, 'Discard'),
              ),
            ),
          ),
        )
      : null,
    b
      ? h(
          'div',
          { class: 'card result', style: 'margin-top:14px', 'data-testid': 'result' },
          h('div', { class: 'dim' }, `Broadcast #${b.id} · ${ago(b.createdAt)}`),
          b.targets.map((t) =>
            h('div', { class: 'row' }, h('span', { class: 'grow' }, t.name), h('span', { class: `pill ${t.status}` }, t.status.replace('_', ' '))),
          ),
        )
      : null,
  );
}
function updateSendBtn() {
  const btn = document.getElementById('sendBtn');
  if (btn) btn.disabled = S.sending || !S.targets.size || (!S.text.trim() && !S.files.length) || !!S.uploading;
}

function replyActions(name, text, broadcastId, slotId) {
  return h(
    'div',
    { class: 'actions' },
    h('button', { class: 'link', onclick: (e) => (e.stopPropagation(), copyText(text)) }, 'Copy'),
    h('button', { class: 'link', onclick: (e) => (e.stopPropagation(), useAsPrompt(text)) }, 'Use as prompt'),
    h(
      'button',
      { class: 'link', onclick: (e) => (e.stopPropagation(), (S.sheet = { kind: 'forward', name, text }), (S.forwardTo = new Set()), render()) },
      'Forward…',
    ),
    broadcastId ? h('button', { class: 'link', onclick: (e) => (e.stopPropagation(), reread(broadcastId, slotId)) }, 'Re-read') : null,
  );
}

function repliesView() {
  const color = (id) => S.state?.slots.find((s) => s.id === id)?.color || 'violet';

  const seg = h(
    'div',
    { class: 'seg' },
    [
      ['latest', 'Latest'],
      ['history', 'Broadcasts'],
    ].map(([k, l]) =>
      h(
        'button',
        { class: S.repliesMode === k ? 'on' : '', onclick: () => ((S.repliesMode = k), (S.openBroadcast = null), k === 'history' ? loadHistory() : render()) },
        l,
      ),
    ),
  );

  const q = S.search.trim().toLowerCase();
  if (S.repliesMode === 'history') {
    const b = S.history.find((x) => x.id === S.openBroadcast);
    if (b)
      return h(
        'div',
        { class: 'wrap', 'data-testid': 'compare' },
        seg,
        h('button', { class: 'link', onclick: () => ((S.openBroadcast = null), render()) }, '‹ All broadcasts'),
        h(
          'div',
          { class: 'card' },
          h('div', { class: 'text-pre' }, b.prompt),
          b.attachments.length ? h('div', { class: 'dim' }, `📎 ${b.attachments.join(', ')}`) : null,
          h('div', { class: 'dim' }, ago(b.createdAt)),
        ),
        b.targets.map((t) =>
          h(
            'div',
            { class: 'card reply', 'data-slot': t.name },
            h(
              'div',
              { class: 'row' },
              avatarEl(slotById(t.slotId)),
              h('b', { class: 'grow' }, t.name),
              h('span', { class: `pill ${t.status}` }, t.status.replace('_', ' ')),
            ),
            t.reply
              ? h('div', { class: 'text' }, t.reply)
              : h('div', { class: 'dim', style: 'margin-top:6px' }, t.status === 'failed' ? 'Not sent.' : 'No reply yet.'),
            t.reply ? replyActions(t.name, t.reply, b.id, t.slotId) : null,
          ),
        ),
      );
    return h(
      'div',
      { class: 'wrap', 'data-testid': 'history' },
      seg,
      h('input', {
        type: 'search',
        'aria-label': 'Search replies',
        placeholder: 'Search replies and broadcasts…',
        value: S.search,
        oninput: (e) => ((S.search = e.target.value), render()),
        style: 'margin:10px 0',
      }),
      S.history.length ? null : h('p', { class: 'dim' }, 'Broadcasts you send show up here.'),
      S.history
        .filter((x) => !q || `${x.prompt || ''} ${x.targets.map((t) => `${t.name || ''} ${t.reply || ''}`).join(' ')}`.toLowerCase().includes(q))
        .map((x) =>
          h(
            'button',
            { class: 'card', style: 'width:100%;text-align:left', onclick: () => ((S.openBroadcast = x.id), render()) },
            h('div', { class: 'clamp2' }, x.prompt || '(files only)'),
            h(
              'div',
              { class: 'row dim', style: 'margin-top:6px' },
              x.targets.map((t) => h('span', { class: `dot c-${color(t.slotId)}` })),
              h('span', { class: 'grow' }, `${x.targets.filter((t) => t.reply).length}/${x.targets.length} replied`),
              ago(x.createdAt),
            ),
          ),
        ),
    );
  }

  const list = [...S.replies].sort((a, b) => b.at - a.at).filter((r) => !q || `${r.name} ${r.prompt || ''} ${r.reply || ''}`.toLowerCase().includes(q));
  const view = h(
    'div',
    { class: 'wrap', 'data-testid': 'replies' },
    seg,
    h('input', {
      type: 'search',
      'aria-label': 'Search replies',
      placeholder: 'Search replies and broadcasts…',
      value: S.search,
      oninput: (e) => ((S.search = e.target.value), render()),
      style: 'margin:10px 0',
    }),
    list.length ? null : h('p', { class: 'dim' }, q ? 'Nothing matches that search.' : 'Replies captured on the laptop show up here.'),
    list.map((r) => {
      const open = S.expanded.has(r.slotId);
      return h(
        'div',
        {
          class: `card reply${r.at > S.seenReplyAt ? ' new' : ''}`,
          onclick: () => (open ? S.expanded.delete(r.slotId) : S.expanded.add(r.slotId), render()),
          'data-slot': r.name,
        },
        h('div', { class: 'row' }, avatarEl(slotById(r.slotId)), h('b', { class: 'grow' }, r.name), h('span', { class: 'dim' }, ago(r.at))),
        h('div', { class: 'dim', style: 'margin-top:4px' }, `↳ ${r.prompt.slice(0, 120)}`),
        h('div', { class: `text${open ? '' : ' clamp'}` }, r.reply),
        open ? replyActions(r.name, r.reply, r.broadcastId, r.slotId) : null,
      );
    }),
  );
  // Mark as read after showing
  const newest = Math.max(0, ...list.map((r) => r.at));
  if (newest > S.seenReplyAt) setTimeout(() => ((S.seenReplyAt = newest), localStorage.setItem('mm.seenReplyAt', newest)), 1500);
  return view;
}

function moreView() {
  const sup = pushSupport();
  const P = S.push;
  const KINDS = [
    ['replies', 'An agent replies to you'],
    ['approvals', 'A flow needs your OK'],
    ['flows', 'A flow finishes or stops'],
    ['signouts', 'An account gets signed out'],
    ['triggers', 'A trigger fires a flow'],
    ['proposals', 'An agent suggests a brief line'],
  ];
  const B = S.brief;
  return h(
    'div',
    { class: 'wrap', 'data-testid': 'more' },
    h('h2', {}, 'Automation clock'),
    clockCard(),
    h('h2', {}, 'Notifications'),
    h(
      'div',
      { class: 'card' },
      sup === 'https'
        ? h(
            'p',
            { class: 'muted', style: 'margin:0' },
            'Notifications need the secure (https) address. On the laptop: Settings → Phone companion → Use HTTPS, then pair this phone again from the new address.',
          )
        : sup === 'homescreen'
          ? h(
              'p',
              { class: 'muted', style: 'margin:0' },
              'On iPhone, notifications work once this page is on your Home Screen: tap Share → Add to Home Screen, then open it from there.',
            )
          : sup === 'unsupported'
            ? h('p', { class: 'muted', style: 'margin:0' }, 'This browser can’t show web notifications.')
            : P
              ? [
                  h(
                    'div',
                    { class: 'row' },
                    h('span', { class: 'grow' }, P.on ? '🔔 On for this phone' : '🔕 Off'),
                    P.on
                      ? h('button', { class: 'btn ghost', onclick: pushOff }, 'Turn off')
                      : h('button', { class: 'btn', onclick: () => pushOn() }, 'Turn on'),
                  ),
                  P.on
                    ? [
                        KINDS.map(([k, l]) =>
                          h(
                            'label',
                            { class: 'row toggle' },
                            h('input', { type: 'checkbox', checked: P.prefs[k] !== false, onchange: (e) => setPushPref(k, e.target.checked) }),
                            l,
                          ),
                        ),
                        h('button', { class: 'link', onclick: pushTest }, 'Send a test notification'),
                        h(
                          'p',
                          { class: 'dim', style: 'margin:6px 0 0' },
                          P.preview
                            ? 'Notifications include the start of each reply.'
                            : 'Notifications don’t include reply text (change on the laptop: Settings → Phone companion).',
                        ),
                      ]
                    : null,
                ]
              : h('span', { class: 'dim' }, 'Loading…'),
      S.pushMsg ? h('p', { class: 'dim', role: 'status' }, S.pushMsg) : null,
    ),
    h('h2', {}, 'Brief'),
    B
      ? h(
          'div',
          { class: 'card', 'data-testid': 'brief' },
          B.proposals.length
            ? B.proposals.map((p) =>
                h(
                  'div',
                  { class: 'proposal' },
                  h('div', {}, p.text),
                  h(
                    'div',
                    { class: 'row dim' },
                    h('span', { class: 'grow' }, `from ${p.name} · ${ago(p.at)}`),
                    h('button', { class: 'btn', onclick: () => decideProposal(p.id, true) }, 'Add'),
                    h('button', { class: 'btn ghost', onclick: () => decideProposal(p.id, false) }, 'Dismiss'),
                  ),
                ),
              )
            : h('p', { class: 'dim', style: 'margin:0' }, 'No suggestions waiting.'),
          h('label', { class: 'fld' }, 'The brief (sent to agents as {{brief}})'),
          h('textarea', {
            'aria-label': 'Brief text',
            style: 'min-height:120px',
            value: S.briefDraft ?? B.brief,
            oninput: (e) => (S.briefDraft = e.target.value),
          }),
          h(
            'label',
            { class: 'row toggle', style: 'margin-top:8px' },
            h('input', { type: 'checkbox', checked: (S.briefInvite ?? B.invite) !== false, onchange: (e) => ((S.briefInvite = e.target.checked), render()) }),
            'Let agents suggest additions',
          ),
          h('button', { class: 'btn', style: 'margin-top:8px', onclick: saveBrief }, 'Save brief'),
          B.history?.length ? h('h3', { style: 'margin:14px 0 6px' }, 'History') : null,
          (B.history || []).map((hp) =>
            h(
              'div',
              { class: 'proposal' },
              h('div', {}, hp.text),
              h(
                'div',
                { class: 'row dim' },
                h('span', { class: `pill ${hp.status === 'accepted' ? 'done' : 'stopped'}` }, hp.status === 'accepted' ? 'Added' : 'Dismissed'),
                h('span', { class: 'grow' }, `from ${hp.name} · ${ago(hp.at)}`),
              ),
            ),
          ),
        )
      : h('div', { class: 'dim' }, 'Loading…'),
    h('h2', {}, 'Memory'),
    S.memory
      ? h(
          'div',
          { class: 'card', 'data-testid': 'memory' },
          S.memory.proposals.length
            ? S.memory.proposals.map((p) =>
                h(
                  'div',
                  { class: 'proposal' },
                  h('div', {}, `[${p.kind}] ${p.text}`),
                  S.memDup[p.id]
                    ? h(
                        'div',
                        { 'data-testid': 'memory-duplicate' },
                        h('div', { class: 'dim', style: 'margin:4px 0' }, `Close to an existing entry: “${S.memDup[p.id].text}”`),
                        h(
                          'div',
                          { class: 'row' },
                          h('button', { class: 'btn', onclick: () => resolveMemory(p.id, 'replace', S.memDup[p.id].id) }, 'Replace'),
                          h('button', { class: 'btn', onclick: () => resolveMemory(p.id, 'keepBoth') }, 'Keep both'),
                          h('button', { class: 'btn ghost', onclick: () => resolveMemory(p.id, 'discard') }, 'Discard'),
                        ),
                      )
                    : h(
                        'div',
                        { class: 'row dim' },
                        h('span', { class: 'grow' }, `from ${p.name} · ${ago(p.at)}`),
                        h('button', { class: 'btn', onclick: () => decideMemory(p.id, true) }, 'Add'),
                        h('button', { class: 'btn ghost', onclick: () => decideMemory(p.id, false) }, 'Dismiss'),
                      ),
                ),
              )
            : null,
          S.memory.entries.length
            ? S.memory.entries.map((e) =>
                h(
                  'div',
                  { class: 'proposal' },
                  h('div', {}, `${e.pinned ? '📌 ' : ''}[${e.kind}] ${e.text}`),
                  h('div', { class: 'row dim' }, h('span', { class: 'grow' }, `${e.name} · ${ago(e.at)}`)),
                ),
              )
            : h('p', { class: 'dim', style: 'margin:0' }, 'Nothing yet. Approve a suggestion, or add one on the laptop.'),
        )
      : h('div', { class: 'dim' }, 'Loading…'),
    h('h2', {}, 'Templates'),
    h(
      'div',
      { class: 'card' },
      h('p', { class: 'dim', style: 'margin:0 0 8px' }, `${(S.state?.templates || []).length} saved. Use one from the Send tab, or manage them here.`),
      h('button', { class: 'btn', onclick: () => ((S.sheet = { kind: 'templates' }), render()) }, 'Manage templates'),
    ),
    h('h2', {}, 'Activity'),
    h(
      'div',
      { class: 'card', 'data-testid': 'activity' },
      S.activity
        ? S.activity.length
          ? S.activity.map((a) =>
              h(
                'div',
                { class: 'row', style: 'align-items:flex-start;gap:8px' },
                h('span', { class: 'dim', style: 'white-space:nowrap' }, ago(a.at)),
                h('span', {}, `${a.slotName ? `${a.slotName}: ` : ''}${a.detail || a.kind}`),
              ),
            )
          : h('p', { class: 'dim', style: 'margin:0' }, 'Nothing yet.')
        : h('span', { class: 'dim' }, 'Loading…'),
    ),
    h('h2', {}, 'This phone'),
    h(
      'div',
      { class: 'card' },
      h('div', { class: 'row kv' }, h('span', { class: 'grow' }, 'Laptop'), h('span', { class: 'dim' }, location.host)),
      h(
        'div',
        { class: 'row kv' },
        h('span', { class: 'grow' }, 'Connection'),
        h('span', { class: 'dim' }, location.protocol === 'https:' ? 'Encrypted (https + Tailscale)' : 'Encrypted by Tailscale'),
      ),
      h(
        'button',
        { class: 'btn ghost', style: 'margin-top:10px', onclick: () => confirm('Forget this phone? You’ll need to pair again.') && forget() },
        'Forget this phone',
      ),
    ),
  );
}

function promptFields(step) {
  return (STEP_PROMPTS[step.type] || []).flatMap(([key, label]) => [
    h('label', { class: 'fld' }, label),
    h('textarea', {
      'aria-label': label,
      style: 'min-height:64px',
      value: step[key] ?? '',
      placeholder: 'Leave empty for the built-in default',
      oninput: (e) => (step[key] = e.target.value),
    }),
  ]);
}
function stepEditor(step, i) {
  const steps = S.flowDraft.steps;
  const set = (patch) => (Object.assign(step, patch), render());
  const toggleIn = (key) => (id) => set({ [key]: (step[key] || []).includes(id) ? step[key].filter((x) => x !== id) : [...(step[key] || []), id] });
  const move = (dir) => {
    const j = i + dir;
    if (j < 0 || j >= steps.length) return;
    [steps[i], steps[j]] = [steps[j], steps[i]];
    render();
  };
  const fields = [];
  if (step.type === 'ask') {
    fields.push(h('label', { class: 'fld' }, 'Agents'), agentChips(step.agents || [], toggleIn('agents')));
  } else if (step.type === 'loop') {
    fields.push(
      h('label', { class: 'fld' }, 'Writer'),
      agentSelect(step.writer, (v) => set({ writer: v }), 'Writer'),
    );
    fields.push(
      h('label', { class: 'fld' }, 'Critic'),
      agentSelect(step.critic, (v) => set({ critic: v }), 'Critic'),
    );
    fields.push(
      h(
        'div',
        { class: 'row' },
        h(
          'label',
          { class: 'fld grow' },
          'Max rounds',
          h('input', { type: 'number', class: 'num', value: step.maxRounds ?? 3, oninput: (e) => (step.maxRounds = Number(e.target.value)) }),
        ),
        h(
          'label',
          { class: 'fld grow' },
          'Stop word',
          h('input', { type: 'text', value: step.stopWord ?? 'APPROVED', oninput: (e) => (step.stopWord = e.target.value) }),
        ),
      ),
    );
  } else if (step.type === 'split') {
    fields.push(
      h('label', { class: 'fld' }, 'Lead'),
      agentSelect(step.lead, (v) => set({ lead: v }), 'Lead'),
    );
    fields.push(h('label', { class: 'fld' }, 'Helpers'), agentChips(step.helpers || [], toggleIn('helpers')));
    fields.push(
      h(
        'label',
        { class: 'fld' },
        'Max parts',
        h('input', { type: 'number', class: 'num', value: step.maxParts ?? 8, oninput: (e) => (step.maxParts = Number(e.target.value)) }),
      ),
    );
  } else if (step.type === 'roundtable') {
    fields.push(h('label', { class: 'fld' }, 'Agents'), agentChips(step.agents || [], toggleIn('agents')));
    fields.push(
      h(
        'label',
        { class: 'fld' },
        'Rounds',
        h('input', { type: 'number', class: 'num', value: step.rounds ?? 2, oninput: (e) => (step.rounds = Number(e.target.value)) }),
      ),
    );
  }
  fields.push(...promptFields(step));
  return h(
    'div',
    { class: 'card stepcard' },
    h(
      'div',
      { class: 'row' },
      h('input', {
        type: 'text',
        class: 'grow',
        value: step.label ?? '',
        placeholder: STEP_TYPES[step.type],
        'aria-label': 'Step name',
        oninput: (e) => (step.label = e.target.value),
      }),
      h('button', { class: 'btn ghost sm', disabled: i === 0, onclick: () => move(-1), 'aria-label': 'Move step up' }, '↑'),
      h('button', { class: 'btn ghost sm', disabled: i === steps.length - 1, onclick: () => move(1), 'aria-label': 'Move step down' }, '↓'),
      h('button', { class: 'btn ghost sm', onclick: () => (steps.splice(i, 1), render()), 'aria-label': 'Remove step' }, '✕'),
    ),
    h('div', { class: 'dim', style: 'margin-top:2px' }, STEP_TYPES[step.type]),
    fields,
  );
}
function flowEditorBody() {
  const d = S.flowDraft;
  if (!d) return [h('p', { class: 'dim' }, 'Nothing to edit.')];
  return [
    h('h1', {}, d.id ? 'Edit flow' : 'New flow'),
    h('label', { class: 'fld' }, 'Name'),
    h('input', { type: 'text', value: d.name, 'aria-label': 'Flow name', placeholder: 'e.g. Relay chain', oninput: (e) => (d.name = e.target.value) }),
    h(
      'div',
      { class: 'row', style: 'margin-top:4px' },
      h(
        'label',
        { class: 'fld grow' },
        'Approval',
        h(
          'select',
          { class: 'sel', onchange: (e) => (d.options.approval = e.target.value) },
          h('option', { value: 'auto', selected: d.options.approval !== 'each' }, 'Run straight through'),
          h('option', { value: 'each', selected: d.options.approval === 'each' }, 'Ask me at each step'),
        ),
      ),
      h(
        'label',
        { class: 'fld' },
        'Message limit',
        h('input', { type: 'number', class: 'num', value: d.options.maxMessages ?? 20, oninput: (e) => (d.options.maxMessages = Number(e.target.value)) }),
      ),
    ),
    h('h2', {}, 'Steps'),
    d.steps.map((step, i) => stepEditor(step, i)),
    h('label', { class: 'fld' }, 'Add a step'),
    h(
      'div',
      { class: 'wrapline' },
      Object.entries(STEP_TYPES).map(([k, l]) => h('button', { class: 'chip', onclick: () => (d.steps.push(newStep(k)), render()) }, `＋ ${l}`)),
    ),
    S.flowError ? h('p', { class: 'banner revoked', style: 'margin-top:12px' }, S.flowError) : null,
    h('button', { class: 'btn big', style: 'margin-top:14px', onclick: saveFlowDraft }, 'Save flow'),
    d.id ? h('button', { class: 'btn danger', style: 'margin-top:8px', onclick: deleteFlowDraft }, 'Delete this flow') : null,
  ];
}
function templatesBody() {
  const list = S.state?.templates || [];
  const d = S.tplDraft;
  return [
    h('h1', {}, 'Templates'),
    d
      ? [
          h('label', { class: 'fld' }, 'Name'),
          h('input', { type: 'text', value: d.name, 'aria-label': 'Template name', oninput: (e) => (d.name = e.target.value) }),
          h('label', { class: 'fld' }, 'Message'),
          h('textarea', { 'aria-label': 'Template message', value: d.body, oninput: (e) => (d.body = e.target.value) }),
          h(
            'div',
            { class: 'row', style: 'margin-top:10px' },
            h('button', { class: 'btn', onclick: saveTplDraft }, 'Save template'),
            h('button', { class: 'btn ghost', onclick: () => ((S.tplDraft = null), render()) }, 'Cancel'),
          ),
        ]
      : h('button', { class: 'btn', onclick: () => ((S.tplDraft = { name: '', body: '' }), render()) }, '＋ New template'),
    h('h2', {}, 'Saved'),
    list.length ? null : h('p', { class: 'dim' }, 'No templates yet.'),
    list.map((t) =>
      h(
        'div',
        { class: 'card' },
        h('div', { class: 'row' }, h('b', { class: 'grow' }, t.name)),
        h('div', { class: 'dim clamp2' }, t.body),
        h(
          'div',
          { class: 'row', style: 'margin-top:8px' },
          h('button', { class: 'btn sm', onclick: () => ((S.text = t.body), (S.sheet = null), (S.tab = 'send'), render()) }, 'Use'),
          h('button', { class: 'btn ghost sm', onclick: () => ((S.tplDraft = { id: t.id, name: t.name, body: t.body }), render()) }, 'Edit'),
          h('span', { class: 'grow' }),
          h('button', { class: 'btn danger sm', onclick: () => deleteTemplate(t.id) }, 'Delete'),
        ),
      ),
    ),
  ];
}

function sheetView() {
  const sh = S.sheet;
  if (!sh) return null;
  const close = () => ((S.sheet = null), render());
  let body;
  if (sh.kind === 'forward') {
    body = [
      h('h1', {}, `Forward ${sh.name}’s reply`),
      h('div', { class: 'text clamp', style: 'margin:8px 0' }, sh.text),
      h(
        'div',
        { class: 'wrapline' },
        (S.state?.slots || [])
          .filter((s) => s.name !== sh.name)
          .map((s) =>
            h(
              'button',
              {
                class: `chip${S.forwardTo.has(s.id) ? ' on' : ''}`,
                onclick: () => (S.forwardTo.has(s.id) ? S.forwardTo.delete(s.id) : S.forwardTo.add(s.id), render()),
              },
              avatarEl(s),
              s.name,
            ),
          ),
      ),
      h('button', { class: 'btn big', style: 'margin-top:12px', disabled: !S.forwardTo.size, onclick: forward }, `Forward to ${S.forwardTo.size || '…'}`),
    ];
  } else if (sh.kind === 'flow') {
    body = flowEditorBody();
  } else if (sh.kind === 'templates') {
    body = templatesBody();
  } else if (sh.kind === 'trigger') {
    body = triggerEditorBody();
  } else {
    const a = sh.data;
    body = a
      ? [
          h(
            'div',
            { class: 'row', style: 'padding-right:36px' },
            avatarEl(a, 'avatar avatar-lg'),
            h('h1', { class: 'grow' }, a.name),
            h('small', { class: `st-${a.status}` }, STATUS[a.status] || a.status),
          ),
          a.role ? h('p', { class: 'dim' }, `🎭 ${a.role}`) : null,
          a.notes ? h('p', { class: 'dim' }, a.notes) : null,
          h(
            'button',
            {
              class: 'btn big',
              style: 'margin:8px 0',
              onclick: () => (
                (S.targets = new Set([a.id])),
                localStorage.setItem('mm.targets', JSON.stringify([a.id])),
                (S.sheet = null),
                (S.tab = 'send'),
                render()
              ),
            },
            `Send only to ${a.name}`,
          ),
          h('h2', {}, 'Recent'),
          a.history.length ? null : h('p', { class: 'dim' }, 'Nothing yet.'),
          a.history.map((x) =>
            h(
              'div',
              { class: 'card reply' },
              h('div', { class: 'dim clamp2' }, `↳ ${x.prompt}`),
              x.reply ? h('div', { class: 'text clamp' }, x.reply) : h('div', { class: 'dim' }, x.status.replace('_', ' ')),
              x.reply ? replyActions(a.name, x.reply, x.broadcastId, a.id) : null,
            ),
          ),
        ]
      : [h('p', { class: 'dim' }, 'Loading…')];
  }
  return h(
    'div',
    { class: 'sheet-bg', onclick: (e) => e.target === e.currentTarget && close() },
    h('div', { class: 'sheet', role: 'dialog' }, h('button', { class: 'link close', onclick: close, 'aria-label': 'Close' }, '✕'), body),
  );
}

function flowsView() {
  const F = S.flows;
  if (!F) return h('div', { class: 'wrap dim' }, 'Loading…');
  const run = S.run;
  const live = run && F.activeRuns.find((a) => a.runId === run.id);
  return h(
    'div',
    { class: 'wrap' },
    F.activeRuns.length ? h('h2', {}, 'Running now') : null,
    F.activeRuns.map((a) =>
      h(
        'div',
        { class: 'card', 'data-testid': 'active-run' },
        h(
          'div',
          { class: 'row' },
          h('b', { class: 'grow' }, a.name || 'Flow'),
          h('span', { class: `pill ${a.pending ? 'waiting' : 'running'}` }, a.pending ? 'Needs your OK' : 'Running'),
        ),
        h('div', { class: 'dim' }, `${a.messages} of ${a.maxMessages} messages`),
        a.runId !== S.runId ? h('button', { class: 'link', onclick: () => ((S.runId = a.runId), loadFlows()) }, 'Show timeline') : null,
        h('button', { class: 'btn danger big', style: 'margin-top:10px', onclick: () => stopRun(a.runId) }, 'Stop'),
      ),
    ),
    live?.pending
      ? h(
          'div',
          { class: 'card approval', 'data-testid': 'approval' },
          h('div', {}, 'Send this to ', h('b', {}, live.pendingName || 'the next agent'), '?'),
          h('textarea', { 'aria-label': 'Message to approve', value: S.approvalText ?? live.pending.text, oninput: (e) => (S.approvalText = e.target.value) }),
          h(
            'div',
            { class: 'row', style: 'margin-top:8px' },
            h('button', { class: 'btn', onclick: () => decide(run.id, 'approve') }, 'Send'),
            h('button', { class: 'btn ghost', onclick: () => decide(run.id, 'skip') }, 'Skip'),
            h('span', { class: 'grow' }),
            h('button', { class: 'btn danger', onclick: () => decide(run.id, 'stop') }, 'Stop run'),
          ),
        )
      : null,
    run
      ? h(
          'div',
          { class: 'card', 'data-testid': 'run' },
          h('div', { class: 'row' }, h('b', { class: 'grow' }, run.name), h('span', { class: `pill ${run.status}`, 'data-testid': 'run-status' }, run.status)),
          run.reason ? h('div', { class: 'dim' }, run.reason) : null,
          h(
            'ul',
            { class: 'timeline' },
            run.events
              .filter((e) => !['approval', 'started'].includes(e.kind))
              .map((e) =>
                e.kind === 'step'
                  ? h('li', { class: 'step' }, e.text)
                  : h(
                      'li',
                      {},
                      h(
                        'div',
                        {},
                        e.name ? h('b', {}, `${e.name} `) : null,
                        {
                          sent: '→ sent',
                          reply: '← replied',
                          failed: 'failed',
                          no_reply: 'no reply',
                          skipped: 'skipped',
                          note: '',
                          done: 'Done',
                          stopped: 'Stopped',
                          failed_run: '',
                        }[e.kind] ?? e.kind,
                      ),
                      e.text ? h('div', { class: 'ev-text' }, e.text) : null,
                    ),
              ),
          ),
          run.flowId && !['running', 'waiting'].includes(run.status)
            ? h('button', { class: 'btn', style: 'margin-top:8px', onclick: () => rerun(run) }, 'Run again')
            : null,
        )
      : null,
    h('h2', {}, 'Start from'),
    flowPresets().map((p) =>
      h(
        'button',
        { class: 'card', style: 'width:100%;text-align:left', onclick: () => openPreset(p) },
        h('div', { class: 'row' }, h('b', { class: 'grow' }, p.name), h('span', { class: 'dim' }, `${p.steps.length} step${p.steps.length === 1 ? '' : 's'}`)),
        h('div', { class: 'dim', style: 'margin-top:2px' }, p.blurb),
      ),
    ),
    h(
      'div',
      { class: 'row', style: 'margin-top:18px' },
      h('h2', { class: 'grow', style: 'margin:0' }, 'Saved flows'),
      h('button', { class: 'btn', onclick: () => openFlowEditor(null) }, '＋ New flow'),
    ),
    F.flows.length ? null : h('p', { class: 'dim' }, 'No flows yet. Tap New flow to build one here.'),
    F.flows.map((f) =>
      h(
        'div',
        { class: 'card', 'data-flow': f.name },
        h(
          'div',
          { class: 'row' },
          h('b', { class: 'grow' }, f.name),
          h('span', { class: 'dim' }, `${f.steps.length} step${f.steps.length === 1 ? '' : 's'}${f.approval ? ' · asks first' : ''}`),
        ),
        h('textarea', {
          'aria-label': `Input for ${f.name}`,
          placeholder: 'What should it work on? (optional)',
          style: 'min-height:60px;margin-top:8px',
          value: S.runInput[f.id] || '',
          oninput: (e) => (S.runInput[f.id] = e.target.value),
        }),
        h(
          'div',
          { class: 'row', style: 'margin-top:8px' },
          h('button', { class: 'btn', onclick: () => runFlow(f) }, 'Run'),
          h('button', { class: 'btn ghost', onclick: () => openFlowEditor(f) }, 'Edit'),
        ),
      ),
    ),
    F.recentRuns.length ? h('h2', {}, 'Recent runs') : null,
    F.recentRuns.map((r) =>
      h(
        'button',
        { class: 'card row', style: 'width:100%;text-align:left', onclick: () => ((S.runId = r.id), loadFlows()) },
        h('span', { class: 'grow' }, r.name),
        h('span', { class: `pill ${r.status}` }, r.status),
        h('span', { class: 'dim' }, ago(r.startedAt)),
      ),
    ),
    h(
      'div',
      { class: 'row', style: 'margin-top:18px' },
      h('h2', { class: 'grow', style: 'margin:0' }, 'Triggers'),
      h('button', { class: 'btn', onclick: () => openTriggerEditor(null) }, '＋ New trigger'),
    ),
    (F.triggers || []).length ? null : h('p', { class: 'dim' }, 'No triggers yet.'),
    (F.triggers || []).map((t) =>
      h(
        'div',
        { class: 'card' },
        h(
          'div',
          { class: 'row' },
          h('b', { class: 'grow' }, t.name || (t.kind === 'schedule' ? 'Scheduled run' : 'Reply trigger')),
          h(
            'button',
            { class: `chip${t.enabled ? ' on' : ''}`, onclick: () => toggleTrigger(t), 'aria-pressed': String(!!t.enabled) },
            t.enabled ? 'On' : 'Off',
          ),
        ),
        h('div', { class: 'dim' }, triggerSummary(t)),
        h(
          'div',
          { class: 'row', style: 'margin-top:6px' },
          t.kind === 'schedule' ? h('button', { class: 'link', onclick: () => runTriggerNow(t) }, 'Run now') : null,
          h('button', { class: 'link', onclick: () => openTriggerEditor(t) }, 'Edit'),
        ),
      ),
    ),
  );
}

function pairView(code) {
  const label = h('input', { type: 'text', value: /iPhone/.test(navigator.userAgent) ? 'iPhone' : 'Phone', 'aria-label': 'Name this phone' });
  return h(
    'div',
    { class: 'center' },
    h('img', { src: '/icon.png', alt: '' }),
    h('h1', { style: 'margin-top:12px' }, 'Pair with Muse Manager'),
    h('p', { class: 'muted' }, 'Name this phone so you can recognise it on the desktop.'),
    label,
    S.error ? h('p', { class: 'banner revoked' }, S.error) : null,
    h('button', { class: 'btn big', style: 'margin-top:12px', onclick: () => pair(code, label.value) }, 'Pair this phone'),
  );
}

function unpairedView() {
  return h(
    'div',
    { class: 'center' },
    h('img', { src: '/icon.png', alt: '' }),
    h('h1', { style: 'margin-top:12px' }, 'Not paired yet'),
    h('p', { class: 'muted' }, 'On the laptop, open Muse Manager → Settings → Phone companion → Pair a phone, then scan the code with this phone’s camera.'),
  );
}

function render() {
  syncPaneTimer();
  const pairCode = new URLSearchParams(location.hash.slice(1)).get('pair');
  let main;
  if (pairCode && !S.token) main = pairView(pairCode);
  else if (!S.token) main = unpairedView();
  else {
    const pending = S.state?.pendingApprovals > 0;
    main = h(
      'div',
      {},
      banner(),
      strip(),
      S.tab === 'send' ? sendView() : S.tab === 'replies' ? repliesView() : S.tab === 'panes' ? panesView() : S.tab === 'more' ? moreView() : flowsView(),
      h(
        'nav',
        { class: 'tabs' },
        [
          ['send', 'Send'],
          ['replies', 'Replies'],
          ['flows', 'Flows'],
          ['panes', 'Panes'],
          ['more', 'More'],
        ].map(([k, l]) =>
          h(
            'button',
            {
              class: S.tab === k ? 'on' : '',
              onclick: () => (
                (S.tab = k),
                k === 'replies'
                  ? S.repliesMode === 'history'
                    ? loadHistory()
                    : loadReplies()
                  : k === 'flows'
                    ? loadFlows()
                    : k === 'more'
                      ? loadMore()
                      : render()
              ),
            },
            l,
            k === 'send' && S.outbox.length ? h('span', { class: 'badge', style: 'background:#f59e0b', 'aria-label': 'messages queued' }) : null,
            k === 'flows' && pending ? h('span', { class: 'badge', 'aria-label': 'needs your OK' }) : null,
            k === 'replies' && S.replies.some((r) => r.at > S.seenReplyAt) && S.tab !== 'replies'
              ? h('span', { class: 'badge', style: 'background:#a78bfa' })
              : null,
            k === 'more' && (S.state?.proposals || S.state?.memoryProposals)
              ? h('span', { class: 'badge', style: 'background:#a78bfa', 'aria-label': 'suggestions waiting' })
              : null,
          ),
        ),
      ),
      sheetView(),
      S.toast ? h('div', { class: 'toast', role: 'status' }, S.toast) : null,
    );
  }
  // keep focus/cursor in the message box across re-renders
  const active = document.activeElement;
  const focusLabel = active?.getAttribute?.('aria-label');
  const sel = focusLabel && active.selectionStart != null ? [active.selectionStart, active.selectionEnd] : null;
  $app.replaceChildren(main);
  if (focusLabel) {
    const again = $app.querySelector(`[aria-label="${CSS.escape(focusLabel)}"]`);
    if (again) {
      again.focus();
      if (sel && again.setSelectionRange) again.setSelectionRange(...sel);
    }
  }
  updateSendBtn();
}

render();
if (S.token) {
  health().then(() => {
    if (S.conn === 'ok') {
      connectEvents();
      refreshAll();
    }
  });
}
