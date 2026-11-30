const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeMuse } = require('./fake-muse.cjs');
const { launchApp, slotIds, waitFor, pageEval } = require('./helpers.cjs');

test('microphone, autoplay, mute and sign-in pop-ups', async () => {
  const muse = await createFakeMuse(4621);
  const { app, win } = await launchApp({ args: ['--use-fake-device-for-media-stream'] });
  const page = `${muse.url}voice`;
  try {
    const id = await slotIds(win);
    await win.evaluate((u) => window.muse.settings.update({ museUrl: u }), page);
    await win.evaluate((i) => window.muse.settings.update({ panes: { count: 1, slotIds: [i] } }), id.Milk);
    await win.click('button:text-is("Panes")');

    const r = await waitFor(
      async () => {
        const x = await pageEval(app, page, 'window.results');
        return x && x.popupMessage && x.iframeMic && x.autoplay && x;
      },
      { message: 'voice page results' },
    );
    assert.equal(r.mic, 'granted 1');
    assert.equal(r.camera, 'denied');
    assert.equal(r.iframeMic, 'denied', 'other sites never get the mic');
    assert.equal(r.autoplay, 'running');
    assert.match(r.popupMessage, /^hi from popup, sid=\w+$/, 'blank-then-navigated pop-up shares the profile');

    await waitFor(async () => (await win.locator('[aria-label="Mute"]').count()) > 0);
    await win.click('[aria-label="Mute"]');
    await waitFor(async () => (await win.evaluate(() => window.muse.getState())).slots[0].muted, { message: 'muted' });

    await win.evaluate(() => window.muse.settings.update({ micEnabled: false }));
    await app.evaluate(
      ({ webContents }, u) =>
        webContents
          .getAllWebContents()
          .find((w) => w.getURL() === u)
          .reload(),
      page,
    );
    const off = await waitFor(async () => (await pageEval(app, page, 'window.results && window.results.mic')) || null, { message: 'mic result after reload' });
    assert.equal(off, 'denied');
  } finally {
    await app.close();
    muse.close();
  }
});
