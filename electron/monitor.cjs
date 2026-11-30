// Watches each running Muse pane to know what every agent is doing:
//   working   – Muse is generating (a Stop button is showing, or a new reply is still growing)
//   ready     – a new reply arrived that you haven't looked at yet ("waiting for you")
//   idle      – signed in, nothing happening
//   error     – the last broadcast to it failed
//   signed_out
// It also captures each reply's text so broadcasts can be compared side by side.
// Works from page structure, so it may need the reply / busy selectors in Settings for a given site.

const ASSISTANT_GUESS = [
  '[data-message-author-role="assistant"]',
  '[data-hatch-assistant-message-body]',
  '[data-role="assistant"]',
  '[data-author="assistant"]',
  '[data-testid*="assistant" i]',
  '[class*="assistant-message" i]',
  '[class*="assistantMessage" i]',
  '[class*="bot-message" i]',
].join(',');

// Known chat sites other than Muse, used when no reply / busy selector is set for the account
// or in Settings. Best effort: sites change their pages, and these can't be checked without
// signing in, so any account can override them (Edit → This account's page).
const SITE_PROFILES = [
  // Muse's own site (Hatch UI). Without this, muse.ai accounts fall back to "after-prompt", which
  // can't catch a reply an agent writes on its own — so spontaneous hand-offs (@mentions), triggers
  // and reply history silently miss. The reply node carries data-hatch-assistant-message-body.
  { host: '(^|\\.)muse\\.ai$', reply: '[data-hatch-assistant-message-body]', busy: '' },
  { host: '(^|\\.)claude\\.ai$', reply: '.font-claude-response, .font-claude-message, [data-testid="assistant-message"]', busy: '[data-is-streaming="true"]' },
  { host: '(^|\\.)(chatgpt\\.com|chat\\.openai\\.com)$', reply: '[data-message-author-role="assistant"]', busy: 'button[data-testid="stop-button"]' },
];

// Runs INSIDE the chat page (passed as real code, then called with its options).
// Returns { busy, method, count, reply } or { error }.
function pageProbe(o) {
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  };
  const all = (sel) => {
    try {
      return [...document.querySelectorAll(sel)].filter(vis);
    } catch {
      return null;
    }
  };
  // Text people would read: no icon-font glyphs (private-use characters), no zero-width marks,
  // no lines that are only a timestamp like "just now" or "2 minutes ago".
  const clean = (t) =>
    String(t || '')
      .replace(/[\uE000-\uF8FF\u200B-\u200D\uFEFF]|[\uDB80-\uDBFF][\uDC00-\uDFFF]/g, '')
      .split('\n')
      .map((l) => l.replace(/\s+$/, ''))
      .filter((l) => l.trim() && !/^\s*(just now|now|\d+\s*(s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?)\s*ago|edited)\s*$/i.test(l))
      .join('\n')
      .trim();

  // Reply text as Markdown, so structure survives when it's passed to another agent:
  // numbered and bulleted lists (with their numbers), headings, code blocks, quotes, tables,
  // bold/italic, links. (innerText drops list numbers and bullets.)
  // range = { after, before }: only convert what lies between your prompt and the chat box.
  const SKIP =
    'script,style,svg,button,textarea,input,select,label,time,nav,header,footer,noscript,[role="button"],[role="toolbar"],[role="menu"],[role="tooltip"],[role="status"],[aria-hidden="true"],[contenteditable="true"],[contenteditable=""]';
  const PUA = /[\uE000-\uF8FF\u200B-\u200D\uFEFF]|[\uDB80-\uDBFF][\uDC00-\uDFFF]/g;
  function toMarkdown(root, range) {
    const A = range?.after;
    const C = range?.before;
    const where = (n) => {
      if (A) {
        if (n === A || A.contains(n)) return 'skip';
        if (n.contains?.(A)) return 'partial';
        if (!(A.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING)) return 'skip';
      }
      if (C) {
        if (n === C || C.contains(n)) return 'skip';
        if (n.contains?.(C)) return 'partial';
        if (C.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING) return 'skip';
      }
      return 'full';
    };
    const block = (t) => (t.trim() ? `\n\n${t.trim()}\n\n` : '');
    const kids = (el) => [...el.childNodes].map(walk).join('');
    const indent = (text, pad) =>
      text
        .split('\n')
        .map((l, i) => (i && l ? pad + l : l))
        .join('\n');
    function walk(n) {
      if (range && where(n) === 'skip') return '';
      if (n.nodeType === 3) {
        const t = n.textContent.replace(PUA, '');
        // Respect pages that keep line breaks through CSS (white-space: pre-wrap / pre-line / pre)
        const ws = n.parentElement ? getComputedStyle(n.parentElement).whiteSpace : 'normal';
        if (/^(pre|pre-wrap|break-spaces)$/.test(ws)) return t;
        if (ws === 'pre-line') return t.replace(/[ \t]+/g, ' ');
        return t.replace(/\s+/g, ' ');
      }
      if (n.nodeType !== 1) return '';
      const el = n;
      const tag = el.tagName;
      if (tag === 'BR') return '\n';
      if (el.matches(SKIP)) return '';
      if (tag !== 'DETAILS' && el.getClientRects().length === 0 && getComputedStyle(el).display !== 'contents') return '';
      if (/^H[1-6]$/.test(tag)) return block(`${'#'.repeat(Number(tag[1]))} ${kids(el).trim()}`);
      if (tag === 'HR') return block('---');
      if (tag === 'PRE') {
        const code = el.querySelector('code') || el;
        const lang = ((code.className || '').match(/language-([\w+#.-]+)/) || [])[1] || '';
        return block('```' + lang + '\n' + code.textContent.replace(/\n$/, '') + '\n```');
      }
      if (tag === 'UL' || tag === 'OL') {
        const start = tag === 'OL' ? Number(el.getAttribute('start')) || 1 : 0;
        const items = [...el.children].filter((li) => li.tagName === 'LI' && (!range || where(li) !== 'skip'));
        const lines = items.map((li, i) => {
          const marker = tag === 'OL' ? `${start + i}. ` : '- ';
          // A tight list: no blank (or whitespace-only) lines inside an item
          const body = kids(li)
            .split('\n')
            .filter((l) => l.trim())
            .join('\n')
            .trim();
          return marker + indent(body, ' '.repeat(marker.length));
        });
        return block(lines.join('\n'));
      }
      if (tag === 'BLOCKQUOTE')
        return block(
          kids(el)
            .trim()
            .replace(/\n{2,}/g, '\n\n')
            .split('\n')
            .map((l) => `> ${l}`.trimEnd())
            .join('\n'),
        );
      if (tag === 'TABLE') {
        const rows = [...el.querySelectorAll('tr')].map((tr) => [...tr.children].map((c) => kids(c).replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()));
        if (!rows.length) return '';
        const w = Math.max(...rows.map((r) => r.length));
        const line = (r) => `| ${Array.from({ length: w }, (_, i) => r[i] ?? '').join(' | ')} |`;
        return block([line(rows[0]), `| ${Array(w).fill('---').join(' | ')} |`, ...rows.slice(1).map(line)].join('\n'));
      }
      if (tag === 'CODE') return '`' + el.textContent + '`';
      if (tag === 'STRONG' || tag === 'B') {
        const t = kids(el).trim();
        return t ? `**${t}**` : '';
      }
      if (tag === 'EM' || tag === 'I') {
        const t = kids(el).trim();
        return t ? `*${t}*` : '';
      }
      if (tag === 'DEL' || tag === 'S') {
        const t = kids(el).trim();
        return t ? `~~${t}~~` : '';
      }
      if (tag === 'A') {
        const t = kids(el).trim();
        const href = el.getAttribute('href') || '';
        return /^https?:/i.test(href) && t && t !== href ? `[${t}](${href})` : t;
      }
      if (tag === 'IMG') return el.alt ? `[image: ${el.alt}]` : '';
      if (/^(P|DIV|SECTION|ARTICLE|MAIN|ASIDE|FIGURE|FIGCAPTION|DETAILS|SUMMARY|DL|DT|DD|LI|UL)$/.test(tag)) return block(kids(el));
      return kids(el);
    }
    // Keep blank lines (they separate Markdown blocks); drop timestamp-only lines like "just now"
    return walk(root)
      .split('\n')
      .map((l) => l.replace(/[ \t]+$/, ''))
      .filter((l) => !/^\s*(just now|now|\d+\s*(s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?)\s*ago|edited)\s*$/i.test(l))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  const site = o.sites.find((p) => new RegExp(p.host).test(location.hostname));
  const busySel = o.busySelector || site?.busy || '';
  let busy;
  if (busySel) busy = (all(busySel) || []).length > 0 || document.querySelectorAll(busySel).length > 0;
  else
    busy = [...document.querySelectorAll('button,[role="button"]')].some((b) => {
      if (!vis(b) || b.disabled) return false;
      const label = (b.getAttribute('aria-label') || b.title || b.innerText || '').trim();
      return /^stop\b|stop (generating|responding|streaming)|cancel (generation|response)/i.test(label);
    });

  const replySel = o.replySelector || site?.reply || '';
  const els = o.countOnly ? [] : all(replySel || o.guess);
  if (o.replySelector && els === null) return { error: 'bad-reply-selector', busy };
  if (els && els.length)
    return { busy, method: o.replySelector ? 'selector' : site ? 'site' : 'auto', count: els.length, reply: toMarkdown(els[els.length - 1]).slice(0, 50000) };
  if (o.prompt) {
    // Fallback: find the bubble that holds exactly your prompt, and take the readable text after it,
    // skipping toolbars, buttons, hidden bits and timestamps.
    const norm = (t) => (t || '').trim().replace(/\s+/g, ' ');
    const want = norm(o.prompt);
    // The site may render your own message as Markdown too (list markers, bold...): match either way
    const plain = norm(o.prompt.replace(/^\s*(?:[-*+]|\d+[.)]|#{1,6}|>)\s+/gm, '').replace(/[*_`~]/g, ''));
    const candidates = [...document.querySelectorAll('body *')].filter(
      (el) => vis(el) && !el.matches('textarea,[contenteditable],input') && !el.closest('textarea,[contenteditable]'),
    );
    const exact = candidates.filter((el) => {
      const t = norm(el.innerText);
      return t === want || t === plain;
    });
    // Sites may show your message a little differently (a name or time stamp beside it, trimmed
    // whitespace, attachments): then take the smallest element that contains its first words.
    let anchor = exact[exact.length - 1];
    // Places on the page that contain your message's first words. A reply may quote your message,
    // so it can match too: the turn remembers how many there were before sending (anchorIndex),
    // and your message is the first new one.
    const head = (plain || want).slice(0, 60);
    const loose =
      head.length >= 8
        ? candidates.filter((el) => {
            const t = norm(el.innerText);
            return t.includes(head) && t.length <= Math.max(want.length, plain.length) * 1.5 + 80;
          })
        : [];
    const leaves = loose.filter((el) => !loose.some((o) => o !== el && el.contains(o)));
    if (o.countOnly) return { busy, method: null, count: 0, reply: '', anchors: exact.length ? -1 : leaves.length };
    if (!anchor) anchor = leaves[o.anchorIndex ?? 0];
    if (anchor) {
      // The reply sits between your prompt and the chat box; what comes after the chat box is
      // the page's own interface (model pickers, disclaimers, attach buttons...).
      const composer = [...document.querySelectorAll('textarea,[contenteditable="true"],[contenteditable=""],[role="textbox"]')]
        .filter(vis)
        .sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom)[0];
      return { busy, method: 'after-prompt', count: 0, reply: toMarkdown(document.body, { after: anchor, before: composer }).slice(0, 50000) };
    }
  }
  return { busy, method: null, count: 0, reply: '' };
}

// Runs INSIDE the page for "Check capture": repeated, message-like elements make good reply
// selectors. Returns each with how many there are and the start of the last one's text.
function pageHints() {
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  };
  const composer = [...document.querySelectorAll('textarea,[contenteditable="true"],[contenteditable=""],[role="textbox"]')]
    .filter(vis)
    .sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom)[0];
  const esc = (c) => (window.CSS && CSS.escape ? CSS.escape(c) : c);
  const roleWord = /^(user|assistant|bot|ai|model|human|agent|system)$/i;
  const sig = (el) => {
    const cls = [...el.classList].filter((c) => !/\d{3,}|^css-|^sc-|^jsx-|^_|^[a-z]{1,2}\d/i.test(c)).slice(0, 2);
    const data = [...el.attributes]
      .filter((a) => a.name.startsWith('data-') && !a.name.startsWith('data-mm'))
      .slice(0, 2)
      .map((a) => (roleWord.test(a.value) ? `[${a.name}="${a.value}"]` : `[${a.name}]`));
    const role = el.getAttribute('role') && !/^(button|presentation|none|img)$/.test(el.getAttribute('role')) ? `[role="${el.getAttribute('role')}"]` : '';
    return el.tagName.toLowerCase() + cls.map((c) => `.${esc(c)}`).join('') + data.join('') + role;
  };
  const groups = new Map();
  for (const el of document.querySelectorAll('body *')) {
    if (!vis(el) || el.closest('nav,header,footer,textarea,[contenteditable],button,[role="button"]')) continue;
    if (composer && (el.contains(composer) || composer.contains(el))) continue;
    const t = (el.innerText || '').trim();
    if (t.length < 15 || t.length > 30000) continue;
    const k = sig(el);
    if (k === el.tagName.toLowerCase()) continue; // a bare tag is too vague to be useful
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(el);
  }
  const out = [];
  for (const [selector, els] of groups) {
    const top = els.filter((e) => !els.some((o) => o !== e && o.contains(e)));
    // Repeated parts are likely messages; a single one only if its name says so (a new chat has one reply)
    if (top.length < 2 && !/message|msg|response|answer|assistant|bot|reply|turn|chat|model/i.test(selector)) continue;
    try {
      document.querySelector(selector);
    } catch {
      continue;
    }
    const last = top[top.length - 1];
    out.push({
      selector,
      count: top.length,
      bottom: Math.round(last.getBoundingClientRect().bottom),
      sample: last.innerText.trim().replace(/\s+/g, ' ').slice(0, 140),
    });
  }
  out.sort((a, b) => b.bottom - a.bottom || b.count - a.count);
  // Where a file could be attached (for sharing a document via the shelf/broadcast). attach.cjs tries
  // a hidden <input type=file>, then an attach/upload button, then drag-drop — so either control means
  // uploads work here without a custom selector.
  const fileInputs = [...document.querySelectorAll('input[type=file]')].filter((i) => !i.disabled).length;
  const attachRe = /attach|upload|add (a )?(file|photo|image|document)|paperclip|insert (file|image)/i;
  const visEl = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const btn = [...document.querySelectorAll('button,[role="button"],label')].find(
    (b) =>
      visEl(b) && !b.disabled && attachRe.test([b.getAttribute('aria-label'), b.title, b.getAttribute('data-testid'), b.innerText].filter(Boolean).join(' ')),
  );
  const attach = { fileInputs, button: btn ? (btn.getAttribute('aria-label') || btn.title || btn.innerText || 'button').trim().slice(0, 40) : null };
  return { page: location.host + location.pathname, title: document.title, chatBox: composer ? sig(composer) : null, attach, candidates: out.slice(0, 8) };
}

const hintsScript = () => `(${pageHints.toString()})()`;

function probeScript({ replySelector, busySelector, prompt, anchorIndex, countOnly = false }) {
  const opts = {
    replySelector: replySelector || '',
    busySelector: busySelector || '',
    prompt: prompt || '',
    anchorIndex,
    countOnly,
    guess: ASSISTANT_GUESS,
    sites: SITE_PROFILES,
  };
  return `(${pageProbe.toString()})(${JSON.stringify(opts)})`;
}

// A reply is finished when it stops changing for a while and nothing says "still writing".
// If the page showed a Stop / "working" indicator during the turn, its disappearing is a strong
// signal, so a short quiet spell is enough; without one, wait longer (agents pause to think).
const STABLE_MS_SIGNAL = 2500;
const STABLE_MS_NO_SIGNAL = 8000;
const MAX_TURN_MS = 45 * 60_000;
// After a turn ends, keep watching that account for a while: a reply that arrives late (or keeps
// growing after a long pause) still gets recorded.
const FOLLOW_MS = 30 * 60_000;
const DEBUG_KEEP = 60;

// getContents(id): the page to read (docked pane, or a pop-out window); liveIds(): accounts to watch
function createMonitor({ db, panes, onChange, onReplyReady, getContents = (id) => panes.contents(id), liveIds = () => panes.liveIds() }) {
  const st = new Map(); // slotId -> { state, unseen, turn, lastReply, error, since, follow }
  let timer = null;
  const logs = new Map(); // slotId -> recent capture events, for "Check capture"
  function log(id, what, data = {}) {
    const l = logs.get(id) ?? [];
    l.push({ at: Date.now(), what, ...data });
    if (l.length > DEBUG_KEEP) l.shift();
    logs.set(id, l);
  }
  // (tests can shorten it; never set otherwise)
  const noReplyMs = () => Number(process.env.MUSEMANAGER_TEST_REPLY_WAIT_MS) || Math.max(1, Number(db.getSettings().replyWaitMin) || 10) * 60_000;

  const get = (id) => {
    if (!st.has(id)) st.set(id, { state: 'idle', unseen: false, turn: null, error: '', since: Date.now() });
    return st.get(id);
  };
  const setState = (id, state, extra = {}) => {
    const s = get(id);
    const changed = s.state !== state;
    Object.assign(s, extra, { state });
    if (changed) s.since = Date.now();
    return changed;
  };

  async function probe(id, prompt, anchorIndex, countOnly = false) {
    const wc = getContents(id);
    if (!wc || wc.isDestroyed?.() || wc.isLoading()) return null;
    const g = db.getSettings();
    const own = db.getSlot(id)?.selectors ?? {};
    return wc
      .executeJavaScript(probeScript({ replySelector: own.reply || g.replySelector, busySelector: own.busy || g.busySelector, prompt, anchorIndex, countOnly }))
      .catch((e) => ({ error: String(e?.message || e) }));
  }

  // A turn's reply as a promise (resolves with the text, '' if none came, null if the send failed).
  const newTurn = (fields) => {
    let resolve;
    const promise = new Promise((r) => (resolve = r));
    return { baseCount: 0, baseReply: '', started: 0, sawBusy: false, last: '', lastChange: 0, ...fields, promise, resolve };
  };

  // Called just before a broadcast types into this account: remember what was on screen.
  // meta travels with the turn to onReplyReady (which run it belongs to, mention hops...).
  // Returns { newChat } so callers can tell a fresh conversation (no replies on screen yet).
  async function beginTurn(id, { broadcastId, prompt, meta = null }) {
    const p = await probe(id, null);
    const a = prompt ? await probe(id, prompt, undefined, true) : null;
    const s = get(id);
    s.follow = null; // a new turn replaces any late-reply watch
    // While the message is being typed and sent, the page is changing because of *this* turn:
    // the background checks must not mistake that for a prompt you typed yourself.
    s.sending = Date.now();
    s.turn = newTurn({ broadcastId, prompt, meta, baseCount: p?.count ?? 0, baseReply: p?.reply ?? '', anchorIndex: a?.anchors > 0 ? a.anchors : 0 });
    log(id, 'turn begins', { method: p?.method ?? null, count: p?.count ?? 0, error: p?.error });
    return { newChat: !!p && !p.error && p.method !== 'after-prompt' && p.count === 0, readable: !!p && !p.error };
  }

  function waitForReply(id) {
    return get(id).turn?.promise ?? Promise.resolve(null);
  }

  function markSent(id) {
    const s = get(id);
    s.sending = 0;
    if (!s.turn) s.turn = newTurn({ prompt: '' });
    s.turn.started = Date.now();
    s.turn.lastChange = Date.now();
    setState(id, 'working', { error: '' });
    onChange();
    schedule();
  }

  function markFailed(id, error) {
    get(id).sending = 0;
    get(id).turn?.resolve(null);
    get(id).turn = null;
    setState(id, 'error', { error });
    onChange();
  }

  // You looked at it (focused the pane, or opened the comparison): clear "waiting for you".
  function seen(id) {
    const s = get(id);
    if (s.state === 'ready' || s.state === 'error') {
      setState(id, 'idle', { unseen: false, error: '' });
      onChange();
    }
  }

  async function finish(id, s, reply, p = null, why = '') {
    const t = s.turn;
    s.turn = null;
    log(id, `turn ends: ${why || (reply ? 'reply finished' : 'no reply')}`, { replyLength: (reply || '').length, method: p?.method ?? null });
    // Keep watching this turn's reply for a while (late arrival, or more text after a long pause)
    // (count = reply bubbles on the page at the end: growth is only accepted for that same bubble)
    if (t?.broadcastId || t?.prompt)
      s.follow = { t, reply: reply || '', count: p?.count ?? null, method: p?.method ?? null, until: Date.now() + FOLLOW_MS, pending: null };
    // What's on screen now, so a later reply (even a quick one) is recognised as new.
    s.lastSeen = p && p.method !== 'after-prompt' ? { count: p.count, reply: p.reply } : null;
    const hasReply = !!reply;
    s.lastReply = reply;
    setState(id, hasReply ? 'ready' : 'idle', { unseen: hasReply });
    if (t?.broadcastId) db.setTargetReply(t.broadcastId, id, reply || null, hasReply ? 'replied' : 'no_reply');
    t?.resolve?.(reply || '');
    if (hasReply) {
      db.logActivity(id, 'reply_received', reply.slice(0, 200));
      onReplyReady?.(id, reply, t?.broadcastId ?? null, t?.meta ?? null);
    }
    onChange();
  }

  async function tickOne(id) {
    const s = get(id);
    const slot = db.getSlot(id);
    if (!slot) return;
    // Mid-send (see beginTurn): leave it alone; give up the hold after a minute in case a send died
    if (s.sending && Date.now() - s.sending < 60_000) return;
    const p = await probe(id, s.turn?.prompt, s.turn?.anchorIndex);
    if (!p) return;
    const now = Date.now();
    if (p.error) {
      // Can't read the page (bad selector, script error): don't leave it stuck on "working".
      if (s.state === 'working' && now - (s.turn?.started ?? now) > 20_000) {
        s.turn?.resolve?.(null);
        s.turn = null;
        setState(id, 'error', { error: p.error === 'bad-reply-selector' ? 'Reply selector in Settings is invalid' : "Couldn't read Muse's page" });
        onChange();
      }
      return;
    }

    if (s.state !== 'working' && s.follow) {
      const f = s.follow;
      if (now > f.until) s.follow = null;
      else {
        const p2 = f.t.prompt ? await probe(id, f.t.prompt, f.t.anchorIndex) : p;
        // Only text that belongs to this same turn counts:
        //  - with reply bubbles: a late reply must be the first new bubble; growth must be the same bubble
        //  - with the fallback: only a late reply (growth can't be told apart from a newer turn there)
        let newer = '';
        let newerTurn = false;
        if (p2 && !p2.error) {
          if (p2.method === 'after-prompt') newer = !f.reply ? p2.reply : '';
          else if (p2.method) {
            const expected = f.reply ? f.count : f.t.baseCount + 1;
            if (p2.count === expected) newer = p2.reply;
            else if (p2.count > expected) newerTurn = true;
          }
        }
        if (newerTurn) {
          s.follow = null; // a newer reply appeared: that's a new turn, handled below
          log(id, 'stopped watching: a newer reply appeared');
        }
        if (s.follow && newer && newer !== f.reply && !p2.busy) {
          // Same text on two checks in a row: it's settled
          if (f.pending === newer) {
            const late = !f.reply;
            f.reply = newer;
            f.pending = null;
            s.lastReply = newer;
            s.lastSeen = { count: p2.count, reply: p2.reply };
            if (f.t.broadcastId) db.setTargetReply(f.t.broadcastId, id, newer, 'replied');
            log(id, late ? 'late reply recorded' : 'reply grew; updated', { replyLength: newer.length });
            if (late) {
              setState(id, 'ready', { unseen: true });
              db.logActivity(id, 'reply_received', newer.slice(0, 200));
              onReplyReady?.(id, newer, f.t.broadcastId ?? null, f.t.meta ?? null);
            }
            onChange();
            return;
          }
          f.pending = newer;
        } else f.pending = null;
        if (s.follow && p2?.busy && !f.reply) {
          // No reply yet and now it's writing (a long agent task got going): watch it as this turn again.
          // (A reply that already exists and keeps growing is updated above once it settles.)
          s.turn = { ...f.t, started: now, sawBusy: true, last: f.reply, lastChange: now };
          s.follow = null;
          setState(id, 'working', { error: '' });
          log(id, 'writing again');
          onChange();
          return;
        }
      }
    }

    if (s.state !== 'working' && s.follow) {
      // While watching for a late reply, that watch owns any new text on the page
      s.lastSeen = { count: p.count, reply: p.reply };
      return;
    }

    if (s.state !== 'working') {
      const prev = s.lastSeen;
      s.lastSeen = { count: p.count, reply: p.reply };
      // You typed into Muse yourself and it started generating.
      if (p.busy) {
        s.turn = newTurn({ prompt: '', baseCount: prev?.count ?? p.count, baseReply: prev?.reply ?? '', started: now, sawBusy: true, lastChange: now });
        setState(id, 'working', { error: '' });
        onChange();
      } else if (prev && p.method && p.method !== 'after-prompt' && p.reply && (p.count > prev.count || p.reply !== prev.reply)) {
        // ...or it already finished between two checks: a new reply simply appeared.
        await finish(id, s, p.reply, p);
      }
      return;
    }

    const t = s.turn;
    if (p.busy) t.sawBusy = true;
    const isNew = p.method === 'after-prompt' ? !!p.reply : p.count > t.baseCount || (p.reply && p.reply !== t.baseReply);
    const reply = isNew ? p.reply : '';
    if (reply !== t.last) {
      t.last = reply;
      t.lastChange = now;
      if (t.broadcastId && reply) db.setTargetReply(t.broadcastId, id, reply, 'replying');
      onChange();
    }
    if (p.busy !== t.lastBusy || p.method !== t.lastMethod) {
      log(id, 'page', { busy: p.busy, method: p.method, count: p.count, replyLength: reply.length });
      t.lastBusy = p.busy;
      t.lastMethod = p.method;
    }
    const stable = now - t.lastChange >= (t.sawBusy ? STABLE_MS_SIGNAL : STABLE_MS_NO_SIGNAL);
    if (!p.busy && reply && stable) return finish(id, s, reply, p, 'reply finished');
    if (!p.busy && !reply && now - t.started > noReplyMs()) return finish(id, s, '', p, `no reply after ${Math.round(noReplyMs() / 60000)} min`);
    if (now - t.started > MAX_TURN_MS) return finish(id, s, reply, p, 'took too long');
  }

  async function tick() {
    timer = null;
    const ids = liveIds();
    await Promise.all(ids.map((id) => tickOne(id).catch(() => {})));
    schedule();
  }

  // Fast while something is working, slower otherwise (still catches prompts you type yourself).
  function schedule() {
    if (timer) return;
    const busy = [...st.values()].some((s) => s.state === 'working' || s.follow);
    timer = setTimeout(tick, busy ? 1000 : 4000);
  }

  function statusOf(id) {
    const slot = db.getSlot(id);
    const s = get(id);
    let state = s.state;
    if (panes.isAsleep(id) && (state === 'idle' || state === 'ready')) state = 'asleep';
    if (!slot?.signedIn && state !== 'working' && state !== 'error') state = 'signed_out';
    return { state, since: s.since, error: s.error, lastReply: s.lastReply ? s.lastReply.slice(0, 300) : '' };
  }

  function forget(id) {
    st.get(id)?.turn?.resolve?.(null);
    st.delete(id);
  }

  schedule();
  // Busy = working, or still watching for a late / growing reply (so the pane isn't put to sleep)
  const isBusy = (id) => get(id).state === 'working' || !!get(id).follow;
  const isWorking = (id) => get(id).state === 'working';

  // "Check capture": what the app sees on this account's page right now
  async function diagnose(id, prompt) {
    const wc = getContents(id);
    if (!wc) return { open: false };
    const s = get(id);
    const usePrompt = prompt || s.turn?.prompt || s.follow?.t?.prompt || '';
    const p = await probe(id, usePrompt);
    const hints = await wc.executeJavaScript(hintsScript()).catch((e) => ({ error: String(e?.message || e) }));
    return {
      open: true,
      loading: wc.isLoading(),
      state: s.state,
      watchingLateReply: !!s.follow,
      prompt: usePrompt,
      probe: p && { method: p.method, count: p.count, busy: p.busy, error: p.error, reply: (p.reply || '').slice(0, 2000) },
      hints,
      log: debugLog(id),
    };
  }
  const debugLog = (id) => logs.get(id) ?? [];

  // Read the reply to a given prompt again from what the page shows now (to fix a bad capture).
  async function reread(id, prompt) {
    const p = await probe(id, prompt);
    if (!p || p.error)
      return { ok: false, error: p?.error === 'bad-reply-selector' ? 'The reply selector is invalid' : "Couldn't read the page (is the pane open?)" };
    if (p.busy) return { ok: false, error: 'Still writing; try again when it has finished' };
    if (!p.reply) return { ok: false, error: 'No reply found on the page' };
    return { ok: true, reply: p.reply, method: p.method };
  }

  return { diagnose, isWorking, debugLog, reread, beginTurn, waitForReply, markSent, markFailed, seen, statusOf, forget, isBusy, probeScript };
}

module.exports = { createMonitor, probeScript, hintsScript, pageProbe, SITE_PROFILES };
