// A stand-in for Muse used by the end-to-end tests: a chat page per signed-in profile
// (cookie), streamed "assistant" replies with a Stop button while generating,
// a rich-text variant, a voice page, sign-in style pop-ups, and an auth proxy.
const http = require('node:http');
const crypto = require('node:crypto');

// attach: 'input' (hidden multi-file input + label), 'single' (one file at a time),
//         'dynamic' (input created when the Attach button is clicked), 'drop' (drop onto the chat box only)
const CHAT = ({ rich, plain, claudeish, rich2, late, pausey, decorated, attach = 'input' }) => `<!doctype html><meta charset=utf-8><title>Fake Muse</title>
<body style="background:#1d1d24;color:#ddd;font:15px sans-serif;margin:0;display:flex;flex-direction:column;height:100vh">
<div style="padding:8px 12px;border-bottom:1px solid #333">Fake Muse${rich ? ' (rich editor)' : ''}${plain ? ' (plain)' : ''}</div>
<div id=log style="flex:1;overflow:auto;padding:12px"></div>
<div style="display:flex;gap:8px;margin:12px">
${rich ? '<div id=box contenteditable="true" style="flex:1;padding:8px;border:1px solid #555;min-height:40px"></div>' : '<textarea id=box placeholder="Message Muse" style="flex:1;height:50px;background:#111;color:#eee"></textarea>'}
<button id=stop aria-label="Stop generating" style="display:none">■</button>
</div>
<div id=chips style="display:flex;gap:6px;margin:0 12px 8px"></div>
${attach === 'input' ? '<label aria-label="Attach files" style="margin:0 12px 8px;cursor:pointer">📎<input id=file type=file multiple hidden></label>' : ''}
${attach === 'single' ? '<label aria-label="Attach file" style="margin:0 12px 8px;cursor:pointer">📎<input id=file type=file hidden></label>' : ''}
${attach === 'dynamic' ? '<button id=attachBtn aria-label="Attach files" style="margin:0 12px 8px">📎</button>' : ''}
<script>
const PLAIN = ${!!plain || !!claudeish || !!decorated};
const LATE = ${!!late};
const PAUSEY = ${!!pausey};
const DECORATED = ${!!decorated};
const CLAUDEISH = ${!!claudeish};
const RICH = ${!!rich2};
let pending = [];
function addPending(list) {
  for (const f of list) pending.push(f);
  chips.innerHTML = pending.map((f) => '<span style="border:1px solid #555;padding:2px 6px;border-radius:6px">' + f.name + '</span>').join('');
}
const fileInput = document.getElementById('file');
if (fileInput) fileInput.addEventListener('change', () => { addPending(fileInput.files); fileInput.value = ''; });
const attachBtn = document.getElementById('attachBtn');
if (attachBtn) attachBtn.addEventListener('click', () => {
  const i = document.createElement('input'); i.type = 'file'; i.multiple = true;
  i.addEventListener('change', () => addPending(i.files)); i.click();
});
if (${JSON.stringify(attach)} === 'drop') {
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => { e.preventDefault(); addPending(e.dataTransfer.files); });
}
const box = document.getElementById('box'), log = document.getElementById('log'), stop = document.getElementById('stop');
const get = () => box.tagName === 'TEXTAREA' ? box.value : box.innerText;
const clear = () => { if (box.tagName === 'TEXTAREA') box.value = ''; else box.innerHTML = ''; };
let typed = 0; box.addEventListener('input', () => typed++);
function bubble(role, text) {
  const p = document.createElement('div');
  p.style.cssText = 'padding:6px 10px;border-radius:8px;margin:6px 0;white-space:pre-wrap;background:' + (role === 'user' ? '#2b2b38' : '#20302a');
  p.className = 'msg msg-' + role; // like real chat apps (PLAIN pages just lack the role attribute)
  if (!PLAIN) p.setAttribute('data-message-author-role', role);
  p.textContent = text; log.appendChild(p); return p;
}
async function refresh() {
  const m = await (await fetch('/msgs')).json();
  log.innerHTML = ''; for (const x of m) bubble(x.role, x.text);
}
// Claude-style page: your bubble, then an icon toolbar (icon-font glyphs) and "just now",
// a few seconds of thinking with no Stop button, then the reply streams into
// <div data-is-streaming><div class="font-claude-response">.
async function streamClaudeish(text) {
  const bar = document.createElement('div');
  bar.innerHTML = '<span>\uE10A</span><span>\uE11B</span><span>\uE12C</span><span>\uE13D</span><span>\uE14E</span><span class="ts">just now</span>';
  log.appendChild(bar);
  await new Promise((r) => setTimeout(r, 4000));
  const wrap = document.createElement('div');
  wrap.setAttribute('data-is-streaming', 'true');
  const el = document.createElement('div');
  el.className = 'font-claude-response';
  wrap.appendChild(el);
  log.appendChild(wrap);
  for (let i = 0; i < text.length; i += 4) { el.textContent = text.slice(0, i + 4); await new Promise((r) => setTimeout(r, 40)); }
  wrap.setAttribute('data-is-streaming', 'false');
}
async function stream(text) {
  if (CLAUDEISH) return streamClaudeish(text);
  // A slow agent: nothing for 6 s (and no Stop button), then the whole reply at once
  if (LATE) {
    await new Promise((r) => setTimeout(r, 6000));
    bubble('assistant', text);
    return;
  }
  // An agent that pauses to think halfway, with no "still writing" signal on the page
  if (PAUSEY) {
    const el = bubble('assistant', text.slice(0, 10));
    await new Promise((r) => setTimeout(r, 5000));
    el.textContent = text;
    return;
  }
  if (RICH) {
    // Rendered like a real chat app: a paragraph, then a numbered list with bold
    const el = bubble('assistant', '');
    el.innerHTML = '<p></p><ol><li>First <strong>step</strong></li><li>Second step</li></ol>';
    el.querySelector('p').textContent = text;
    return;
  }
  stop.style.display = '';
  const el = bubble('assistant', '');
  for (let i = 0; i < text.length; i += 4) { el.textContent = text.slice(0, i + 4); await new Promise(r => setTimeout(r, 40)); }
  stop.style.display = 'none';
}
box.addEventListener('keydown', async (e) => {
  if (e.key !== 'Enter' || e.shiftKey) return;
  e.preventDefault();
  const t = get();
  if (!t.trim() && !pending.length) return;
  if (t.trim() && !typed) return;
  const files = await Promise.all(pending.map(async (f) => ({ name: f.name, size: f.size, head: (await f.text()).slice(0, 40) })));
  pending = []; chips.innerHTML = '';
  clear();
  const mine = bubble('user', t + (files.length ? ' [' + files.map((f) => f.name).join(', ') + ']' : ''));
  if (DECORATED) mine.textContent = 'You · 2:18 AM\\n' + mine.textContent;
  const r = await (await fetch('/send', { method: 'POST', body: JSON.stringify({ text: t, files }) })).json();
  await stream(r.reply);
});
refresh();
</script>`;

const VOICE = `<!doctype html><meta charset=utf-8><title>Voice Muse</title><body style="background:#1d1d24;color:#ddd;font:15px sans-serif;padding:16px">
<h3>Voice Muse</h3><pre id=out></pre>
<iframe src="http://127.0.0.1:PORT/frame" allow="microphone" style="width:300px;height:60px;border:1px solid #444"></iframe>
<script>
window.results = {};
const set = (k, v) => { results[k] = v; out.textContent += k + ': ' + v + '\\n'; };
(async () => {
  try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); set('mic', 'granted ' + s.getAudioTracks().length); } catch (e) { set('mic', 'denied'); }
  try { await navigator.mediaDevices.getUserMedia({ video: true }); set('camera', 'granted'); } catch (e) { set('camera', 'denied'); }
  const a = new AudioContext(); const o = a.createOscillator(); o.connect(a.destination); o.start(); await new Promise(r => setTimeout(r, 300)); set('autoplay', a.state);
  const w = window.open('about:blank', 'auth', 'width=480,height=560'); set('popupOpened', !!w);
  if (w) w.location = '/popup';
})();
addEventListener('message', (e) => { if (typeof e.data === 'string') set('popupMessage', e.data); else if (e.data && e.data.frameMic) set('iframeMic', e.data.frameMic); });
</script>`;
const FRAME = `<!doctype html><body style="color:#ddd;font:12px sans-serif">other site<script>
navigator.mediaDevices.getUserMedia({ audio: true }).then(() => parent.postMessage({ frameMic: 'granted' }, '*'), () => parent.postMessage({ frameMic: 'denied' }, '*'));
</script>`;
const POPUP = `<!doctype html><title>Sign in</title><body>popup<script>
fetch('/whoami').then(r => r.text()).then(t => { window.opener && window.opener.postMessage('hi from popup, sid=' + t, '*'); setTimeout(() => window.close(), 300); });
</script>`;

function createFakeMuse(port) {
  const chats = {}; // sid -> [{role, text}]
  const server = http.createServer((req, res) => {
    let sid = (req.headers.cookie || '').match(/sid=(\w+)/)?.[1];
    const path = req.url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
    if (path === '/logout') {
      res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0');
      return res.end('bye');
    }
    if (!sid && !['/frame', '/msgs', '/send', '/whoami'].includes(path)) {
      sid = crypto.randomBytes(4).toString('hex');
      res.setHeader('Set-Cookie', `sid=${sid}; HttpOnly; Path=/; Max-Age=86400`);
    }
    const chat = sid ? (chats[sid] ??= []) : [];
    if (path === '/msgs') return res.end(JSON.stringify(chat));
    if (path === '/whoami') return res.end(sid || 'none');
    if (path === '/send') {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        let msg;
        try {
          msg = JSON.parse(body);
        } catch {
          msg = { text: body, files: [] };
        }
        // Lines starting "ECHO " in the prompt come back verbatim at the end of the reply,
        // so tests can make an agent "say" things (@mentions, BRIEF+:, APPROVED).
        const echoed = msg.text
          .split('\n')
          .filter((l) => l.startsWith('ECHO '))
          .map((l) => l.slice(5));
        const reply = `Answer #${chat.filter((m) => m.role === 'user').length + 1} to "${msg.text}"${msg.files.length ? ` with ${msg.files.length} file(s)` : ''}${echoed.length ? `\n${echoed.join('\n')}` : ''}`;
        chat.push({ role: 'user', text: msg.text, files: msg.files }, { role: 'assistant', text: reply });
        res.end(JSON.stringify({ reply }));
      });
      return;
    }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (path === '/frame') return res.end(FRAME);
    if (path === '/popup') return res.end(POPUP);
    if (path === '/voice') return res.end(VOICE.replace('PORT', port));
    const attach = { '/single': 'single', '/dynamic': 'dynamic', '/drop': 'drop' }[path] ?? 'input';
    res.end(
      CHAT({
        rich: path.startsWith('/ce'),
        plain: path.startsWith('/plain'),
        claudeish: path.startsWith('/claudeish'),
        rich2: path.startsWith('/richlist'),
        late: path.startsWith('/late'),
        pausey: path.startsWith('/pausey'),
        decorated: path.startsWith('/decorated'),
        attach,
      }),
    );
  });
  return new Promise((resolve) =>
    server.listen(port, () =>
      resolve({
        url: `http://localhost:${port}/`,
        // Messages each profile actually sent, by session
        inboxes: () =>
          Object.values(chats)
            .map((c) => c.filter((m) => m.role === 'user').map((m) => m.text))
            .filter((m) => m.length),
        // Prompts received by the profile whose page shows this marker text (per-session lookup)
        sentTo: () => Object.values(chats).map((c) => c.filter((m) => m.role === 'user').map((m) => m.text)),
        // Every message each profile sent, with the files that came with it
        messages: () =>
          Object.values(chats)
            .map((c) => c.filter((m) => m.role === 'user'))
            .filter((m) => m.length),
        close: () => server.close(),
      }),
    ),
  );
}

// HTTP proxy that requires agent:s3cret and sends every request to the fake Muse.
function createAuthProxy(port, targetPort) {
  const seen = { requests: 0, authFailures: 0 };
  const server = http.createServer((req, res) => {
    if (req.headers['proxy-authorization'] !== 'Basic ' + Buffer.from('agent:s3cret').toString('base64')) {
      seen.authFailures++;
      res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="vpn"' });
      return res.end();
    }
    seen.requests++;
    const u = new URL(req.url);
    const up = http.request(
      { host: '127.0.0.1', port: targetPort, path: u.pathname + u.search, method: req.method, headers: { ...req.headers, host: u.host } },
      (r) => {
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
      },
    );
    req.pipe(up);
  });
  return new Promise((resolve) => server.listen(port, () => resolve({ seen, close: () => server.close() })));
}

module.exports = { createFakeMuse, createAuthProxy };
