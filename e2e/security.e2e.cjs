const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');
const { createFakeMuse } = require('./fake-muse.cjs');
const { launchApp, slotIds, state, waitFor } = require('./helpers.cjs');

const docked = (app) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.length);

test('app lock, backup & restore, update check', async () => {
  const muse = await createFakeMuse(4661);
  let { app, win, userData } = await launchApp();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-backup-'));
  try {
    const id = await slotIds(win);
    await win.evaluate((u) => window.muse.settings.update({ museUrl: u }), muse.url);
    await win.evaluate((i) => window.muse.settings.update({ panes: { count: 1, slotIds: [i] } }), id.Milk);
    await win.click('button:text-is("Panes")');
    await waitFor(async () => (await docked(app)) === 1, { message: 'pane docked' });

    // Lock: PIN set, lock now -> lock screen, panes gone, everything but unlock refused
    await win.evaluate(() => window.muse.lock.setPin({ pin: '4321', autoLockMin: 0 }));
    await win.evaluate(() => window.muse.lock.now());
    await win.waitForSelector('text=Muse Manager is locked');
    assert.equal(await docked(app), 0, 'no account visible while locked');
    await assert.rejects(
      win.evaluate(() => window.muse.getState()),
      /Locked/,
    );
    await assert.rejects(
      win.evaluate(() => window.muse.broadcast('x', [])),
      /Locked/,
    );
    await win.fill('[aria-label="PIN"]', '1111');
    await win.click('button:text-is("Unlock")');
    await win.waitForSelector('text=Wrong PIN');
    await win.fill('[aria-label="PIN"]', '4321');
    await win.click('button:text-is("Unlock")');
    await win.waitForSelector('button:text-is("Panes")');
    await waitFor(async () => (await docked(app)) === 1, { message: 'pane back after unlock' });

    // Backup: export, change things, restore
    await app.evaluate(({ dialog }, d) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: `${d}/backup.json` });
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [`${d}/backup.json`] });
      dialog.showMessageBox = async () => ({ response: 0 });
    }, dir);
    await win.evaluate((i) => window.muse.slots.update(i, { notes: 'before backup' }), id.Boo);
    await win.evaluate(() => window.muse.templates.save({ name: 'T', body: 'hello {{name}}' }));
    assert.equal(await win.evaluate(() => window.muse.backup.exportFile()), path.join(dir, 'backup.json'));
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'backup.json'), 'utf8'));
    assert.equal(saved.slots.length, 4);
    assert.ok(!JSON.stringify(saved).includes('4321'), 'PIN is not in the backup');

    await win.evaluate((i) => window.muse.slots.update(i, { notes: 'changed later' }), id.Boo);
    await win.evaluate(() => window.muse.slots.create({ name: 'Extra' }));
    const r = await win.evaluate(() => window.muse.backup.importFile());
    assert.deepEqual(r, { restored: 4, removed: 1 });
    const st = await state(win);
    assert.equal(st.slots.find((s) => s.name === 'Boo').notes, 'before backup');
    assert.ok(!st.slots.some((s) => s.name === 'Extra'));
    assert.equal(st.templates[0].body, 'hello {{name}}');
    assert.equal(st.slots.find((s) => s.name === 'Milk').signedIn, true, 'restoring keeps sign-ins on this computer');

    // Updates: from source there is nothing to update
    const up = await win.evaluate(() => window.muse.updates.check());
    assert.equal(up.status, 'unsupported');

    // Restart: a PIN means it starts locked
    await app.close();
    ({ app, win } = await (async () => {
      const a = await _electron.launch({
        executablePath: require('electron'),
        args: ['--no-sandbox', '--password-store=basic', path.join(__dirname, '..')],
        env: { ...process.env, MUSEMANAGER_USER_DATA: userData, MUSEMANAGER_TEST_INSECURE_SECRETS: '1' },
      });
      return { app: a, win: await a.firstWindow() };
    })());
    await win.waitForSelector('text=Muse Manager is locked');
    assert.equal(await docked(app), 0);
  } finally {
    await app.close();
    muse.close();
  }
});
