const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchApp, slotIds, waitFor } = require('./helpers.cjs');

// A file that lands in an agent's inbox while the app is CLOSED was previously seeded as "seen"
// at next startup and never announced. The catch-up ping fixes that: on startup, each agent is
// pinged once about whatever is still sitting in their inbox.
test('folder catch-up: a file present at startup produces exactly one ping', async () => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-shared-'));
  fs.mkdirSync(path.join(shared, 'to-boo'));
  fs.mkdirSync(path.join(shared, 'common'));
  fs.writeFileSync(path.join(shared, 'to-boo', 'handoff.md'), 'while you were away');
  fs.writeFileSync(path.join(shared, 'common', 'fyi.md'), 'no catch-up for common'); // must NOT ping

  // First launch: turn folder-watch on and point it at the shared dir, then close. The watcher
  // only starts at app init, so this run doesn't announce anything — it just persists the setting.
  const first = await launchApp();
  const userData = first.userData;
  try {
    await slotIds(first.win);
    await first.win.evaluate((dir) => window.muse.settings.update({ folderWatch: true, sharedFolderPath: dir }), shared);
  } finally {
    await first.app.close();
  }

  // Relaunch with the same userData: now the watcher starts, finds the inbox file, and the
  // startup catch-up pings Boo once.
  const second = await launchApp({ userData });
  try {
    const catchups = await waitFor(
      async () => {
        const rows = await second.win.evaluate(() => window.muse.activity.list({ search: 'folder_catchup', limit: 100 }));
        const only = rows.filter((r) => r.kind === 'folder_catchup');
        return only.length ? only : null;
      },
      { message: 'folder_catchup activity to appear' },
    );
    assert.equal(catchups.length, 1, 'exactly one catch-up ping');
    assert.match(catchups[0].detail, /Boo: 1/);
  } finally {
    await second.app.close();
    fs.rmSync(shared, { recursive: true, force: true });
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
