const { app, BrowserWindow, ipcMain, session, shell } = require('electron');
const path = require('node:path');
const { openDb } = require('./db.cjs');
const { createProfiles } = require('./profiles.cjs');
const { createPanes } = require('./panes.cjs');
const { sendTo } = require('./broadcast.cjs');
const { createNetwork } = require('./network.cjs');

const DEV_URL = process.env.VITE_DEV_SERVER_URL;
app.setName('Muse Manager');
// Lets tests (or a second install) use a throwaway data folder.
if (process.env.MUSEMANAGER_USER_DATA) app.setPath('userData', process.env.MUSEMANAGER_USER_DATA);

let db;
let profiles;
let panes;
let network;
let broadcasting = false;
let mainWindow;

function emitChanged() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('state:changed');
}

function snapshot() {
  const open = new Set(profiles.openIds());
  const live = new Set(panes.liveIds());
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const today = startOfDay.getTime();
  return {
    slots: db.listSlots().map((s) => ({ ...s, profileOpen: open.has(s.id), paneLive: live.has(s.id) })),
    teams: db.listTeams(),
    settings: db.getSettings(),
    stats: {
      sentToday: db.countActivity('prompt_sent', today),
      failedToday: db.countActivity('prompt_failed', today),
      perSlotToday: db.activityCounts(today),
    },
  };
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 760,
    minHeight: 520,
    title: 'Muse Manager',
    backgroundColor: '#0b0b10',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  // The dashboard never navigates away; external links go to the system browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (DEV_URL && url.startsWith(DEV_URL)) return;
    e.preventDefault();
  });

  if (DEV_URL) mainWindow.loadURL(DEV_URL);
  else mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  mainWindow.on('closed', () => {
    // Docked views die with the window; forget them so a reopened window starts clean.
    for (const id of panes.liveIds()) panes.destroy(id);
    mainWindow = null;
  });
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Forbidden');
    return fn(...args);
  });
}

function registerIpc() {
  handle('state:get', () => snapshot());

  handle('slots:create', (input) => {
    const s = db.createSlot(input);
    emitChanged();
    return s;
  });
  handle('slots:update', (id, patch) => {
    const s = db.updateSlot(id, patch);
    emitChanged();
    return s;
  });
  handle('slots:delete', async (id) => {
    await profiles.clear(id); // also tears down its pane
    db.deleteSlot(id);
    emitChanged();
  });
  handle('slots:reorder', (ids) => {
    db.reorderSlots(ids);
    emitChanged();
  });

  // Teams
  handle('teams:create', (input) => {
    const t = db.createTeam(input);
    emitChanged();
    return t;
  });
  handle('teams:update', (id, patch) => {
    const t = db.updateTeam(id, patch);
    emitChanged();
    return t;
  });
  handle('teams:delete', (id) => {
    db.deleteTeam(id);
    emitChanged();
  });
  handle('slots:setTeams', (id, teamIds) => {
    db.setSlotTeams(id, teamIds);
    emitChanged();
  });

  // Per-slot VPN / proxy
  handle('slots:setNetwork', async (id, cfg) => {
    const before = db.getSlot(id);
    const slot = await network.configure(id, cfg ?? {});
    // Reload anything already open so it reconnects through the new route.
    if (before && (before.vpnEnabled !== slot.vpnEnabled || before.vpnProxy !== slot.vpnProxy)) {
      panes.reload(id);
      profiles.reloadWindow(id);
    }
    emitChanged();
    return slot;
  });
  handle('network:test', (id) => network.test(id, profiles.ready(id)));

  handle('profile:open', (id) => profiles.open(id));
  handle('profile:close', (id) => profiles.close(id));
  handle('profile:clear', (id) => profiles.clear(id));
  handle('profile:refresh', async () => {
    await profiles.refreshAll();
    return snapshot();
  });

  handle('settings:update', async (patch) => {
    const s = db.updateSettings(patch);
    if ('museUrl' in patch) await profiles.refreshAll();
    emitChanged();
    return s;
  });

  // Panes: the renderer reports where each pane's rectangle is; main docks the views there.
  handle('panes:layout', (layout) => {
    panes.setLayout(layout);
    emitChanged();
  });
  handle('panes:hidden', (h) => panes.setHidden(h));
  handle('panes:reload', (id) => panes.reload(id));
  handle('panes:back', (id) => panes.back(id));
  handle('panes:home', (id) => panes.home(id));
  handle('panes:unload', (id) => {
    panes.destroy(id);
    emitChanged();
  });

  handle('broadcast:send', async ({ prompt, slotIds } = {}) => {
    const text = String(prompt ?? '');
    if (!text.trim()) throw new Error('Prompt is empty');
    if (text.length > 50_000) throw new Error('Prompt is too long');
    const ids = [...new Set(Array.isArray(slotIds) ? slotIds : [])].filter((id) => db.getSlot(id));
    if (!ids.length) throw new Error('Pick at least one account');
    if (broadcasting) throw new Error('A broadcast is already running');
    broadcasting = true;
    const { composerSelector, sendSelector } = db.getSettings();
    const results = [];
    try {
      // One at a time: typing needs keyboard focus, which only one page can have.
      for (const id of ids) {
        let r;
        try {
          r = await panes.withInput(id, (wc) => sendTo(wc, text, { composerSelector, sendSelector }));
        } catch (e) {
          r = { status: 'failed', error: e.message };
        }
        if (r.status !== 'failed') {
          db.logActivity(id, 'prompt_sent', text.slice(0, 200));
          profiles.touch(id);
        } else {
          db.logActivity(id, 'prompt_failed', r.error);
        }
        results.push({ slotId: id, ...r });
        emitChanged();
      }
    } finally {
      broadcasting = false;
      mainWindow?.webContents.focus();
    }
    return results;
  });

  handle('activity:list', (opts) => db.listActivity(opts));
}

app.whenReady().then(async () => {
  db = openDb(path.join(app.getPath('userData'), 'musemanager.sqlite'));
  profiles = createProfiles({
    db,
    onChange: emitChanged,
    onClear: (id) => panes.destroy(id),
    onSession: (id, ses) => network.apply(id, ses),
  });
  network = createNetwork({ db, sessionFor: (id) => profiles.sessionFor(id), slotForSession: (ses) => profiles.slotForSession(ses) });
  panes = createPanes({ db, profiles, getWindow: () => mainWindow });
  registerIpc();

  if (!DEV_URL) {
    session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
      cb({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': ["default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:"],
        },
      });
    });
  }

  createMainWindow();
  profiles.refreshAll().catch(() => {});

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => db?.close());
