const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { chromium, devices } = require('playwright');
const { createFakeMuse } = require('./fake-muse.cjs');
const { launchApp, slotIds } = require('./helpers.cjs');

const BASE = 'http://127.0.0.1:3939';
const ENV = { MUSEMANAGER_TEST_COMPANION_BIND: '127.0.0.1' };
const call = async (p, { token, method = 'GET', json } = {}) => {
  try {
    const r = await fetch(BASE + p, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(json ? { 'Content-Type': 'application/json' } : {}) },
      body: json ? JSON.stringify(json) : undefined,
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch {
    return { status: 'unreachable' };
  }
};

// The pull-model memory API: agents read/write over the token-authed companion server.
test('memory API: auth, trusted direct write, search, supersede, collision, money block', async () => {
  const muse = await createFakeMuse(4811);
  const { app, win } = await launchApp({ env: ENV });
  const browser = await chromium.launch();
  const phone = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await phone.newPage();
  try {
    await slotIds(win);
    await win.evaluate((u) => window.muse.settings.update({ museUrl: u }), muse.url);
    await win.evaluate(() => window.muse.companion.setEnabled(true));

    // Every memory endpoint rejects an unauthenticated request.
    assert.equal((await call('/api/memory/search?q=x')).status, 401);
    assert.equal((await call('/api/memory/add', { method: 'POST', json: { kind: 'fact', text: 'x' } })).status, 401);

    // Pair a device to get a token (trusted by default).
    await win.click('button:text-is("Settings")');
    await win.click('button:text-is("Pair a phone")');
    await win.waitForSelector('[aria-label="Pairing QR code"]');
    const url = await win.locator('[data-testid="pair-url"]').innerText();
    await page.goto(url);
    await page.fill('[aria-label="Name this phone"]', 'Milk box');
    await page.click('text=Pair this phone');
    await page.waitForSelector('[data-testid="strip"]');
    const token = await page.evaluate(() => localStorage.getItem('mm.deviceToken'));

    // Trusted direct write lands active; author is the device label, not caller-supplied.
    const a = await call('/api/memory/add', { token, method: 'POST', json: { kind: 'decision', text: 'ship the editor flow on Friday', author: 'spoofed' } });
    assert.equal(a.status, 200);
    assert.equal(a.body.status, 'added');
    assert.equal(a.body.entry.authorLabel, 'Milk box');

    // Search finds it.
    const s = await call('/api/memory/search?q=editor', { token });
    assert.ok(Array.isArray(s.body) && s.body.some((e) => /editor flow/.test(e.text)));

    // A near-duplicate direct write is surfaced, not written twice.
    const c = await call('/api/memory/add', { token, method: 'POST', json: { kind: 'decision', text: 'ship the editor flow on Friday' } });
    assert.equal(c.body.status, 'collision');

    // Supersede: one active, old deactivated, linked.
    const sup = await call('/api/memory/supersede', {
      token,
      method: 'POST',
      json: { id: a.body.entry.id, kind: 'decision', text: 'ship the editor flow on Monday' },
    });
    assert.equal(sup.body.status, 'superseded');
    const got = await call(`/api/memory/${a.body.entry.id}`, { token });
    assert.equal(got.body.entry.status, 'superseded');
    assert.ok(got.body.history.length >= 2);

    // Money is blocked on the direct (un-gated) path.
    const money = await call('/api/memory/add', { token, method: 'POST', json: { kind: 'fact', text: 'we spent $5,000 on ads' } });
    assert.equal(money.body.status, 'blocked');
    assert.equal(money.body.category, 'money');

    // The muse-memory CLI: pair (stores a token in its own config), then read via that config.
    const cfgPath = path.join(os.tmpdir(), `mm-cli-${Date.now()}.json`);
    const cli = (args) => execFileSync('node', ['bin/muse-memory.js', ...args], { env: { ...process.env, MUSE_MEMORY_CONFIG: cfgPath }, encoding: 'utf8' });
    const pairing = await win.evaluate(() => window.muse.companion.pair());
    const code = pairing.url.split('#pair=')[1];
    assert.match(cli(['pair', '--code', code, '--label', 'CLI agent', '--url', 'http://127.0.0.1:3939']), /Paired as "CLI agent"/);
    assert.ok(JSON.parse(fs.readFileSync(cfgPath, 'utf8')).token, 'CLI stored a token in its config');
    assert.match(cli(['search', 'editor']), /editor flow/); // reads url+token from the saved config, no env
    fs.unlinkSync(cfgPath);
  } finally {
    await page.close().catch(() => {});
    await browser.close().catch(() => {});
    await app.close();
    muse.close();
  }
});
