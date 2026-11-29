const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFakeMuse } = require('./fake-muse.cjs');
const { launchApp, slotIds, state, waitFor } = require('./helpers.cjs');

test('files dropped, pasted or attached reach every account, whatever upload style its page uses', async () => {
  const muse = await createFakeMuse(4671);
  const { app, win } = await launchApp();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-files-'));
  fs.writeFileSync(path.join(dir, 'brief.txt'), 'Launch brief: ship on Friday');
  fs.writeFileSync(path.join(dir, 'numbers.csv'), 'week,signups\n1,40\n2,55\n');
  try {
    const id = await slotIds(win);
    await win.evaluate((u) => window.muse.settings.update({ museUrl: u }), muse.url);
    // One upload style per account
    await win.evaluate(
      ([ids, u]) =>
        Promise.all([
          window.muse.slots.update(ids.Boo, { museUrl: `${u}single` }),
          window.muse.slots.update(ids.Aeva, { museUrl: `${u}dynamic` }),
          window.muse.slots.update(ids.Cereal, { museUrl: `${u}drop` }),
        ]),
      [id, muse.url],
    );
    await win.evaluate((ids) => window.muse.settings.update({ panes: { count: 4, slotIds: ids } }), [id.Milk, id.Boo, id.Aeva, id.Cereal]);
    await win.click('button:text-is("Panes")');
    await waitFor(async () => (await state(win)).slots.every((s) => s.signedIn), { message: 'all signed in' });

    // 1) Attach button (file dialog answered automatically)
    await app.evaluate(({ dialog }, d) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [`${d}/brief.txt`, `${d}/numbers.csv`] });
    }, dir);
    await win.click('button:has-text("📎 Attach")');
    await waitFor(async () => (await win.locator('[data-testid="attachments"] li').count()) === 2, { message: 'picked files' });

    // 2) Paste a "screenshot" (no file on disk: the app saves it to its outbox)
    await win.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(['pasted clipboard text'], 'clip.txt', { type: 'text/plain' }));
      document.getElementById('broadcast-input').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await waitFor(async () => (await win.locator('[data-testid="attachments"] li').count()) === 3, { message: 'pasted file' });

    // 3) Drop onto the broadcast box (the same file twice is only listed once)
    await win.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(['dropped!'], 'dropped.md', { type: 'text/markdown' }));
      const box = document.querySelector('[data-testid="broadcast-box"]');
      for (const t of ['dragenter', 'dragover', 'drop']) box.dispatchEvent(new DragEvent(t, { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    await waitFor(async () => (await win.locator('[data-testid="attachments"] li').count()) === 4, { message: 'dropped file' });
    await win.click('[aria-label="Remove dropped.md"]');
    assert.equal(await win.locator('[data-testid="attachments"] li').count(), 3);

    await win.fill('#broadcast-input', 'Review these');
    await win.click('button:has-text("Send to 4")');
    await waitFor(async () => !(await win.locator('text=Sending…').count()), { timeout: 120000, message: 'broadcast' });
    const chips = await win.locator('[data-testid="targets"]').innerText();
    for (const n of ['Milk', 'Boo', 'Aeva', 'Cereal']) assert.match(chips, new RegExp(`${n}\\s*sent`), `${n} sent`);
    assert.equal(await win.locator('[data-testid="attachments"] li').count(), 0, 'attachments cleared after a clean send');

    // Every account got the text and all three files, with their real contents
    const msgs = muse.messages();
    assert.equal(msgs.length, 4);
    for (const m of msgs) {
      assert.equal(m[0].text, 'Review these');
      assert.deepEqual(
        m[0].files.map((f) => [f.name, f.head]).sort(),
        [
          ['brief.txt', 'Launch brief: ship on Friday'],
          ['clip.txt', 'pasted clipboard text'],
          ['numbers.csv', 'week,signups\n1,40\n2,55\n'],
        ],
      );
    }

    // History lists the files (names only)
    const b = (await win.evaluate(() => window.muse.broadcasts.list({})))[0];
    assert.deepEqual(b.attachments.map((f) => f.name).sort(), ['brief.txt', 'clip.txt', 'numbers.csv']);

    // Files with no message
    await win.click('button:text-is("None")');
    await win.locator('[data-testid="targets"] button:has-text("Milk")').click();
    await app.evaluate(({ dialog }, d) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [`${d}/brief.txt`] });
    }, dir);
    await win.click('button:has-text("📎 Attach")');
    await win.click('button:has-text("Send to 1")');
    await waitFor(async () => /Milk\s*unconfirmed/.test(await win.locator('[data-testid="targets"]').innerText()), { timeout: 60000, message: 'files-only send' });
    const milkMsgs = muse.messages().find((m) => m.length === 2);
    assert.deepEqual([milkMsgs[1].text, milkMsgs[1].files.map((f) => f.name)], ['', ['brief.txt']]);

    // Only files you added can be sent
    await assert.rejects(win.evaluate(() => window.muse.broadcast('x', [], ['/etc/hostname'])), /Attach button/);
  } finally {
    await app.close();
    muse.close();
  }
});
