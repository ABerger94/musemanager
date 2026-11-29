const { app, BrowserWindow, ipcMain, session, shell } = require('electron');
const path = require('node:path');
const { openDb } = require('./db.cjs');
const { createProfiles } = require('./profiles.cjs');

const DEV_URL = process.env.VITE_DEV_SERVER_URL;
app.setName('Muse Manager');
// Lets tests (or a second install) use a throwaway data folder.
if (process.env.MUSEMANAGER_USER_DATA) app.setPath('userData', process.env.MUSEMANAGER_USER_DATA);

let db;
let profiles;
let mainWindow;

function emitChanged() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('state:changed');
}

function snapshot() {
  const open = new Set(profiles.openIds());
  return {
    slots: db.listSlots().map((s) => ({ ...s, profileOpen: open.has(s.id) })),
    settings: db.getSettings(),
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
  mainWindow.on('closed', () => (mainWindow = null));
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
    await profiles.clear(id);
    db.deleteSlot(id);
    emitChanged();
  });
  handle('slots:reorder', (ids) => {
    db.reorderSlots(ids);
    emitChanged();
  });

  handle('profile:open', (id) => profiles.open(id));
  handle('profile:close', (id) => profiles.close(id));
  handle('profile:clear', (id) => profiles.clear(id));
  handle('profile:refresh', async () => {
    await profiles.refreshAll();
    return snapshot();
  });

  handle('settings:update', async (patch) => {
    const s = db.updateSettings(patch);
    await profiles.refreshAll();
    emitChanged();
    return s;
  });

  handle('activity:list', (opts) => db.listActivity(opts));
}

app.whenReady().then(async () => {
  db = openDb(path.join(app.getPath('userData'), 'musemanager.sqlite'));
  profiles = createProfiles({ db, onChange: emitChanged });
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
