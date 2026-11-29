const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { chromium, devices } = require('playwright');
const { _electron } = require('playwright');
const path = require('node:path');
const { createFakeMuse } = require('./fake-muse.cjs');
const { launchApp, slotIds, state, waitFor } = require('./helpers.cjs');

const BASE = 'http://127.0.0.1:3939';
const ENV = { MUSEMANAGER_TEST_COMPANION_BIND: '127.0.0.1' };
const call = async (p, { token, method = 'GET', json, headers = {}, body } = {}) => {
  try {
    const r = await fetch(BASE + p, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(json ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: json ? JSON.stringify(json) : body,
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch {
    return { status: 'unreachable' };
  }
};
const withHost = (host) =>
  new Promise((resolve) =>
    http.get({ host: '127.0.0.1', port: 3939, path: '/api/health', headers: { Host: host } }, (r) => resolve(r.statusCode)).on('error', () => resolve('err')),
  );

test('phone companion: pairing, broadcast, live replies, flows from the phone, revocation, kill switch', async () => {
  const muse = await createFakeMuse(4701);
  let { app, win, userData } = await launchApp({ env: ENV });
  const browser = await chromium.launch();
  const phone = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await phone.newPage();
  try {
    const id = await slotIds(win);
    await win.evaluate((u) => window.muse.settings.update({ museUrl: u }), muse.url);
    await win.evaluate((ids) => window.muse.settings.update({ panes: { count: 2, slotIds: ids } }), [id.Milk, id.Boo]);
    await win.click('button:text-is("Panes")');
    await waitFor(async () => (await state(win)).slots.filter((s) => s.signedIn).length === 2, { message: 'signed in' });

    // Off by default: nothing listening
    assert.equal((await call('/api/health')).status, 'unreachable');
    let cs = await win.evaluate(() => window.muse.companion.setEnabled(true));
    assert.equal(cs.status.state, 'listening');
    assert.equal(cs.status.url, BASE);
    assert.deepEqual((await call('/api/health')).body, { ok: true, app: 'Muse Manager', paired: false });
    assert.equal((await call('/api/state')).status, 401);
    assert.equal(await withHost('evil.example:3939'), 421, 'other hostnames are refused');

    // 1. Pair once (desktop shows a QR/link; the phone opens it)
    await win.click('button:text-is("Settings")');
    await win.click('button:text-is("Pair a phone")');
    await win.waitForSelector('[aria-label="Pairing QR code"]');
    const url = await win.locator('[data-testid="pair-url"]').innerText();
    assert.match(url, /^http:\/\/127\.0\.0\.1:3939\/#pair=[\w-]{20,}$/);
    await page.goto(url);
    await page.fill('[aria-label="Name this phone"]', 'Alek iPhone');
    await page.click('text=Pair this phone');
    await page.waitForSelector('[data-testid="strip"] >> text=Milk');
    assert.equal(new URL(page.url()).hash, '', 'used code removed from the address bar');
    const token = await page.evaluate(() => localStorage.getItem('mm.deviceToken'));
    assert.equal((await call('/api/pair', { method: 'POST', json: { code: url.split('#pair=')[1], label: 'x' } })).status, 400, 'pairing code is single-use');
    await win.waitForSelector('[data-testid="devices"] >> text=Alek iPhone');
    await win.keyboard.press('Escape');

    // 2. Broadcast from the phone lands in Milk's pane; 3. the reply shows up live
    await page.click('[data-testid="targets"] >> text=Milk');
    await page.fill('[aria-label="Message"]', 'Hello from the phone');
    await page.click('#sendBtn');
    await page.waitForSelector('[data-testid="result"] >> text=Milk');
    await waitFor(() => muse.inboxes().some((m) => m.includes('Hello from the phone')), { message: 'message in pane' });
    await page.click('nav.tabs >> text=Replies');
    await page.waitForSelector('[data-slot="Milk"] >> text=Answer #1 to "Hello from the phone"', { timeout: 30000 }); // no reload: pushed over the event stream
    await page.waitForSelector('[data-testid="result"] >> text=replied').catch(() => {}); // (on the Send tab)

    // Attachments: upload, then reference by id; risky types refused
    const up = await call('/api/attachments', {
      token,
      method: 'POST',
      body: 'phone notes',
      headers: { 'Content-Type': 'text/plain', 'X-Filename': 'notes.txt' },
    });
    assert.equal(up.status, 200);
    assert.equal(
      (await call('/api/attachments', { token, method: 'POST', body: 'MZ', headers: { 'Content-Type': 'application/x-msdownload', 'X-Filename': 'evil.exe' } }))
        .status,
      415,
    );
    // Idempotent send: the same key twice is one broadcast
    const key = { 'Idempotency-Key': 'tap-1' };
    const b1 = await call('/api/broadcast', {
      token,
      method: 'POST',
      headers: key,
      json: { targets: [id.Boo], text: 'With a file', attachmentId: up.body.attachmentId },
    });
    const b2 = await call('/api/broadcast', {
      token,
      method: 'POST',
      headers: key,
      json: { targets: [id.Boo], text: 'With a file', attachmentId: up.body.attachmentId },
    });
    assert.equal(b1.status, 200);
    assert.equal(b1.body.broadcastId, b2.body.broadcastId);
    assert.deepEqual(
      b1.body.targets.map((t) => [t.name, t.status]),
      [['Boo', 'queued']],
    );
    await waitFor(async () => (await call(`/api/broadcasts/${b1.body.broadcastId}`, { token })).body.targets[0].status === 'replied', {
      timeout: 30000,
      message: 'Boo replied',
    });
    const booMsgs = muse.messages().find((m) => m.some((x) => x.text === 'With a file'));
    assert.equal(booMsgs.filter((x) => x.text === 'With a file').length, 1, 'double tap sent once');
    assert.deepEqual(
      booMsgs.find((x) => x.text === 'With a file').files.map((f) => [f.name, f.head]),
      [['notes.txt', 'phone notes']],
    );
    assert.equal((await call('/api/broadcast', { token, method: 'POST', json: { targets: [], text: 'x' } })).body.error, 'Pick at least one account');

    // 4. Flow started on the desktop, approved and then stopped from the phone
    const flow = await win.evaluate(
      ([m, b]) =>
        window.muse.flows.save({
          name: 'Phone test',
          steps: [
            { type: 'ask', agents: [m], prompt: 'Step one: {{input}}' },
            { type: 'ask', agents: [b], prompt: 'Step two: {{previous}}' },
          ],
          options: { approval: 'each' },
        }),
      [id.Milk, id.Boo],
    );
    const runId = await win.evaluate((f) => window.muse.runs.start({ flowId: f, input: 'go' }), flow.id);
    await page.click('nav.tabs >> text=Flows');
    await page.waitForSelector('[data-testid="approval"]');
    await page.click('[data-testid="approval"] button:text-is("Send")');
    await waitFor(async () => (await win.evaluate((r) => window.muse.runs.get(r), runId)).events.some((e) => e.kind === 'reply'), {
      timeout: 30000,
      message: 'step one replied',
    });
    await page.waitForSelector('[data-testid="approval"] >> text=Boo', { timeout: 20000 });
    await page.click('[data-testid="active-run"] button:text-is("Stop")');
    await waitFor(async () => (await win.evaluate((r) => window.muse.runs.get(r), runId)).status === 'stopped', { message: 'run halted from the phone' });
    await page.waitForSelector('[data-testid="run-status"] >> text=stopped');
    assert.deepEqual((await call(`/api/runs/${runId}/stop`, { token, method: 'POST' })).body, { ok: true, alreadyFinished: true }, 'stop is idempotent');
    // Run from the phone, double-tapped: one run
    const r1 = await call(`/api/flows/${flow.id}/run`, { token, method: 'POST', headers: { 'Idempotency-Key': 'run-1' }, json: { input: 'x' } });
    const r2 = await call(`/api/flows/${flow.id}/run`, { token, method: 'POST', headers: { 'Idempotency-Key': 'run-1' }, json: { input: 'x' } });
    assert.equal(r1.body.runId, r2.body.runId);
    assert.deepEqual((await call(`/api/flows/${flow.id}/stop`, { token, method: 'POST' })).body, { ok: true, stopped: 1 });

    // Every phone action is logged with the device label, never the token
    const log = await win.evaluate(() => window.muse.activity.list({ search: 'Alek iPhone', limit: 100 }));
    assert.ok(
      log.some((a) => /broadcast to Milk/.test(a.detail)) &&
        log.some((a) => /approved a flow step/.test(a.detail)) &&
        log.some((a) => /stopped run/.test(a.detail)),
    );
    assert.ok(!JSON.stringify(await win.evaluate(() => window.muse.activity.list({ limit: 500 }))).includes(token));

    // 6. Revoke one phone -> 401 and the phone says so; a second phone stays paired across a restart
    const pair2 = await win.evaluate(() => window.muse.companion.pair());
    const p2 = await call('/api/pair', { method: 'POST', json: { code: pair2.url.split('#pair=')[1], label: 'iPad' } });
    const token2 = p2.body.token;
    const dev = (await win.evaluate(() => window.muse.companion.state())).devices.find((d) => d.label === 'Alek iPhone');
    await win.evaluate((d) => window.muse.companion.revoke(d), dev.id);
    assert.deepEqual(await call('/api/state', { token }), { status: 401, body: { error: 'revoked' } });
    assert.equal((await call('/api/health', { token })).status, 401);
    await page.reload();
    await page.waitForSelector('[data-conn="revoked"]');

    // 5. Laptop unreachable (app closed / Tailscale down) looks different from revoked
    await page.evaluate((t) => localStorage.setItem('mm.deviceToken', t), token2);
    await page.reload();
    await page.waitForSelector('[data-testid="strip"] >> text=Milk');
    await app.close();
    await page.waitForSelector('[data-conn="unreachable"]', { timeout: 20000 });

    // Restart: the pairing and the revocation both survive; the companion comes back on by itself
    app = await _electron.launch({
      executablePath: require('electron'),
      args: ['--no-sandbox', '--password-store=basic', path.join(__dirname, '..')],
      env: { ...process.env, MUSEMANAGER_USER_DATA: userData, MUSEMANAGER_TEST_INSECURE_SECRETS: '1', ...ENV },
    });
    win = await app.firstWindow();
    await win.waitForSelector('text=Milk');
    await waitFor(async () => (await call('/api/state', { token: token2 })).status === 200, { message: 'iPad still paired after restart' });
    assert.deepEqual(await call('/api/state', { token }), { status: 401, body: { error: 'revoked' } });
    await page.waitForSelector('[data-testid="strip"] >> text=Milk', { timeout: 20000 }); // phone reconnects by itself

    // Kill switch: turning the companion off revokes every phone, and nothing listens
    await win.evaluate(() => window.muse.companion.setEnabled(false));
    assert.equal((await call('/api/health')).status, 'unreachable');
    await win.evaluate(() => window.muse.companion.setEnabled(true));
    assert.deepEqual(await call('/api/state', { token: token2 }), { status: 401, body: { error: 'revoked' } });
  } finally {
    await browser.close();
    await app.close().catch(() => {});
    muse.close();
  }
});
