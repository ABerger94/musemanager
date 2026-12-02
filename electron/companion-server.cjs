// Phone companion server: a small HTTP server (built-in Node only) that serves the phone page
// and its API, bound ONLY to this computer's Tailscale address. It is a second front-end on the
// same engine: every action goes through handlers supplied by the main process.
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = 3939;
const MAX_JSON = 1024 * 1024;
const MAX_UPLOAD = 25 * 1024 * 1024;
const IDEMPOTENT_TTL = 10 * 60_000; // how long a repeated Idempotency-Key replays its first result
const UPLOAD_TTL = 3600_000; // staged uploads are dropped (and their files deleted) after an hour
const SWEEP_MS = 60_000; // how often expired idempotent results / uploads / tickets are swept
const UPLOAD_TYPES =
  /^(image\/(png|jpe?g|gif|webp|heic|heif)|application\/pdf|text\/(plain|markdown|csv)|application\/json|application\/vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation)|audio\/(mpeg|mp4|x-m4a|wav))$/;
const UPLOAD_EXT = /\.(png|jpe?g|gif|webp|heic|heif|pdf|txt|md|csv|json|docx|xlsx|pptx|mp3|m4a|wav)$/i;

// Tailscale gives each machine an address in 100.64.0.0/10. Found fresh every time (never hardcoded):
// tailnet addresses can change.
function resolveTailscaleIPv4(interfaces = os.networkInterfaces()) {
  const candidates = [];
  for (const [name, addrs] of Object.entries(interfaces ?? {})) {
    for (const a of addrs ?? []) {
      if (a.internal || (a.family !== 'IPv4' && a.family !== 4)) continue;
      const [o1, o2] = a.address.split('.').map(Number);
      if (o1 === 100 && o2 >= 64 && o2 <= 127) candidates.push({ name, address: a.address });
    }
  }
  candidates.sort((x, y) => /tailscale/i.test(y.name) - /tailscale/i.test(x.name));
  return candidates[0]?.address ?? null;
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store',
};
const PAGE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
};

// getTls(): null for plain HTTP, or { cert, key, hostname, fingerprint } to serve HTTPS on the tailnet name
function createCompanionServer({ auth, handlers, staticDir, iconPath, log, getBindAddress = resolveTailscaleIPv4, getTls = async () => null, port = PORT }) {
  let server = null;
  let boundIp = null;
  let boundTls = null; // fingerprint of the certificate in use, or null for HTTP
  let status = { state: 'off' }; // off | listening | no-tailscale | error
  const sockets = new Set();
  const streams = new Set(); // { res, deviceId }
  const idempotent = new Map(); // key -> { at, result }
  const uploads = new Map(); // attachmentId -> { path, name, size, at }
  let pairAttempts = [];
  let watchTimer = null;
  let sweepTimer = null;
  let lastTouch = new Map();

  const send = (res, code, body, headers = {}) => {
    const json = JSON.stringify(body);
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...SECURITY_HEADERS, ...headers });
    res.end(json);
  };

  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > limit) {
          reject(Object.assign(new Error('Too large'), { status: 413 }));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }
  const readJson = async (req) => {
    const b = await readBody(req, MAX_JSON);
    if (!b.length) return {};
    try {
      return JSON.parse(b.toString('utf8'));
    } catch {
      throw Object.assign(new Error('Bad JSON'), { status: 400 });
    }
  };

  // Only answer requests addressed to this machine (defends against DNS rebinding).
  function hostAllowed(req) {
    const host = String(req.headers.host || '')
      .toLowerCase()
      .replace(/:\d+$/, '')
      .replace(/^\[|\]$/g, '');
    return host === boundIp || host.endsWith('.ts.net') || host === os.hostname().toLowerCase();
  }

  // Same answer for the same Idempotency-Key within 10 minutes (double-tapped Run / Send).
  async function once(req, deviceId, fn) {
    const key = req.headers['idempotency-key'];
    if (!key) return fn();
    const k = `${deviceId}:${String(key).slice(0, 100)}`;
    const hit = idempotent.get(k);
    if (hit && Date.now() - hit.at < IDEMPOTENT_TTL) return hit.result;
    const result = await fn();
    idempotent.set(k, { at: Date.now(), result });
    return result;
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;

    if (req.method === 'GET' && STATIC[p]) {
      const [file, type] = STATIC[p];
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Security-Policy': PAGE_CSP,
        ...SECURITY_HEADERS,
        ...(file === 'sw.js' ? { 'Service-Worker-Allowed': '/' } : {}),
        ...(boundTls ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
      });
      return res.end(fs.readFileSync(path.join(staticDir, file)));
    }
    if (req.method === 'GET' && p === '/icon.png') {
      res.writeHead(200, { 'Content-Type': 'image/png', ...SECURITY_HEADERS, 'Cache-Control': 'max-age=86400' });
      return res.end(fs.readFileSync(iconPath));
    }

    // Health: tells the phone "reachable and paired", "reachable but this token is revoked/unknown".
    // (If Tailscale is down or the companion is off, the phone can't reach this at all.)
    if (req.method === 'GET' && p === '/api/health') {
      if (!req.headers.authorization) return send(res, 200, { ok: true, app: 'Muse Manager', paired: false });
      const c = auth.check(req.headers.authorization);
      if (!c.ok) return send(res, 401, { ok: false, error: c.reason });
      return send(res, 200, { ok: true, app: 'Muse Manager', paired: true, device: { label: c.device.label } });
    }

    if (req.method === 'POST' && p === '/api/pair') {
      const now = Date.now();
      pairAttempts = pairAttempts.filter((t) => now - t < 60_000);
      if (pairAttempts.length >= 10) return send(res, 429, { error: 'Too many pairing attempts; wait a minute' });
      pairAttempts.push(now);
      const { code, label } = await readJson(req);
      const r = auth.pair(code, label);
      if (!r.ok) return send(res, 400, { error: r.error });
      log(r.device, 'paired', '');
      return send(res, 200, { token: r.token, device: r.device });
    }

    // Event stream: authenticated by a one-minute single-use ticket (EventSource can't send headers)
    if (req.method === 'GET' && p === '/api/events') {
      const deviceId = auth.redeemTicket(url.searchParams.get('ticket'));
      if (!deviceId) return send(res, 401, { error: 'ticket' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', ...SECURITY_HEADERS, Connection: 'keep-alive' });
      res.write('retry: 3000\n\n');
      const s = { res, deviceId };
      streams.add(s);
      const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
      req.on('close', () => {
        clearInterval(ping);
        streams.delete(s);
      });
      return;
    }

    // Pane previews: ticket-authenticated like the event stream (an <img> can't send headers).
    const pm = p.match(/^\/api\/panes\/([\w-]+)\.jpg$/);
    if (req.method === 'GET' && pm) {
      const deviceId = auth.redeemTicket(url.searchParams.get('ticket'));
      if (!deviceId) return send(res, 401, { error: 'ticket' });
      const buf = await handlers.paneShot(pm[1]);
      if (!buf) return send(res, 404, { error: 'No preview for that pane' });
      res.writeHead(200, { 'Content-Type': 'image/jpeg', ...SECURITY_HEADERS, 'Cache-Control': 'no-store' });
      return res.end(buf);
    }

    // Everything else needs a valid device token in the Authorization header.
    const c = auth.check(req.headers.authorization);
    if (!c.ok) return send(res, 401, { error: c.reason });
    const device = c.device;
    if (Date.now() - (lastTouch.get(device.id) ?? 0) > 60_000) {
      lastTouch.set(device.id, Date.now());
      handlers.touchDevice(device.id);
    }
    let m;

    if (req.method === 'POST' && p === '/api/events/ticket') return send(res, 200, { ticket: auth.mintTicket(device.id) });
    if (req.method === 'POST' && p === '/api/panes/tickets') {
      const tickets = {};
      for (const id of await handlers.paneIds()) tickets[id] = auth.mintTicket(device.id);
      return send(res, 200, { tickets });
    }
    if (req.method === 'GET' && p === '/api/state') return send(res, 200, await handlers.state());
    if (req.method === 'GET' && p === '/api/replies') return send(res, 200, await handlers.replies());

    if (req.method === 'POST' && p === '/api/attachments') {
      const name =
        decodeURIComponent(String(req.headers['x-filename'] || 'file'))
          .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
          .slice(0, 120) || 'file';
      const type = String(req.headers['content-type'] || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      if (!UPLOAD_TYPES.test(type) && !UPLOAD_EXT.test(name)) return send(res, 415, { error: 'That file type isn’t allowed from the phone' });
      if (Number(req.headers['content-length'] || 0) > MAX_UPLOAD) return send(res, 413, { error: 'Files from the phone can be up to 25 MB' });
      const bytes = await readBody(req, MAX_UPLOAD);
      if (!bytes.length) return send(res, 400, { error: 'Empty file' });
      const file = await handlers.stageAttachment(name, bytes);
      const attachmentId = crypto.randomUUID();
      uploads.set(attachmentId, { ...file, at: Date.now() });
      for (const [k, v] of uploads) if (Date.now() - v.at > UPLOAD_TTL) uploads.delete(k);
      log(device, 'uploaded', `${file.name} (${file.size} bytes)`);
      return send(res, 200, { attachmentId, name: file.name, size: file.size });
    }

    if (req.method === 'POST' && p === '/api/broadcast') {
      const body = await readJson(req);
      const targets = Array.isArray(body.targets) ? body.targets.map(String) : [];
      const ids = [].concat(body.attachmentId ?? [], body.attachmentIds ?? []).filter(Boolean);
      const files = ids.map((id) => uploads.get(id));
      if (files.some((f) => !f)) return send(res, 400, { error: 'Unknown attachment; upload it again' });
      const result = await once(req, device.id, async () => {
        const r = await handlers.broadcast({ targets, text: String(body.text ?? ''), files: files.map((f) => f.path) });
        log(
          device,
          'broadcast',
          `to ${r.targetNames.join(', ')}${files.length ? ` with ${files.length} file(s)` : ''}: ${String(body.text ?? '').slice(0, 80)}`,
        );
        return r;
      });
      return send(res, 200, result);
    }
    if (req.method === 'GET' && (m = p.match(/^\/api\/broadcasts\/(\d+)$/))) {
      const b = await handlers.getBroadcast(Number(m[1]));
      return b ? send(res, 200, b) : send(res, 404, { error: 'Not found' });
    }

    if (req.method === 'GET' && p === '/api/broadcasts')
      return send(res, 200, await handlers.listBroadcasts(Math.min(50, Number(url.searchParams.get('limit')) || 20)));
    if (req.method === 'POST' && (m = p.match(/^\/api\/broadcasts\/(\d+)\/reread$/))) {
      const { slotId } = await readJson(req);
      const r = await handlers.reread(Number(m[1]), String(slotId ?? ''));
      if (!r.ok) return send(res, 409, { error: r.error });
      log(device, 're-read a reply', `broadcast ${m[1]}`);
      return send(res, 200, r);
    }
    if (req.method === 'GET' && (m = p.match(/^\/api\/accounts\/([\w-]+)$/))) {
      const a = await handlers.account(m[1]);
      return a ? send(res, 200, a) : send(res, 404, { error: 'Not found' });
    }
    if (req.method === 'GET' && p === '/api/brief') return send(res, 200, await handlers.brief());
    if (req.method === 'POST' && (m = p.match(/^\/api\/proposals\/(\d+)$/))) {
      const { accept } = await readJson(req);
      await handlers.decideProposal(Number(m[1]), !!accept);
      log(device, accept ? 'added a brief suggestion' : 'dismissed a brief suggestion', `#${m[1]}`);
      return send(res, 200, { ok: true });
    }
    if (req.method === 'GET' && p === '/api/memory') return send(res, 200, await handlers.memory());
    if (req.method === 'POST' && (m = p.match(/^\/api\/memory\/(\d+)\/decide$/))) {
      const { accept } = await readJson(req);
      const r = await handlers.decideMemory(device, Number(m[1]), !!accept);
      log(device, accept ? 'reviewed a memory suggestion' : 'dismissed a memory suggestion', `#${m[1]}`);
      return send(res, 200, r);
    }
    if (req.method === 'POST' && (m = p.match(/^\/api\/memory\/(\d+)\/resolve$/))) {
      const { action, matchId } = await readJson(req);
      const r = await handlers.resolveMemory(device, Number(m[1]), String(action || ''), matchId != null ? Number(matchId) : null);
      log(device, 'resolved a memory duplicate', `#${m[1]} ${action}`);
      return send(res, 200, r);
    }
    // Pull-model API: agents query and write over SSH/localhost. Author = this device's label.
    if (req.method === 'GET' && p === '/api/memory/search')
      return send(
        res,
        200,
        await handlers.memorySearch(url.searchParams.get('q') || '', url.searchParams.get('kind') || null, Number(url.searchParams.get('limit')) || 20),
      );
    if (req.method === 'GET' && p === '/api/memory/entries')
      return send(res, 200, await handlers.memoryEntries(url.searchParams.get('kind') || null, Number(url.searchParams.get('limit')) || 20));
    if (req.method === 'GET' && (m = p.match(/^\/api\/memory\/(\d+)$/))) {
      const r = await handlers.memoryGet(Number(m[1]));
      return r.entry ? send(res, 200, r) : send(res, 404, { error: 'Not found' });
    }
    if (req.method === 'POST' && p === '/api/memory/add') {
      const b = await readJson(req);
      const r = await handlers.memoryWrite(device, { kind: b.kind, text: String(b.text ?? ''), keepBoth: !!b.keepBoth });
      log(device, 'wrote memory', r.status);
      return send(res, 200, r);
    }
    if (req.method === 'POST' && p === '/api/memory/supersede') {
      const b = await readJson(req);
      const r = await handlers.memorySupersede(device, { id: Number(b.id), kind: b.kind, text: String(b.text ?? '') });
      log(device, 'superseded memory', `#${b.id} ${r.status}`);
      return send(res, 200, r);
    }
    if (req.method === 'POST' && p === '/api/memory/propose') {
      const b = await readJson(req);
      const r = await handlers.memoryProposeOnly(device, { kind: b.kind, text: String(b.text ?? '') });
      log(device, 'proposed memory', '');
      return send(res, 200, r);
    }
    // Memory topic follows (B5): a device follows keywords; a matching add/replace pings it.
    if (req.method === 'GET' && p === '/api/memory/watches') return send(res, 200, await handlers.memoryWatches(device));
    if (req.method === 'POST' && p === '/api/memory/watch') {
      const b = await readJson(req);
      return send(res, 200, await handlers.memoryWatch(device, String(b.query ?? '')));
    }
    if (req.method === 'POST' && p === '/api/memory/unwatch') {
      const b = await readJson(req);
      return send(res, 200, await handlers.memoryUnwatch(device, String(b.query ?? '')));
    }
    // Team task board + presence: claims are bound to the authenticated device, never the body.
    if (req.method === 'GET' && p === '/api/tasks') return send(res, 200, await handlers.tasksList(url.searchParams.get('status') || null));
    if (req.method === 'POST' && p === '/api/tasks') {
      const b = await readJson(req);
      const r = await handlers.tasksCreate(device, {
        title: String(b.title ?? ''),
        detail: String(b.detail ?? ''),
        team: b.team != null ? String(b.team) : undefined,
        dueAt: b.dueAt,
        blockedBy: b.blockedBy,
      });
      log(device, 'created a task', r.status);
      return send(res, 200, r);
    }
    if (req.method === 'POST' && (m = p.match(/^\/api\/tasks\/(\d+)\/update$/))) {
      const b = await readJson(req);
      const r = await handlers.tasksUpdate(device, Number(m[1]), { dueAt: b.dueAt, blockedBy: b.blockedBy });
      log(device, 'updated a task', `#${m[1]} ${r.status}`);
      return send(res, 200, r);
    }
    if (req.method === 'POST' && (m = p.match(/^\/api\/tasks\/(\d+)\/claim$/))) {
      const r = await handlers.tasksClaim(device, Number(m[1]));
      log(device, 'claimed a task', `#${m[1]} ${r.status}`);
      return send(res, 200, r);
    }
    if (req.method === 'POST' && (m = p.match(/^\/api\/tasks\/(\d+)\/status$/))) {
      const b = await readJson(req);
      const r = await handlers.tasksStatus(device, Number(m[1]), String(b.status ?? ''), b.reason != null ? String(b.reason) : undefined);
      log(device, 'moved a task', `#${m[1]} ${r.status}`);
      return send(res, 200, r);
    }
    if (req.method === 'POST' && (m = p.match(/^\/api\/tasks\/(\d+)\/touch$/))) {
      const r = await handlers.tasksTouch(device, Number(m[1]));
      log(device, 'touched a task', `#${m[1]} ${r.status}`);
      return send(res, 200, r);
    }
    // Per-task comment threads: reading is open to paired devices (like the board list);
    // posting is a board write, so trusted-only, and the author is the device — a body
    // author field is never read.
    if (req.method === 'GET' && (m = p.match(/^\/api\/tasks\/(\d+)\/comments$/))) {
      const r = await handlers.taskCommentsList(Number(m[1]));
      return r.status === 'gone' ? send(res, 404, { error: 'Not found' }) : send(res, 200, r);
    }
    if (req.method === 'POST' && (m = p.match(/^\/api\/tasks\/(\d+)\/comments$/))) {
      const b = await readJson(req);
      const r = await handlers.taskCommentAdd(device, Number(m[1]), { text: String(b.text ?? '') });
      log(device, 'commented on a task', `#${m[1]} ${r.status}`);
      return send(res, 200, r);
    }
    if (req.method === 'GET' && p === '/api/presence') return send(res, 200, await handlers.presence());

    // Direct agent-to-agent messages (B1): send delivers into the recipient's pane (queues if it
    // can't be reached), inbox drains this device's pending messages.
    if (req.method === 'POST' && p === '/api/send') {
      const b = await readJson(req);
      const r = await handlers.messageSend(device, { to: b.to, text: String(b.text ?? ''), hop: b.hop });
      log(device, 'sent a message', r.status);
      return send(res, 200, r);
    }
    if (req.method === 'GET' && p === '/api/inbox') return send(res, 200, await handlers.messageInbox(device));

    // Shared files shelf (B2): list/upload open to any paired device; download and send need trust.
    if (req.method === 'GET' && p === '/api/files') return send(res, 200, await handlers.filesList());
    if (req.method === 'GET' && (m = p.match(/^\/api\/files\/(\d+)$/))) {
      const r = await handlers.filesGet(device, Number(m[1]), url.searchParams.get('meta') === '1');
      if (r.status === 'forbidden') return send(res, 403, { error: 'Downloading a shared file needs a trusted device' });
      if (r.status !== 'ok') return send(res, 404, { error: r.status });
      if (r.meta && !r.path) return send(res, 200, r.meta); // ?meta=1
      const buf = fs.readFileSync(r.path);
      res.writeHead(200, {
        'Content-Type': r.meta.type || 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${r.meta.name.replace(/"/g, '')}"`,
        'Content-Length': buf.length,
        ...SECURITY_HEADERS,
      });
      return res.end(buf);
    }
    if (req.method === 'POST' && p === '/api/files') {
      // The attestation that the file carries no Tier 3 data (filenames + text contents are also
      // scanned server-side; binary contents can't be, so the attestation is required).
      if (!req.headers['x-tier3-attest'])
        return send(res, 400, { error: 'Missing X-Tier3-Attest: confirm the file carries no health, money, credential, address or contact data' });
      const name =
        decodeURIComponent(String(req.headers['x-filename'] || 'file'))
          .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
          .slice(0, 120) || 'file';
      const type = String(req.headers['content-type'] || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      if (!UPLOAD_TYPES.test(type) && !UPLOAD_EXT.test(name)) return send(res, 415, { error: 'That file type isn’t allowed' });
      if (Number(req.headers['content-length'] || 0) > MAX_UPLOAD) return send(res, 413, { error: 'Shared files can be up to 25 MB' });
      const bytes = await readBody(req, MAX_UPLOAD);
      if (!bytes.length) return send(res, 400, { error: 'Empty file' });
      const r = await handlers.filesUpload(device, name, bytes);
      log(device, 'uploaded a shared file', r.status);
      return send(res, r.status === 'ok' ? 200 : 422, r);
    }
    if (req.method === 'POST' && (m = p.match(/^\/api\/files\/(\d+)\/send$/))) {
      if (!req.headers['x-tier3-attest']) return send(res, 400, { error: 'Missing X-Tier3-Attest: confirm the file carries no Tier 3 data' });
      const b = await readJson(req);
      const r = await handlers.filesSend(device, Number(m[1]), b.to);
      log(device, 'sent a shared file', `#${m[1]} ${r.status}`);
      return send(res, 200, r);
    }

    // Push notifications for this phone
    if (req.method === 'GET' && p === '/api/push/key') return send(res, 200, { publicKey: await handlers.pushKey() });
    if (req.method === 'POST' && p === '/api/push/subscribe') {
      const { subscription, prefs } = await readJson(req);
      const r = await handlers.pushSubscribe(device.id, subscription, prefs);
      if (!r.ok) return send(res, 400, { error: r.error });
      log(device, 'turned on notifications', '');
      return send(res, 200, r);
    }
    if (req.method === 'DELETE' && p === '/api/push/subscribe') {
      await handlers.pushUnsubscribe(device.id);
      log(device, 'turned off notifications', '');
      return send(res, 200, { ok: true });
    }
    if (req.method === 'GET' && p === '/api/push') return send(res, 200, await handlers.pushState(device.id));
    if (req.method === 'POST' && p === '/api/push/test') return send(res, 200, await handlers.pushTest(device.id));

    if (req.method === 'GET' && p === '/api/flows') return send(res, 200, await handlers.flows());
    if (req.method === 'POST' && (m = p.match(/^\/api\/flows\/([\w-]+)\/run$/))) {
      const body = await readJson(req);
      const result = await once(req, device.id, async () => {
        const r = await handlers.runFlow(m[1], String(body.input ?? ''));
        log(device, 'ran flow', `${r.name} (run ${r.runId})`);
        return r;
      });
      return send(res, 200, result);
    }
    if (req.method === 'POST' && (m = p.match(/^\/api\/flows\/([\w-]+)\/stop$/))) {
      const r = await handlers.stopFlow(m[1]);
      log(device, 'stopped flow', `${m[1]} (${r.stopped} run${r.stopped === 1 ? '' : 's'})`);
      return send(res, 200, r);
    }
    if (req.method === 'GET' && (m = p.match(/^\/api\/runs\/(\d+)$/))) {
      const r = await handlers.getRun(Number(m[1]));
      return r ? send(res, 200, r) : send(res, 404, { error: 'Not found' });
    }
    if (req.method === 'POST' && (m = p.match(/^\/api\/runs\/(\d+)\/stop$/))) {
      const r = await handlers.stopRun(Number(m[1]));
      log(device, 'stopped run', `${m[1]}${r.alreadyFinished ? ' (already finished)' : ''}`);
      return send(res, 200, r);
    }
    if (req.method === 'POST' && (m = p.match(/^\/api\/runs\/(\d+)\/decide$/))) {
      const body = await readJson(req);
      const action = ['approve', 'skip', 'stop'].includes(body.action) ? body.action : null;
      if (!action) return send(res, 400, { error: 'action must be approve, skip or stop' });
      const r = await handlers.decide(Number(m[1]), { action, text: typeof body.text === 'string' ? body.text : undefined });
      if (!r.ok) return send(res, 409, { error: r.error });
      log(device, `${action === 'approve' ? 'approved' : action === 'skip' ? 'skipped' : 'stopped at'} a flow step`, `run ${m[1]}`);
      return send(res, 200, r);
    }
    // ---- management (companion build-out) ----
    if (req.method === 'POST' && p === '/api/flows') {
      const body = await readJson(req);
      const r = await handlers.saveFlow(body);
      log(device, 'created flow', String(body.name ?? ''));
      return send(res, 200, r);
    }
    if (req.method === 'PUT' && (m = p.match(/^\/api\/flows\/([\w-]+)$/))) {
      const body = await readJson(req);
      const r = await handlers.saveFlow({ ...body, id: m[1] });
      log(device, 'edited flow', String(body.name ?? m[1]));
      return send(res, 200, r);
    }
    if (req.method === 'DELETE' && (m = p.match(/^\/api\/flows\/([\w-]+)$/))) {
      const r = await handlers.deleteFlow(m[1]);
      log(device, 'deleted flow', m[1]);
      return send(res, 200, r);
    }
    if (req.method === 'PUT' && p === '/api/brief') {
      const body = await readJson(req);
      const r = await handlers.saveBrief(body);
      log(device, 'edited the brief', '');
      return send(res, 200, r);
    }
    if (req.method === 'POST' && p === '/api/triggers') {
      const body = await readJson(req);
      const r = await handlers.saveTrigger(body);
      log(device, 'created trigger', String(body.name ?? ''));
      return send(res, 200, r);
    }
    if (req.method === 'PUT' && (m = p.match(/^\/api\/triggers\/([\w-]+)$/))) {
      const body = await readJson(req);
      const r = await handlers.saveTrigger({ ...body, id: m[1] });
      log(device, 'edited trigger', String(body.name ?? m[1]));
      return send(res, 200, r);
    }
    if (req.method === 'DELETE' && (m = p.match(/^\/api\/triggers\/([\w-]+)$/))) {
      const r = await handlers.deleteTrigger(m[1]);
      log(device, 'deleted trigger', m[1]);
      return send(res, 200, r);
    }
    if (req.method === 'POST' && (m = p.match(/^\/api\/triggers\/([\w-]+)\/run$/))) {
      const r = await handlers.runTrigger(m[1]);
      log(device, 'ran a routine now', m[1]);
      return send(res, 200, r);
    }
    if (req.method === 'GET' && p === '/api/activity') return send(res, 200, await handlers.activity(Number(url.searchParams.get('limit')) || 40));
    if (req.method === 'POST' && (m = p.match(/^\/api\/panes\/([\w-]+)\/wake$/))) {
      const r = await handlers.paneWake(m[1]);
      log(device, 'woke a pane', m[1]);
      return send(res, 200, r);
    }
    if (req.method === 'POST' && (m = p.match(/^\/api\/triggers\/([\w-]+)\/toggle$/))) {
      const body = await readJson(req);
      const r = await handlers.setTriggerEnabled(m[1], !!body.enabled);
      log(device, body.enabled ? 'turned a trigger on' : 'turned a trigger off', m[1]);
      return send(res, 200, r);
    }
    if (req.method === 'POST' && p === '/api/templates') {
      const body = await readJson(req);
      const r = await handlers.saveTemplate(body);
      log(device, 'created template', String(body.name ?? ''));
      return send(res, 200, r);
    }
    if (req.method === 'PUT' && (m = p.match(/^\/api\/templates\/([\w-]+)$/))) {
      const body = await readJson(req);
      const r = await handlers.saveTemplate({ ...body, id: m[1] });
      log(device, 'edited template', String(body.name ?? m[1]));
      return send(res, 200, r);
    }
    if (req.method === 'DELETE' && (m = p.match(/^\/api\/templates\/([\w-]+)$/))) {
      const r = await handlers.deleteTemplate(m[1]);
      log(device, 'deleted template', m[1]);
      return send(res, 200, r);
    }
    return send(res, 404, { error: 'Not found' });
  }

  // One sweep for every expiring in-memory map, so a long-running app doesn't
  // accumulate idempotent results, staged uploads, or auth tickets forever.
  function sweep() {
    const t = Date.now();
    for (const [k, v] of idempotent) if (t - v.at > IDEMPOTENT_TTL) idempotent.delete(k);
    for (const [k, v] of uploads) {
      if (t - v.at > UPLOAD_TTL) {
        uploads.delete(k);
        if (v.path) fs.unlink(v.path, () => {});
      }
    }
    auth.sweep?.();
  }

  function onRequest(req, res) {
    if (!hostAllowed(req)) return send(res, 421, { error: 'Wrong host' });
    route(req, res).catch((e) => {
      if (!res.headersSent) send(res, e.status || 500, { error: e.status ? e.message : 'Something went wrong on the desktop' });
      if (!e.status) console.error('companion', e);
    });
  }

  function listen(ip, tls) {
    return new Promise((resolve) => {
      const s = tls ? https.createServer({ cert: tls.cert, key: tls.key, minVersion: 'TLSv1.2' }, onRequest) : http.createServer(onRequest);
      s.on('connection', (sock) => {
        sockets.add(sock);
        sock.on('close', () => sockets.delete(sock));
      });
      s.once('error', (e) => {
        status = { state: 'error', error: e.code === 'EADDRINUSE' ? `Port ${port} is in use by another program` : e.message, ip };
        resolve(false);
      });
      s.listen(port, ip, () => {
        server = s;
        boundIp = ip;
        boundTls = tls?.fingerprint ?? null;
        status = tls
          ? { state: 'listening', ip, https: true, hostname: tls.hostname, validTo: tls.validTo, url: `https://${tls.hostname}:${port}`, warning: tls.warning }
          : { state: 'listening', ip, https: false, url: `http://${ip}:${port}`, httpsError: tlsError };
        resolve(true);
      });
    });
  }

  function closeServer() {
    for (const st of streams) st.res.end();
    streams.clear();
    for (const sock of sockets) sock.destroy();
    sockets.clear();
    server?.close();
    server = null;
    boundIp = null;
    boundTls = null;
  }

  // Start (or re-bind if the Tailscale address changed, or appeared/disappeared).
  let tlsError = null;
  async function sync() {
    const ip = getBindAddress();
    let tls = null;
    tlsError = null;
    if (ip) {
      try {
        tls = await getTls();
        if (tls && !tls.ok) {
          tlsError = tls.error;
          tls = null;
        }
      } catch (e) {
        tlsError = e.message;
      }
    }
    // Nothing changed: same address, same certificate (or still plain HTTP)
    if (ip && ip === boundIp && server && (tls?.fingerprint ?? null) === boundTls) {
      if (status.state === 'listening' && !status.https) status.httpsError = tlsError;
      return;
    }
    closeServer();
    if (!ip) {
      status = { state: 'no-tailscale' };
      return;
    }
    await listen(ip, tls);
  }

  return {
    resync: () => sync(),
    async start() {
      await sync();
      clearInterval(watchTimer);
      watchTimer = setInterval(() => sync().catch(() => {}), 30_000);
      clearInterval(sweepTimer);
      sweepTimer = setInterval(sweep, SWEEP_MS);
      return status;
    },
    stop() {
      clearInterval(watchTimer);
      watchTimer = null;
      clearInterval(sweepTimer);
      sweepTimer = null;
      closeServer();
      status = { state: 'off' };
    },
    status: () => status,
    // Push to every open event stream (devices are re-checked, so a revoked phone stops hearing).
    push(event, data) {
      for (const s of [...streams]) {
        if (!handlers.deviceActive(s.deviceId)) {
          s.res.end();
          streams.delete(s);
          continue;
        }
        s.res.write(`event: ${event}\ndata: ${JSON.stringify(data ?? {})}\n\n`);
      }
    },
    dropDevice(deviceId) {
      for (const s of [...streams]) if (s.deviceId === deviceId) (s.res.end(), streams.delete(s));
    },
  };
}

module.exports = { createCompanionServer, resolveTailscaleIPv4, PORT };
