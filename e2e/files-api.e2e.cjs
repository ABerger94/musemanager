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
const sendFile = async (token, id, to, { attest = true } = {}) => {
  const r = await fetch(`${BASE}/api/files/${id}/send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(attest ? { 'X-Tier3-Attest': '1' } : {}) },
    body: JSON.stringify({ to }),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const upload = async (token, name, body, { attest = true } = {}) => {
  const r = await fetch(`${BASE}/api/files`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/octet-stream',
      'X-Filename': encodeURIComponent(name),
      ...(attest ? { 'X-Tier3-Attest': '1' } : {}),
    },
    body,
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};

// B2: the shared files shelf. Upload/list are open to any paired device; download and send need
// trust; Tier 3 is scanned on upload; a file sent to a closed pane reports no-pane (not queued).
test('files API: upload, list, download (trusted), Tier 3 block, send no-pane vs live pane', async () => {
  const muse = await createFakeMuse(4853);
  const { app, win } = await launchApp({ env: ENV });
  const browser = await chromium.launch();
  const phone = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await phone.newPage();
  try {
    const id = await slotIds(win);
    await win.evaluate((u) => window.muse.settings.update({ museUrl: u }), muse.url);
    await win.evaluate(() => window.muse.companion.setEnabled(true));

    // Unauthenticated access is rejected.
    assert.equal((await call('/api/files')).status, 401);

    // Pair a device (trusted by default).
    await win.click('button:text-is("Settings")');
    await win.click('button:text-is("Pair a phone")');
    await win.waitForSelector('[aria-label="Pairing QR code"]');
    const url = await win.locator('[data-testid="pair-url"]').innerText();
    await page.goto(url);
    await page.fill('[aria-label="Name this phone"]', 'Boo box');
    await page.click('text=Pair this phone');
    await page.waitForSelector('[data-testid="strip"]');
    const token = await page.evaluate(() => localStorage.getItem('mm.deviceToken'));

    // Upload needs the attestation header.
    assert.equal((await upload(token, 'notes.txt', Buffer.from('hello team'), { attest: false })).status, 400);

    // Upload a text file; it lands on the shelf with the device as the source.
    const up = await upload(token, 'notes.txt', Buffer.from('hello team'));
    assert.equal(up.status, 200);
    assert.equal(up.body.status, 'ok');
    const fileId = up.body.id;
    const list = await call('/api/files', { token });
    const entry = list.body.find((f) => f.id === fileId);
    assert.ok(entry && entry.name === 'notes.txt' && entry.size === 10 && entry.source === 'Boo box');

    // Metadata is readable; the bytes download for a trusted device.
    assert.equal((await call(`/api/files/${fileId}?meta=1`, { token })).body.name, 'notes.txt');
    const dl = await fetch(`${BASE}/api/files/${fileId}`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(await dl.text(), 'hello team');

    // Tier 3 (money) in text contents is blocked on upload.
    const blocked = await upload(token, 'budget.txt', Buffer.from('we spent $5,000 on ads'));
    assert.equal(blocked.status, 422);
    assert.equal(blocked.body.status, 'blocked');
    assert.equal(blocked.body.where, 'contents');

    // Send to Boo while no pane is open -> no-pane (files are not queued, unlike text messages).
    const noPane = await sendFile(token, fileId, ['Boo']);
    assert.equal(noPane.status, 200);
    assert.equal(noPane.body.results[0].status, 'no-pane');
    // send also requires the attestation header.
    const noAttest = await fetch(`${BASE}/api/files/${fileId}/send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: ['Boo'] }),
    });
    assert.equal(noAttest.status, 400);

    // Open the panes, then the same send is delivered into Boo's live pane. (Close the pairing
    // dialog first so it doesn't intercept the tab click.)
    await win.keyboard.press('Escape');
    await win.evaluate((ids) => window.muse.settings.update({ panes: { count: 4, slotIds: ids } }), [id.Milk, id.Boo, id.Aeva, id.Cereal]);
    await win.click('button:text-is("Panes")');
    await waitFor(async () => (await state(win)).slots.every((s) => s.signedIn), { message: 'all signed in' });
    const sent = await sendFile(token, fileId, ['Boo']);
    assert.equal(sent.body.results[0].status, 'sent');

    // An untrusted device can list, but can't download or send.
    const devId = await win.evaluate(() => window.muse.companion.state().then((st) => st.devices[0].id));
    await win.evaluate((d) => window.muse.companion.setTrusted(d, false), devId);
    assert.equal((await call('/api/files', { token })).status, 200); // list still open
    assert.equal((await fetch(`${BASE}/api/files/${fileId}`, { headers: { Authorization: `Bearer ${token}` } })).status, 403); // download forbidden
    assert.equal((await sendFile(token, fileId, ['Boo'])).body.status, 'forbidden'); // send forbidden (attest sent; trust missing)
  } finally {
    await page.close().catch(() => {});
    await browser.close().catch(() => {});
    await app.close();
    muse.close();
  }
});
