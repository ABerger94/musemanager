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

// Comment threads: posting is a board write (trusted-only, author = the device), reading
// stays open. Over-length, Tier 3 and nonexistent-task posts reject; a comment pings the
// task's claimer/creator through the message queue.
test('task comments: trusted write with device-bound author, open read, rejections, claimer ping', async () => {
  const muse = await createFakeMuse(4865);
  const { app, win } = await launchApp({ env: ENV });
  const browser = await chromium.launch();
  const phone = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await phone.newPage();
  try {
    await slotIds(win);
    await win.evaluate((u) => window.muse.settings.update({ museUrl: u }), muse.url);
    await win.evaluate(() => window.muse.companion.setEnabled(true));

    // Pair a device as Boo (trusted by default), create + claim a task as Boo.
    await win.click('button:text-is("Settings")');
    await win.click('button:text-is("Pair a phone")');
    await win.waitForSelector('[aria-label="Pairing QR code"]');
    const url = await win.locator('[data-testid="pair-url"]').innerText();
    await page.goto(url);
    await page.fill('[aria-label="Name this phone"]', 'Boo box');
    await page.click('text=Pair this phone');
    await page.waitForSelector('[data-testid="strip"]');
    const token = await page.evaluate(() => localStorage.getItem('mm.deviceToken'));
    const created = await call('/api/tasks', { token, method: 'POST', json: { title: 'discuss the rollout' } });
    assert.equal(created.body.status, 'created');
    const id = created.body.task.id;
    assert.equal((await call(`/api/tasks/${id}/claim`, { token, method: 'POST' })).body.status, 'claimed');

    // Trusted post works, and the author is the device label — a body author is ignored.
    const posted = await call(`/api/tasks/${id}/comments`, { token, method: 'POST', json: { text: 'starting now', authorLabel: 'Milk VM' } });
    assert.equal(posted.body.status, 'added');
    assert.equal(posted.body.comment.authorLabel, 'Boo box');
    const thread = await call(`/api/tasks/${id}/comments`, { token });
    assert.equal(thread.status, 200);
    assert.equal(thread.body.comments.length, 1);
    assert.equal(thread.body.comments[0].text, 'starting now');

    // Rejections store nothing: over-length, Tier 3, nonexistent task.
    assert.equal((await call(`/api/tasks/${id}/comments`, { token, method: 'POST', json: { text: 'x'.repeat(2001) } })).body.status, 'too_long');
    assert.equal((await call(`/api/tasks/${id}/comments`, { token, method: 'POST', json: { text: 'we spent $5,000 on ads' } })).body.status, 'blocked');
    assert.equal((await call('/api/tasks/99999/comments', { token, method: 'POST', json: { text: 'hello?' } })).body.status, 'gone');
    assert.equal((await call('/api/tasks/99999/comments', { token })).status, 404);
    assert.equal((await call(`/api/tasks/${id}/comments`, { token })).body.comments.length, 1);

    // A comment from the desktop pings the claimer (Boo) through the message queue.
    await win.evaluate((tid) => window.muse.tasks.comment(tid, 'desktop checking in'), id);
    const pings = await waitFor(async () => (await notifications(win)).filter((e) => e.slotName === 'Boo' && /new comment/.test(e.detail)), {
      message: 'Boo notified of the desktop comment',
    });
    assert.ok(pings.length >= 1);

    // Untrusted: posting is forbidden, reading the thread still works.
    const devId = await win.evaluate(() => window.muse.companion.state().then((s) => s.devices[0].id));
    await win.evaluate((d) => window.muse.companion.setTrusted(d, false), devId);
    assert.equal((await call(`/api/tasks/${id}/comments`, { token, method: 'POST', json: { text: 'sneaky' } })).body.status, 'forbidden');
    const readBack = await call(`/api/tasks/${id}/comments`, { token });
    assert.equal(readBack.status, 200);
    assert.equal(readBack.body.comments.length, 2); // Boo's post + the desktop's, nothing sneaky
  } finally {
    await page.close().catch(() => {});
    await browser.close().catch(() => {});
    await app.close();
    muse.close();
  }
});
