const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchApp, slotIds, waitFor } = require('./helpers.cjs');

const acks = (win) => win.evaluate(() => window.muse.activity.list({ search: 'file_ack', limit: 100 }));

// B3: when a file is picked up (moved into archive\) with a "from-<sender>_to-<agent>" name, the
// sender is told. A name that doesn't follow the convention logs file_ack_unmatched instead.
test('pickup confirm: archiving a from/to file pings the sender; off-convention names are logged', async () => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-shared-'));
  fs.mkdirSync(path.join(shared, 'to-boo'));
  fs.mkdirSync(path.join(shared, 'archive'));

  // First launch: turn folder-watch on and point it at the shared dir, then close.
  const first = await launchApp();
  const userData = first.userData;
  try {
    await slotIds(first.win);
    await first.win.evaluate((dir) => window.muse.settings.update({ folderWatch: true, sharedFolderPath: dir }), shared);
  } finally {
    await first.app.close();
  }

  // Relaunch: the watcher is now running against the shared dir.
  const second = await launchApp({ userData });
  try {
    // Boo picks up a file Milk sent -> it lands in archive\ with the from/to name -> Milk is pinged.
    fs.writeFileSync(path.join(shared, 'archive', '2026-12-02_brief_from-milk_to-boo.md'), 'done');
    const ack = await waitFor(
      async () => {
        const m = (await acks(second.win)).filter((e) => e.kind === 'file_ack' && e.slotName === 'Milk' && /from-milk_to-boo/.test(e.detail));
        return m.length ? m : null;
      },
      { message: 'Milk notified the file was picked up' },
    );
    assert.equal(ack.length, 1);

    // A file that doesn't follow the naming convention gets no confirmation, only a logged miss.
    fs.writeFileSync(path.join(shared, 'archive', 'random-notes.md'), 'x');
    const unmatched = await waitFor(
      async () => {
        const m = (await acks(second.win)).filter((e) => e.kind === 'file_ack_unmatched' && /random-notes/.test(e.detail));
        return m.length ? m : null;
      },
      { message: 'off-convention archive file logged as unmatched' },
    );
    assert.equal(unmatched.length, 1);
  } finally {
    await second.app.close();
    fs.rmSync(shared, { recursive: true, force: true });
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
