const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, devices } = require('playwright');
const { createFakeMuse } = require('./fake-muse.cjs');
const { launchApp, slotIds, state, waitFor } = require('./helpers.cjs');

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

// Direct hand-offs (B1): a trusted device sends a message that is typed into the recipient's pane.
test('message API: trusted send delivers into the pane; auth, unknown target and hop limit enforced', async () => {
  const muse = await createFakeMuse(4833);
  const { app, win } = await launchApp({ env: ENV });
  const browser = await chromium.launch();
  const phone = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await phone.newPage();
  try {
    const id = await slotIds(win);
    await win.evaluate((u) => window.muse.settings.update({ museUrl: u }), muse.url);
    // Open the four panes so the recipient's chat is loaded and delivery can type into it.
    await win.evaluate((ids) => window.muse.settings.update({ panes: { count: 4, slotIds: ids } }), [id.Milk, id.Boo, id.Aeva, id.Cereal]);
    await win.click('button:text-is("Panes")');
    await waitFor(async () => (await state(win)).slots.every((s) => s.signedIn), { message: 'all signed in' });
    await win.evaluate(() => window.muse.companion.setEnabled(true));

    // Unauthenticated send is rejected.
    assert.equal((await call('/api/send', { method: 'POST', json: { to: ['Boo'], text: 'hi' } })).status, 401);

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

    // Trusted send to Boo is delivered into Boo's pane.
    const s = await call('/api/send', { token, method: 'POST', json: { to: ['Boo'], text: 'check these numbers' } });
    assert.equal(s.status, 200);
    assert.equal(s.body.status, 'ok');
    assert.equal(s.body.results[0].to, 'Boo');
    assert.equal(s.body.results[0].status, 'delivered');

    // An unknown target is reported, not delivered.
    const u = await call('/api/send', { token, method: 'POST', json: { to: ['Nobody'], text: 'x' } });
    assert.equal(u.body.results[0].status, 'unknown');

    // A hand-off past the hop limit is blocked.
    const hopped = await call('/api/send', { token, method: 'POST', json: { to: ['Boo'], text: 'loop', hop: 4 } });
    assert.equal(hopped.body.status, 'hop_limit');

    // Tier 3 (money on the un-gated path) is blocked before anything is stored.
    const money = await call('/api/send', { token, method: 'POST', json: { to: ['Boo'], text: 'we spent $5,000 on ads' } });
    assert.equal(money.body.status, 'blocked');
    assert.equal(money.body.category, 'money');

    // Inbox endpoint works for the paired device (delivered messages have drained).
    const inbox = await call('/api/inbox', { token });
    assert.equal(inbox.status, 200);
    assert.ok(Array.isArray(inbox.body.messages));

    // An untrusted device can't send.
    const devId = await win.evaluate(() => window.muse.companion.state().then((st) => st.devices[0].id));
    await win.evaluate((d) => window.muse.companion.setTrusted(d, false), devId);
    assert.equal((await call('/api/send', { token, method: 'POST', json: { to: ['Boo'], text: 'x' } })).body.status, 'forbidden');
  } finally {
    await page.close().catch(() => {});
    await browser.close().catch(() => {});
    await app.close();
    muse.close();
  }
});
