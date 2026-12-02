const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { chromium, devices } = require('playwright');
const { createFakeMuse } = require('./fake-muse.cjs');
const { launchApp, slotIds, state, waitFor } = require('./helpers.cjs');
const webpush = require('../electron/webpush.cjs');

const HOST = 'laptop.tail-test.ts.net';
const PUSH_PORT = 4739;

// A stand-in for the Tailscale CLI: reports a MagicDNS name and hands out a (self-signed) certificate.
function fakeTailscale(dir) {
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '90',
      '-subj',
      `/CN=${HOST}`,
      '-addext',
      `subjectAltName=DNS:${HOST}`,
      '-keyout',
      path.join(dir, 'k.pem'),
      '-out',
      path.join(dir, 'c.pem'),
    ],
    { stdio: 'ignore' },
  );
  const cli = path.join(dir, 'tailscale');
  fs.writeFileSync(
    cli,
    `#!/usr/bin/env node
const fs = require('fs'); const a = process.argv.slice(2);
if (a[0] === 'status') { console.log(JSON.stringify({ Self: { DNSName: '${HOST}.' }, CertDomains: ['${HOST}'] })); process.exit(0); }
if (a[0] === 'cert') { fs.copyFileSync(${JSON.stringify(path.join(dir, 'c.pem'))}, a[a.indexOf('--cert-file') + 1]); fs.copyFileSync(${JSON.stringify(path.join(dir, 'k.pem'))}, a[a.indexOf('--key-file') + 1]); process.exit(0); }
process.exit(1);`,
  );
  fs.chmodSync(cli, 0o755);
  return { cli, ca: fs.readFileSync(path.join(dir, 'c.pem')) };
}

// A stand-in push service: records every delivery (headers + encrypted body).
function fakePushService() {
  const got = [];
  let reply = 201;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      got.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(reply);
      res.end();
    });
  });
  return new Promise((r) => server.listen(PUSH_PORT, '127.0.0.1', () => r({ got, setReply: (c) => (reply = c), close: () => server.close() })));
}

const req = (method, p, { token, json, tls } = {}) =>
  new Promise((resolve) => {
    const body = json ? JSON.stringify(json) : null;
    const opts = {
      method,
      host: '127.0.0.1',
      port: 3939,
      path: p,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    };
    const lib = tls ? https : http;
    if (tls) Object.assign(opts, { servername: HOST, ca: tls, headers: { ...opts.headers, Host: `${HOST}:3939` } });
    const r = lib.request(opts, (res) => {
      const cert = res.socket?.getPeerCertificate?.()?.subject?.CN;
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve({ status: res.statusCode, body: d ? JSON.parse(d) : null, cert }));
    });
    r.on('error', (e) => resolve({ status: 'unreachable', error: e.message }));
    r.end(body);
  });

test('phone companion, round 2: HTTPS via Tailscale cert, push notifications, offline page, history/forward/accounts/brief', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-ts-'));
  const { cli, ca } = fakeTailscale(dir);
  const pushSvc = await fakePushService();
  const muse = await createFakeMuse(4731);
  const { app, win } = await launchApp({
    env: { MUSEMANAGER_TEST_COMPANION_BIND: '127.0.0.1', MUSEMANAGER_TEST_TAILSCALE_CLI: cli, MUSEMANAGER_TEST_PUSH_HOST: `127.0.0.1:${PUSH_PORT}` },
  });
  const browser = await chromium.launch();
  let httpsBrowser = null;
  try {
    const id = await slotIds(win);
    await win.evaluate((u) => window.muse.settings.update({ museUrl: u }), muse.url);
    await win.evaluate((ids) => window.muse.settings.update({ panes: { count: 2, slotIds: ids } }), [id.Milk, id.Boo]);
    await win.click('button:text-is("Panes")');
    await waitFor(async () => (await state(win)).slots.filter((s) => s.signedIn).length === 2, { message: 'signed in' });
    await win.evaluate(() => window.muse.companion.setEnabled(true));

    // ---- HTTPS with the Tailscale certificate
    let cs = await win.evaluate(() => window.muse.companion.setHttps(true));
    assert.equal(cs.status.https, true);
    assert.equal(cs.status.url, `https://${HOST}:3939`);
    const h = await req('GET', '/api/health', { tls: ca });
    assert.equal(h.status, 200);
    assert.equal(h.cert, HOST, 'serves the tailnet-name certificate');
    assert.equal((await req('GET', '/api/health')).status, 'unreachable', 'no plain http while https is on');
    const pairHttps = await win.evaluate(() => window.muse.companion.pair());
    assert.match(pairHttps.url, new RegExp(`^https://${HOST.replace(/\./g, '\\.')}:3939/#pair=`));
    // A phone browser opens the https page (pretending the name resolves to this machine)
    // (no proxy env: a machine's outbound proxy must not get the tailnet name)
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/proxy/i.test(k)));
    httpsBrowser = await chromium.launch({ env, args: [`--host-resolver-rules=MAP ${HOST} 127.0.0.1`, '--no-proxy-server'] });
    const sp = await (await httpsBrowser.newContext({ ...devices['iPhone 13'], ignoreHTTPSErrors: true })).newPage();
    await sp.goto(pairHttps.url);
    await sp.click('text=Pair this phone');
    await sp.waitForSelector('[data-testid="strip"] >> text=Milk');
    await httpsBrowser.close();
    // Back to http for the rest (the test browser can't trust a self-signed cert for service workers)
    cs = await win.evaluate(() => window.muse.companion.setHttps(false));
    assert.equal(cs.status.url, 'http://127.0.0.1:3939');

    // ---- Pair the phone used for the rest
    const ctx = await browser.newContext({ ...devices['iPhone 13'] });
    const page = await ctx.newPage();
    const { url } = await win.evaluate(() => window.muse.companion.pair());
    await page.goto(url);
    await page.click('text=Pair this phone');
    await page.waitForSelector('[data-testid="strip"] >> text=Milk');
    const token = await page.evaluate(() => localStorage.getItem('mm.deviceToken'));

    // ---- Push: subscribe with keys only this "phone" holds
    const ua = crypto.createECDH('prime256v1');
    ua.generateKeys();
    const keys = { publicKey: ua.getPublicKey('base64url'), privateKey: ua.getPrivateKey('base64url'), auth: crypto.randomBytes(16).toString('base64url') };
    const endpoint = `http://127.0.0.1:${PUSH_PORT}/push/abc`;
    assert.equal(
      (
        await req('POST', '/api/push/subscribe', {
          token,
          json: { subscription: { endpoint: 'https://evil.example/x', keys: { p256dh: keys.publicKey, auth: keys.auth } } },
        })
      ).status,
      400,
      'only real push services',
    );
    const sub = await req('POST', '/api/push/subscribe', {
      token,
      json: { subscription: { endpoint, keys: { p256dh: keys.publicKey, auth: keys.auth } }, prefs: { signouts: false } },
    });
    assert.deepEqual(sub.body.prefs, { replies: true, approvals: true, flows: true, signouts: false });
    const vapidPublic = (await req('GET', '/api/push/key', { token })).body.publicKey;
    const opened = (n) => {
      const p = pushSvc.got[n];
      const [, t, k] = p.headers.authorization.match(/^vapid t=([^,]+), k=(.+)$/);
      assert.equal(k, vapidPublic);
      const [hd, cl, sig] = t.split('.');
      const pub = Buffer.from(k, 'base64url');
      const key = crypto.createPublicKey({
        key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') },
        format: 'jwk',
      });
      assert.ok(
        crypto.verify('sha256', Buffer.from(`${hd}.${cl}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')),
        'VAPID signature verifies',
      );
      assert.equal(JSON.parse(Buffer.from(cl, 'base64url')).aud, `http://127.0.0.1:${PUSH_PORT}`);
      assert.equal(p.headers['content-encoding'], 'aes128gcm');
      return { ...JSON.parse(webpush.decrypt(p.body, keys)), urgency: p.headers.urgency };
    };

    const t1 = await req('POST', '/api/push/test', { token });
    assert.equal(t1.body.ok, true);
    assert.deepEqual(opened(0), { kind: 'test', title: 'Muse Manager', body: 'Notifications are working.', tag: 'test', url: '/', urgency: 'normal' });

    // A reply to a broadcast -> "Milk replied" (no reply text unless the preview setting is on)
    await win.evaluate((m) => window.muse.broadcast('Ping from the laptop', [m]), id.Milk);
    await waitFor(() => pushSvc.got.length >= 2, { timeout: 30000, message: 'reply notification' });
    const n1 = opened(1);
    assert.equal(n1.title, 'Milk replied');
    assert.equal(n1.body, 'Open to read the reply.');
    assert.equal(n1.url, '/#tab=replies');

    // A flow waiting for approval -> urgent notification; its end -> another
    const flow = await win.evaluate(
      (m) => window.muse.flows.save({ name: 'Pocket flow', steps: [{ type: 'ask', agents: [m], prompt: 'hi {{input}}' }], options: { approval: 'each' } }),
      id.Milk,
    );
    const runId = await win.evaluate((f) => window.muse.runs.start({ flowId: f, input: 'there' }), flow.id);
    await waitFor(() => pushSvc.got.length >= 3, { message: 'approval notification' });
    const n2 = opened(2);
    assert.deepEqual([n2.kind, n2.title, n2.urgency, n2.url], ['approvals', 'A flow needs your OK', 'high', `/#tab=flows&run=${runId}`]);
    await req('POST', `/api/runs/${runId}/decide`, { token, json: { action: 'approve' } });
    await waitFor(() => pushSvc.got.some((g, i) => i >= 3 && opened(i).kind === 'flows'), { timeout: 30000, message: 'flow finished notification' });
    assert.equal(pushSvc.got.map((g, i) => opened(i)).find((x) => x.kind === 'flows').title, 'Pocket flow finished');

    // The push service says the subscription is gone -> it's dropped
    pushSvc.setReply(410);
    await req('POST', '/api/push/test', { token });
    assert.equal((await req('GET', '/api/push', { token })).body.on, false);
    pushSvc.setReply(201);

    // ---- New phone features
    // Templates in the Send box
    await win.evaluate(() => window.muse.templates.save({ name: 'Standup', body: 'Two-line standup please' }));
    await page.reload();
    await page.waitForSelector('[aria-label="Template"]');
    await page.selectOption('[aria-label="Template"]', { label: 'Standup' });
    assert.equal(await page.inputValue('[aria-label="Message"]'), 'Two-line standup please');

    // Account sheet -> "Send only to Boo"
    await page.click('[data-testid="strip"] button:has-text("Boo")');
    await page.waitForSelector('.sheet >> text=Send only to Boo');
    await page.click('text=Send only to Boo');
    assert.deepEqual(
      await page.evaluate(() =>
        [...document.querySelectorAll('[data-testid="targets"] [aria-pressed="true"]')].map((b) => {
          // Read the account name only — the chip also contains a decorative avatar initial.
          const c = b.cloneNode(true);
          c.querySelectorAll('.avatar, .avatar-initial').forEach((a) => a.remove());
          return c.textContent.trim();
        }),
      ),
      ['Boo'],
    );

    // History + comparison, then forward Milk's reply to Boo, and use it as a prompt
    await page.click('nav.tabs >> text=Replies');
    await page.click('.seg >> text=Broadcasts');
    await page.click('[data-testid="history"] >> text=Ping from the laptop');
    await page.waitForSelector('[data-testid="compare"] [data-slot="Milk"] >> text=Answer #1');
    await page.click('[data-testid="compare"] [data-slot="Milk"] >> text=Forward…');
    await page.click('.sheet button:has-text("Boo")');
    await page.click('.sheet >> text=Forward to 1');
    await waitFor(() => muse.inboxes().some((m) => m.some((x) => x.startsWith('From Milk:\n\nAnswer #1 to "Ping from the laptop"'))), {
      message: 'forwarded to Boo',
    });
    await page.click('[data-testid="compare"] [data-slot="Milk"] >> text=Use as prompt');
    assert.match(await page.inputValue('[aria-label="Message"]'), /^Answer #1 to "Ping from the laptop"/);

    // More tab: approve a brief suggestion from the phone
    await win.evaluate((b) => window.muse.broadcast('notes\nECHO BRIEF+: Pricing is $12/month', [b]), id.Boo);
    await waitFor(async () => (await state(win)).proposals.length === 1, { message: 'proposal' });
    await page.click('nav.tabs >> text=More');
    await page.waitForSelector('[data-testid="brief"] >> text=Pricing is $12/month');
    await page.click('[data-testid="brief"] button:text-is("Add")');
    await waitFor(async () => /Pricing is \$12\/month/.test((await state(win)).settings.brief), { message: 'brief updated from phone' });
    assert.match(await page.locator('[data-testid="more"]').innerText(), /Turn on/);

    // ---- Offline page: the service worker keeps the page; with the laptop gone it still opens
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.evaluate(() => navigator.serviceWorker.controller !== null);
    await win.evaluate(() => window.muse.companion.setEnabled(false)); // (also revokes this phone)
    await page.reload();
    await page.waitForSelector('[data-conn="unreachable"]', { timeout: 20000 });
  } finally {
    await httpsBrowser?.close().catch(() => {});
    await browser.close();
    await app.close();
    muse.close();
    pushSvc.close();
  }
});
