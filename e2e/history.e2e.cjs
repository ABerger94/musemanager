const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFakeMuse } = require('./fake-muse.cjs');
const { launchApp, slotIds, state, waitFor } = require('./helpers.cjs');

test('sign-out alert, activity search, chart data and CSV exports', async () => {
  const muse = await createFakeMuse(4641);
  const { app, win } = await launchApp();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-csv-'));
  try {
    const id = await slotIds(win);
    await win.evaluate((u) => window.muse.settings.update({ museUrl: u }), muse.url);
    await win.evaluate((i) => window.muse.settings.update({ panes: { count: 1, slotIds: [i] } }), id.Milk);
    await win.click('button:text-is("Panes")');
    await waitFor(async () => (await state(win)).slots.find((s) => s.name === 'Milk').signedIn, { message: 'Milk signed in' });

    await win.fill('#broadcast-input', 'Quarterly plan, please');
    await win.click('button:has-text("Send to 1")');
    await waitFor(async () => (await state(win)).slots.find((s) => s.name === 'Milk').status.state === 'ready', { timeout: 30000, message: 'reply' });

    const st = await state(win);
    assert.equal(st.stats.dailySends.length, 14);
    assert.equal(st.stats.dailySends[13], 1, "today's bar counts the send");

    // Signed out behind our back -> alert in the log
    await app.evaluate(
      ({ webContents }, u) =>
        webContents
          .getAllWebContents()
          .find((w) => w.getURL() === u)
          .loadURL(`${u}logout`),
      muse.url,
    );
    await waitFor(async () => (await win.evaluate(() => window.muse.activity.list({ search: 'signed_out_alert' }))).length === 1, {
      message: 'sign-out alert',
    });
    assert.equal((await state(win)).slots.find((s) => s.name === 'Milk').status.state, 'signed_out');

    // Dashboard: search box filters the log
    await win.click('button:text-is("Dashboard")');
    await win.fill('[aria-label="Search activity"]', 'Quarterly');
    // The prompt, and the reply that quotes it
    await waitFor(async () => (await win.locator('[data-testid="activity"] li').count()) === 2, { message: 'search results' });
    const found = await win.locator('[data-testid="activity"]').innerText();
    assert.match(found, /Prompt sent\s+Quarterly plan, please/);
    assert.match(found, /Replied\s+Answer #1/);

    // CSV exports (save dialog answered automatically)
    await app.evaluate(({ dialog }, dir) => {
      let n = 0;
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: `${dir}/export-${++n}.csv` });
    }, out);
    await win.click('button:text-is("Export CSV")');
    await waitFor(() => fs.existsSync(path.join(out, 'export-1.csv')), { message: 'activity CSV' });
    const act = fs.readFileSync(path.join(out, 'export-1.csv'), 'utf8');
    assert.match(act, /^\uFEFFtime,account,event,detail\r\n/);
    assert.match(act, /Milk,prompt_sent,"?Quarterly plan, please/);

    const saved = await win.evaluate(() => window.muse.broadcasts.exportCsv({}));
    const rep = fs.readFileSync(saved, 'utf8');
    assert.match(rep, /Milk,Quarterly plan, please|"Quarterly plan, please",Milk/);
    assert.match(rep, /Answer #1 to ""Quarterly plan, please""/);
  } finally {
    await app.close();
    muse.close();
  }
});
