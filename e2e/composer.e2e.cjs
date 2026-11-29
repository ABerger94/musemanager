const { test } = require('node:test');
const assert = require('node:assert/strict');
const { launchApp, waitFor } = require('./helpers.cjs');

const chips = (win) => win.locator('[data-testid="attachments"] li').count();
const tab = (win, name) => win.click(`nav button:has-text("${name}")`);

test('the broadcast box keeps what you put in it, and only that: attach once, remove stays removed', async () => {
  const { app, win } = await launchApp();
  try {
    await win.evaluate(() => window.muse.settings.update({ brief: 'Project: test' }));

    // Attach the brief (as a file) from the Brief tab
    await tab(win, 'Brief');
    await win.click('text=Send as a file…');
    await win.waitForSelector('#broadcast-input');
    assert.equal(await chips(win), 1);
    await win.fill('#broadcast-input', 'Please read the brief');

    // Leave and come back: still one attachment, text kept
    await tab(win, 'Dashboard');
    await tab(win, 'Panes');
    assert.equal(await chips(win), 1, 'not attached again');
    assert.equal(await win.inputValue('#broadcast-input'), 'Please read the brief');

    // Remove it: stays removed after switching tabs
    await win.click('[data-testid="attachments"] button[aria-label^="Remove"]');
    assert.equal(await chips(win), 0);
    await tab(win, 'Brief');
    await tab(win, 'Panes');
    assert.equal(await chips(win), 0, 'removed stays removed');

    // "Use as prompt" puts text in once; your edits survive leaving and coming back
    await win.evaluate(() => window.muse.shared.saveText({ name: 'note', text: 'a saved note', source: 'Milk' }));
    await tab(win, 'Brief');
    await win.locator('[data-testid="shelf"] button:text-is("Attach")').first().click();
    await waitFor(async () => (await chips(win)) === 1, { message: 'shelf file attached' });
    await win.fill('#broadcast-input', 'edited by me');
    await tab(win, 'Flows');
    await tab(win, 'Panes');
    assert.equal(await win.inputValue('#broadcast-input'), 'edited by me');
    assert.equal(await chips(win), 1);
  } finally {
    await app.close();
  }
});
