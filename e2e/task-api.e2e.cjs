const { test } = require('node:test');
const assert = require('node:assert/strict');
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

// Writing to the task board (create/claim/status) is trusted-only; reading the list stays open.
test('task API: writes require a trusted device, reads stay open', async () => {
  const muse = await createFakeMuse(4821);
  const { app, win } = await launchApp({ env: ENV });
  const browser = await chromium.launch();
  const phone = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await phone.newPage();
  try {
    await slotIds(win);
    await win.evaluate((u) => window.muse.settings.update({ museUrl: u }), muse.url);
    await win.evaluate(() => window.muse.companion.setEnabled(true));

    // Unauthenticated writes are rejected before trust is even considered.
    assert.equal((await call('/api/tasks', { method: 'POST', json: { title: 'x' } })).status, 401);

    // Pair a device (trusted by default).
    await win.click('button:text-is("Settings")');
    await win.click('button:text-is("Pair a phone")');
    await win.waitForSelector('[aria-label="Pairing QR code"]');
    const url = await win.locator('[data-testid="pair-url"]').innerText();
    await page.goto(url);
    await page.fill('[aria-label="Name this phone"]', 'Milk box');
    await page.click('text=Pair this phone');
    await page.waitForSelector('[data-testid="strip"]');
    const token = await page.evaluate(() => localStorage.getItem('mm.deviceToken'));

    // Trusted: create, claim and status all work.
    const created = await call('/api/tasks', { token, method: 'POST', json: { title: 'ship the editor flow' } });
    assert.equal(created.status, 200);
    assert.equal(created.body.status, 'created');
    const id = created.body.task.id;
    assert.equal((await call(`/api/tasks/${id}/claim`, { token, method: 'POST' })).body.status, 'claimed');
    assert.equal((await call(`/api/tasks/${id}/status`, { token, method: 'POST', json: { status: 'done' } })).body.status, 'ok');

    // Mark the device untrusted (as the desktop would for a phone).
    const devId = await win.evaluate(() => window.muse.companion.state().then((s) => s.devices[0].id));
    await win.evaluate((d) => window.muse.companion.setTrusted(d, false), devId);

    // Untrusted: create, claim and status are all forbidden.
    assert.equal((await call('/api/tasks', { token, method: 'POST', json: { title: 'sneaky' } })).body.status, 'forbidden');
    assert.equal((await call(`/api/tasks/${id}/claim`, { token, method: 'POST' })).body.status, 'forbidden');
    assert.equal((await call(`/api/tasks/${id}/status`, { token, method: 'POST', json: { status: 'open' } })).body.status, 'forbidden');

    // ...but reading the list still works for a paired-but-untrusted device.
    const list = await call('/api/tasks', { token });
    assert.equal(list.status, 200);
    assert.ok(Array.isArray(list.body) && list.body.some((t) => t.id === id));
  } finally {
    await page.close().catch(() => {});
    await browser.close().catch(() => {});
    await app.close();
    muse.close();
  }
});
