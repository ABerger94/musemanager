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
};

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

// ---------- network ----------
async function api(path, opts = {}) {
  let res;
  try {
    res = await fetch(path, {
      ...opts,
      headers: { ...(opts.headers || {}), Authorization: `Bearer ${S.token}`, ...(opts.json ? { 'Content-Type': 'application/json' } : {}) },
      body: opts.json ? JSON.stringify(opts.json) : opts.body,
      cache: 'no-store',
    });
  } catch {
    setConn('unreachable');
    throw new Error('unreachable');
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
    if (S.lastBroadcast) S.lastBroadcast = await api(`/api/broadcasts/${S.lastBroadcast.id}`);
    if (S.tab === 'replies' || !S.replies.length) await loadReplies(false);
    if (S.tab === 'replies' && S.repliesMode === 'history') await loadHistory(false);
    if (S.tab === 'flows' || S.state.pendingApprovals) await loadFlows(false);
    if (S.tab === 'more') await loadMore(false);
    if (S.sheet?.kind === 'account') S.sheet.data = await api(`/api/accounts/${S.sheet.id}`);
  } catch {}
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
  try {
    [S.push, S.brief] = await Promise.all([api('/api/push'), api('/api/brief')]);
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

async function send() {
  if (S.sending) return;
  S.sending = true;
  S.sendKey = S.sendKey || uuid(); // same key if this exact send is retried
  render();
  try {
    const r = await api('/api/broadcast', {
      method: 'POST',
      headers: { 'Idempotency-Key': S.sendKey },
      json: { targets: [...S.targets], text: S.text, attachmentIds: S.files.map((f) => f.attachmentId) },
    });
    S.lastBroadcast = await api(`/api/broadcasts/${r.broadcastId}`);
    S.text = '';
    S.files = [];
    S.sendKey = null;
    showToast(`Sent to ${r.targets.length} account${r.targets.length === 1 ? '' : 's'}`);
  } catch (e) {
    if (e.message !== 'unreachable' && e.message !== 'revoked') showToast(e.message);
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
        h('span', { class: `dot c-${s.color}` }),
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
          h('span', { class: `dot c-${s.color}` }),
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
              h('span', { class: `dot c-${color(t.slotId)}` }),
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
      S.history.length ? null : h('p', { class: 'dim' }, 'Broadcasts you send show up here.'),
      S.history.map((x) =>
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

  const list = [...S.replies].sort((a, b) => b.at - a.at);
  const view = h(
    'div',
    { class: 'wrap', 'data-testid': 'replies' },
    seg,
    list.length ? null : h('p', { class: 'dim' }, 'Replies captured on the laptop show up here.'),
    list.map((r) => {
      const open = S.expanded.has(r.slotId);
      return h(
        'div',
        {
          class: `card reply${r.at > S.seenReplyAt ? ' new' : ''}`,
          onclick: () => (open ? S.expanded.delete(r.slotId) : S.expanded.add(r.slotId), render()),
          'data-slot': r.name,
        },
        h('div', { class: 'row' }, h('span', { class: `dot c-${color(r.slotId)}` }), h('b', { class: 'grow' }, r.name), h('span', { class: 'dim' }, ago(r.at))),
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
  ];
  const B = S.brief;
  return h(
    'div',
    { class: 'wrap', 'data-testid': 'more' },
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
          B.brief ? h('details', {}, h('summary', { class: 'dim' }, 'Show the brief'), h('div', { class: 'text-pre' }, B.brief)) : null,
        )
      : h('div', { class: 'dim' }, 'Loading…'),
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
              h('span', { class: `dot c-${s.color}` }),
              s.name,
            ),
          ),
      ),
      h('button', { class: 'btn big', style: 'margin-top:12px', disabled: !S.forwardTo.size, onclick: forward }, `Forward to ${S.forwardTo.size || '…'}`),
    ];
  } else {
    const a = sh.data;
    body = a
      ? [
          h(
            'div',
            { class: 'row', style: 'padding-right:36px' },
            h('span', { class: `dot c-${a.color}` }),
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
        )
      : null,
    h('h2', {}, 'Saved flows'),
    F.flows.length ? null : h('p', { class: 'dim' }, 'Save a flow in the desktop app’s Flows tab to run it from here.'),
    F.flows.map((f) =>
      h(
        'div',
        { class: 'card', 'data-flow': f.name },
        h(
          'div',
          { class: 'row' },
          h('b', { class: 'grow' }, f.name),
          h('span', { class: 'dim' }, `${f.steps} step${f.steps === 1 ? '' : 's'}${f.approval ? ' · asks first' : ''}`),
        ),
        h('textarea', {
          'aria-label': `Input for ${f.name}`,
          placeholder: 'What should it work on? (optional)',
          style: 'min-height:60px;margin-top:8px',
          value: S.runInput[f.id] || '',
          oninput: (e) => (S.runInput[f.id] = e.target.value),
        }),
        h('button', { class: 'btn', style: 'margin-top:8px', onclick: () => runFlow(f) }, 'Run'),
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
      S.tab === 'send' ? sendView() : S.tab === 'replies' ? repliesView() : S.tab === 'more' ? moreView() : flowsView(),
      h(
        'nav',
        { class: 'tabs' },
        [
          ['send', 'Send'],
          ['replies', 'Replies'],
          ['flows', 'Flows'],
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
            k === 'flows' && pending ? h('span', { class: 'badge', 'aria-label': 'needs your OK' }) : null,
            k === 'replies' && S.replies.some((r) => r.at > S.seenReplyAt) && S.tab !== 'replies'
              ? h('span', { class: 'badge', style: 'background:#a78bfa' })
              : null,
            k === 'more' && S.state?.proposals ? h('span', { class: 'badge', style: 'background:#a78bfa', 'aria-label': 'brief suggestions waiting' }) : null,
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
