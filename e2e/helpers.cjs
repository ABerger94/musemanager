const { _electron } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

// Launches the app from source (after `vite build`) with its own throwaway data folder.
async function launchApp({ userData, args = [], env = {} } = {}) {
  const ud = userData ?? fs.mkdtempSync(path.join(os.tmpdir(), 'mm-e2e-'));
  const app = await _electron.launch({
    executablePath: require('electron'),
    args: ['--no-sandbox', '--password-store=basic', ...args, ROOT],
    env: { ...process.env, MUSEMANAGER_USER_DATA: ud, MUSEMANAGER_TEST_INSECURE_SECRETS: '1', ...env },
  });
  const win = await app.firstWindow();
  await win.waitForSelector('text=Milk');
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.setPosition(0, 0);
    w.setContentSize(1400, 900);
  });
  return { app, win, userData: ud };
}

const state = (win) => win.evaluate(() => window.muse.getState());
const slotIds = async (win) => Object.fromEntries((await state(win)).slots.map((s) => [s.name, s.id]));

async function waitFor(fn, { timeout = 20000, interval = 200, message = 'condition' } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${message}`);
    await new Promise((r) => setTimeout(r, interval));
  }
}

// Runs JS in the page showing exactly this URL (or, failing that, the first starting with it).
const pageEval = (app, urlPrefix, js) =>
  app.evaluate(
    async ({ webContents }, [prefix, code]) => {
      const all = webContents.getAllWebContents();
      const wc = all.find((w) => w.getURL() === prefix) ?? all.find((w) => w.getURL().startsWith(prefix));
      return wc ? wc.executeJavaScript(code) : undefined;
    },
    [urlPrefix, js],
  );

module.exports = { launchApp, state, slotIds, waitFor, pageEval };
