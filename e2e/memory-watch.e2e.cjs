const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, devices } = require('playwright');
const { createFakeMuse } = require('./fake-muse.cjs');
const { launchApp, slotIds, waitFor } = require('./helpers.cjs');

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
const watchPings = (win) =>
  win.evaluate(() => window.muse.activity.list({ search: 'memory_watch_ping', limit: 100 }).then((r) => r.filter((e) => e.kind === 'memory_watch_ping')));

// B5: a device follows a memory topic and is pinged when a matching entry is added — but never
// when it is the author of the change.
test('memory watches: a follower is pinged on a matching write, the author is not', async () => {
  const muse = await createFakeMuse(4863);
  const { app, win } = await launchApp({ env: ENV });
  const browser = await chromium.launch();
  const phone = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await phone.newPage();
  try {
    await slotIds(win);
    await win.evaluate((u) => window.muse.settings.update({ museUrl: u }), muse.url);
    await win.evaluate(() => window.muse.companion.setEnabled(true));

    // Device 1 = Cereal (the follower), paired through the UI.
    await win.click('button:text-is("Settings")');
    await win.click('button:text-is("Pair a phone")');
    await win.waitForSelector('[aria-label="Pairing QR code"]');
    const url = await win.locator('[data-testid="pair-url"]').innerText();
    await page.goto(url);
    await page.fill('[aria-label="Name this phone"]', 'Cereal box');
    await page.click('text=Pair this phone');
    await page.waitForSelector('[data-testid="strip"]');
    const cereal = await page.evaluate(() => localStorage.getItem('mm.deviceToken'));

    // Device 2 = Milk (the author), minted directly.
    const pairing = await win.evaluate(() => window.muse.companion.pair());
    const milk = (await call('/api/pair', { method: 'POST', json: { code: pairing.url.split('#pair=')[1], label: 'Milk box' } })).body.token;

    // Cereal follows "pricing"; Milk also follows it (to prove the author isn't self-pinged).
    assert.equal((await call('/api/memory/watch', { token: cereal, method: 'POST', json: { query: 'pricing' } })).body.status, 'added');
    await call('/api/memory/watch', { token: milk, method: 'POST', json: { query: 'pricing' } });
    assert.ok((await call('/api/memory/watches', { token: cereal })).body.some((w) => w.query === 'pricing'));

    // Milk writes a matching entry -> Cereal (follower) is pinged exactly once; Milk (author) is not.
    await call('/api/memory/add', { token: milk, method: 'POST', json: { kind: 'fact', text: 'the pricing model changed this quarter' } });
    const pings = await waitFor(async () => (await watchPings(win)).filter((e) => e.slotName === 'Cereal'), { message: 'Cereal pinged for the pricing write' });
    assert.equal(pings.length, 1);
    assert.equal((await watchPings(win)).filter((e) => e.slotName === 'Milk').length, 0); // author not pinged

    // A non-matching write pings nobody new.
    await call('/api/memory/add', { token: milk, method: 'POST', json: { kind: 'fact', text: 'the office is closed friday' } });
    assert.equal((await watchPings(win)).length, 1);

    // After unwatch, a matching write no longer pings Cereal.
    assert.equal((await call('/api/memory/unwatch', { token: cereal, method: 'POST', json: { query: 'pricing' } })).body.status, 'removed');
    await call('/api/memory/add', { token: milk, method: 'POST', json: { kind: 'decision', text: 'new pricing tiers approved' } });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await watchPings(win)).filter((e) => e.slotName === 'Cereal').length, 1); // still just the one
  } finally {
    await page.close().catch(() => {});
    await browser.close().catch(() => {});
    await app.close();
    muse.close();
  }
});
