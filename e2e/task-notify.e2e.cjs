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
const notifications = (win) =>
  win.evaluate(() => window.muse.activity.list({ search: 'task_notified', limit: 100 }).then((r) => r.filter((e) => e.kind === 'task_notified')));

// B4: task-board events turn into durable notifications (through B1). Creating with no team pings
// Milk; blocking pings Milk with the reason. (The activity is logged whether or not the pane is up.)
test('task board pings: create notifies Milk, block notifies Milk with the reason', async () => {
  const muse = await createFakeMuse(4843);
  const { app, win } = await launchApp({ env: ENV });
  const browser = await chromium.launch();
  const phone = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await phone.newPage();
  try {
    await slotIds(win);
    await win.evaluate((u) => window.muse.settings.update({ museUrl: u }), muse.url);
    await win.evaluate(() => window.muse.companion.setEnabled(true));

    // Pair a device as Boo (so the default "ping Milk" target isn't the creator).
    await win.click('button:text-is("Settings")');
    await win.click('button:text-is("Pair a phone")');
    await win.waitForSelector('[aria-label="Pairing QR code"]');
    const url = await win.locator('[data-testid="pair-url"]').innerText();
    await page.goto(url);
    await page.fill('[aria-label="Name this phone"]', 'Boo box');
    await page.click('text=Pair this phone');
    await page.waitForSelector('[data-testid="strip"]');
    const token = await page.evaluate(() => localStorage.getItem('mm.deviceToken'));

    // Create a task with no team -> Milk is pinged (and Boo, the creator, is not).
    const created = await call('/api/tasks', { token, method: 'POST', json: { title: 'ship the editor' } });
    assert.equal(created.body.status, 'created');
    const id = created.body.task.id;
    const afterCreate = await waitFor(async () => (await notifications(win)).filter((e) => e.slotName === 'Milk' && /ship the editor/.test(e.detail)), {
      message: 'Milk notified of the new task',
    });
    assert.ok(afterCreate.length >= 1);

    // Block it with a reason -> Milk is pinged, carrying the reason.
    await call(`/api/tasks/${id}/status`, { token, method: 'POST', json: { status: 'blocked', reason: 'waiting on the API' } });
    const afterBlock = await waitFor(
      async () => (await notifications(win)).filter((e) => e.slotName === 'Milk' && /Reason: waiting on the API/.test(e.detail)),
      {
        message: 'Milk notified of the block with the reason',
      },
    );
    assert.ok(afterBlock.length >= 1);
  } finally {
    await page.close().catch(() => {});
    await browser.close().catch(() => {});
    await app.close();
    muse.close();
  }
});
