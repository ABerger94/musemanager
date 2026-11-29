const { app, BrowserWindow, ipcMain, session, shell, screen, Notification, dialog, powerMonitor, systemPreferences } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('./db.cjs');
const { createProfiles } = require('./profiles.cjs');
const { createPanes } = require('./panes.cjs');
const { sendTo } = require('./broadcast.cjs');
const { createNetwork } = require('./network.cjs');
const { buildMenu } = require('./menu.cjs');
const { createMonitor } = require('./monitor.cjs');
const { renderPrompt } = require('./template.cjs');
const { toCsv } = require('./csv.cjs');
const { createLock } = require('./lock.cjs');
const { createUpdater } = require('./updater.cjs');
const { attachFiles, describe: describeFile } = require('./attach.cjs');

const DEV_URL = process.env.VITE_DEV_SERVER_URL;
app.setName('Muse Manager');
if (process.platform === 'win32') app.setAppUserModelId('app.musemanager.desktop'); // needed for Windows notifications
// Lets tests (or a second install) use a throwaway data folder.
if (process.env.MUSEMANAGER_USER_DATA) app.setPath('userData', process.env.MUSEMANAGER_USER_DATA);

let db;
let profiles;
let panes;
let network;
let monitor;
let lock;
let updater;

// Files you've added to the broadcast box. Only these can be attached to a Muse page:
// ones you picked, dropped or pasted (pasted ones are saved to a temporary outbox first).
const MAX_FILES = 20;
const MAX_TOTAL_BYTES = 500 * 1024 * 1024;
const MAX_PASTE_BYTES = 50 * 1024 * 1024;
const granted = new Map(); // path -> { path, name, size, type }
const outboxDir = () => path.join(app.getPath('userData'), 'outbox');
function grant(p) {
  const info = describeFile(p);
  granted.set(info.path, info);
  return info;
}
let broadcasting = false;
let mainWindow;

// One copy at a time: two would fight over the same profiles and database.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
}

// Desktop notification when an agent finishes, unless you're already looking at the app.
function notifyReply(slotId, reply, broadcastId) {
  if (!db.getSettings().notifyOnDone || !Notification.isSupported()) return;
  if (mainWindow?.isFocused()) return;
  const slot = db.getSlot(slotId);
  const n = new Notification({
    title: `${slot?.name ?? 'An agent'} replied`,
    body: lock.isLocked() ? 'Unlock Muse Manager to read it.' : reply.replace(/\s+/g, ' ').slice(0, 140),
    silent: false,
  });
  n.on('click', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send('menu', broadcastId ? `broadcast:${broadcastId}` : 'tab:panes');
  });
  n.show();
}

function notifySignedOut(slotId) {
  const slot = db.getSlot(slotId);
  db.logActivity(slotId, 'signed_out_alert');
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: `${slot?.name ?? 'An account'} was signed out`, body: 'Open it in Muse Manager to sign in again.' });
  n.on('click', () => {
    mainWindow?.show();
    mainWindow?.focus();
    mainWindow?.webContents.send('menu', 'tab:dashboard');
  });
  n.show();
}

const sendMenu = (action) => {
  if (!mainWindow) return;
  mainWindow.webContents.focus(); // pull keyboard focus out of a Muse pane
  mainWindow.webContents.send('menu', action);
};

// Restore the last window size/position, as long as it still fits on a connected screen.
function savedBounds() {
  const b = db.getSetting('windowBounds', null);
  if (!b) return { width: 1280, height: 860 };
  const area = screen.getDisplayMatching(b).workArea;
  const visible = b.x < area.x + area.width - 100 && b.x + b.width > area.x + 100 && b.y >= area.y - 20 && b.y < area.y + area.height - 100;
  return visible ? b : { width: b.width, height: b.height };
}

function emitChanged() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('state:changed');
}

function snapshot() {
  const open = new Set(profiles.openIds());
  const live = new Set(panes.liveIds());
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const today = startOfDay.getTime();
  const lastPrompts = db.lastPrompts();
  return {
    slots: db.listSlots().map((s) => ({
      ...s,
      lastPrompt: lastPrompts[s.id] ?? '',
      profileOpen: open.has(s.id),
      paneLive: live.has(s.id),
      ...panes.audioState(s.id),
      status: monitor.statusOf(s.id),
    })),
    templates: db.listTemplates(),
    teams: db.listTeams(),
    settings: db.getSettings(),
    stats: {
      sentToday: db.countActivity('prompt_sent', today),
      failedToday: db.countActivity('prompt_failed', today),
      perSlotToday: db.activityCounts(today),
      dailySends: db.dailySends(14, today), // oldest first, today last
    },
  };
}

function createMainWindow() {
  const bounds = savedBounds();
  mainWindow = new BrowserWindow({
    ...bounds,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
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

  if (bounds.maximized) mainWindow.maximize();
  mainWindow.on('close', () => {
    db.setSetting('windowBounds', { ...mainWindow.getNormalBounds(), maximized: mainWindow.isMaximized() });
  });

  if (DEV_URL) mainWindow.loadURL(DEV_URL);
  else mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  mainWindow.on('closed', () => {
    // Docked views die with the window; forget them so a reopened window starts clean.
    for (const id of panes.liveIds()) panes.destroy(id);
    mainWindow = null;
  });
}

// While the app is locked, the dashboard may only ask to unlock.
const ALLOWED_WHILE_LOCKED = new Set(['lock:state', 'lock:unlock', 'lock:touchId', 'app:info']);

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Forbidden');
    if (lock?.isLocked() && !ALLOWED_WHILE_LOCKED.has(channel)) throw new Error('Locked');
    return fn(...args);
  });
}

const canTouchId = () => process.platform === 'darwin' && systemPreferences.canPromptTouchID();
const lockState = () => ({ enabled: lock.isEnabled(), locked: lock.isLocked(), autoLockMin: lock.autoLockMin(), touchId: canTouchId() });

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
  handle('panes:mute', (id, muted) => panes.setMuted(id, muted));
  handle('panes:unload', (id) => {
    panes.destroy(id);
    monitor.forget(id);
    emitChanged();
  });

  // Sends one prompt (a template: {{name}} etc. are filled in per account) to each chosen account,
  // records it in the broadcast history, and lets the monitor collect each reply.
  // Attachments for the broadcast box
  handle('files:pick', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, { properties: ['openFile', 'multiSelections'] });
    return canceled ? [] : filePaths.map(grant);
  });
  handle('files:grant', (paths) => (Array.isArray(paths) ? paths : []).filter((p) => typeof p === 'string' && p).map(grant));
  handle('files:stage', ({ name, data } = {}) => {
    const bytes = Buffer.from(data ?? []);
    if (!bytes.length) throw new Error('That file is empty');
    if (bytes.length > MAX_PASTE_BYTES) throw new Error('Pasted files can be up to 50 MB; drag bigger ones in from a folder instead');
    const safe = String(name || 'pasted-file').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 120) || 'pasted-file';
    const dir = path.join(outboxDir(), `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    fs.mkdirSync(dir, { recursive: true });
    const p = path.join(dir, safe);
    fs.writeFileSync(p, bytes);
    return grant(p);
  });

  handle('broadcast:send', async ({ prompt, slotIds, files: filePaths = [] } = {}) => {
    const text = String(prompt ?? '');
    const files = (Array.isArray(filePaths) ? filePaths : []).map((p) => {
      if (!granted.has(p)) throw new Error('Add files with the Attach button, or by dropping or pasting them');
      return describeFile(p); // re-check: still there, current size
    });
    if (files.length > MAX_FILES) throw new Error(`Up to ${MAX_FILES} files at a time`);
    if (files.reduce((n, f) => n + f.size, 0) > MAX_TOTAL_BYTES) throw new Error('Files add up to more than 500 MB');
    if (!text.trim() && !files.length) throw new Error('Prompt is empty');
    if (text.length > 50_000) throw new Error('Prompt is too long');
    const ids = [...new Set(Array.isArray(slotIds) ? slotIds : [])].filter((id) => db.getSlot(id));
    if (!ids.length) throw new Error('Pick at least one account');
    if (broadcasting) throw new Error('A broadcast is already running');
    broadcasting = true;
    const { composerSelector, sendSelector, fileInputSelector } = db.getSettings();
    const teams = db.listTeams();
    const broadcastId = db.createBroadcast(text, files);
    const results = [];
    try {
      for (const id of ids) db.setTarget(broadcastId, id, { sentPrompt: '', status: 'pending' });
      emitChanged();
      // One at a time: typing needs keyboard focus, which only one page can have.
      for (const id of ids) {
        const slot = db.getSlot(id);
        const sentPrompt = renderPrompt(text, slot, teams.filter((t) => t.slotIds.includes(id)).map((t) => t.name));
        let r;
        try {
          r = await panes.withInput(id, async (wc) => {
            await monitor.beginTurn(id, { broadcastId, prompt: sentPrompt });
            let note = '';
            if (files.length) {
              // Wait for the chat box first, so the page is ready to take files
              const a = await attachFiles(wc, files, { composerSelector, fileInputSelector });
              if (!a.ok) return { status: 'failed', error: a.error };
              if (a.partial) note = 'This page only took the first file. ';
              else if (!a.confirmed) note = "Files attached, but the page didn't show them; check the pane. ";
            }
            const sent = await sendTo(wc, sentPrompt, { composerSelector, sendSelector, keepContent: files.length > 0 });
            return note && sent.status !== 'failed' ? { ...sent, error: (note + (sent.error || '')).trim() } : sent;
          });
        } catch (e) {
          r = { status: 'failed', error: e.message };
        }
        db.setTarget(broadcastId, id, { sentPrompt, status: r.status, error: r.error || '' });
        if (r.status !== 'failed') {
          db.logActivity(id, 'prompt_sent', `${files.length ? `📎${files.length} ` : ''}${sentPrompt}`.slice(0, 200));
          profiles.touch(id);
          monitor.markSent(id);
        } else {
          db.logActivity(id, 'prompt_failed', r.error);
          monitor.markFailed(id, r.error);
        }
        results.push({ slotId: id, ...r });
        emitChanged();
      }
    } finally {
      broadcasting = false;
      mainWindow?.webContents.focus();
    }
    return { broadcastId, results };
  });

  handle('broadcasts:list', (opts) => db.listBroadcasts(opts));
  handle('broadcasts:get', (id) => db.getBroadcast(id));
  handle('broadcasts:delete', (id) => {
    db.deleteBroadcast(id);
    emitChanged();
  });
  // Opening a comparison counts as having seen those replies.
  handle('status:seen', (ids) => (Array.isArray(ids) ? ids : [ids]).forEach((id) => monitor.seen(id)));

  handle('templates:save', (t) => {
    const saved = db.saveTemplate(t ?? {});
    emitChanged();
    return saved;
  });
  handle('templates:delete', (id) => {
    db.deleteTemplate(id);
    emitChanged();
  });

  // Backup / restore (accounts, teams, templates, settings, history; never sign-ins, PINs or proxy passwords)
  handle('backup:export', async () => {
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      defaultPath: path.join(app.getPath('documents'), `muse-manager-backup-${stamp()}.json`),
      filters: [{ name: 'Muse Manager backup', extensions: ['json'] }],
    });
    if (canceled || !filePath) return null;
    fs.writeFileSync(filePath, JSON.stringify(db.exportData(), null, 2));
    return filePath;
  });
  handle('backup:import', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [{ name: 'Muse Manager backup', extensions: ['json'] }],
    });
    if (canceled || !filePaths?.[0]) return null;
    let data;
    try {
      data = JSON.parse(fs.readFileSync(filePaths[0], 'utf8'));
    } catch {
      throw new Error("That file isn't a Muse Manager backup");
    }
    if (data?.format !== 'musemanager-backup') throw new Error("That file isn't a Muse Manager backup");
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: ['Restore', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: `Restore ${data.slots?.length ?? 0} accounts from this backup?`,
      detail:
        "This replaces your accounts, teams, templates, settings and broadcast history with the backup's. Accounts that aren't in the backup are removed and signed out. Accounts that are keep their sign-in on this computer.",
    });
    if (response !== 0) return null;
    const { removed } = db.importData(data);
    for (const id of removed) {
      panes.destroy(id);
      monitor.forget(id);
      await profiles.clear(id).catch(() => {});
    }
    for (const s of db.listSlots()) await network.apply(s.id).catch(() => {});
    await profiles.refreshAll().catch(() => {});
    emitChanged();
    return { restored: db.listSlots().length, removed: removed.length };
  });

  // App lock
  handle('lock:state', () => lockState());
  handle('lock:unlock', (pin) => lock.unlock(pin));
  handle('lock:touchId', async () => {
    if (!canTouchId()) return { ok: false, error: 'Touch ID is not available' };
    try {
      await systemPreferences.promptTouchID('unlock Muse Manager');
      lock.unlockTrusted();
      return { ok: true };
    } catch {
      return { ok: false, error: 'Touch ID was cancelled' };
    }
  });
  handle('lock:now', () => lock.lock());
  handle('lock:setPin', (opts) => {
    lock.setPin(opts ?? {});
    return lockState();
  });
  handle('lock:setAutoLock', (current, min) => {
    lock.setAutoLock(current, min);
    return lockState();
  });
  handle('lock:remove', (current) => {
    lock.removePin(current);
    return lockState();
  });

  handle('activity:list', (opts) => db.listActivity(opts));

  // CSV exports go wherever you choose; nothing is sent anywhere.
  async function saveCsv(defaultName, header, rows) {
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      defaultPath: path.join(app.getPath('documents'), defaultName),
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (canceled || !filePath) return null;
    fs.writeFileSync(filePath, toCsv(header, rows));
    return filePath;
  }
  const stamp = () => new Date().toISOString().slice(0, 10);
  handle('activity:export', (opts = {}) => {
    const rows = db.listActivity({ ...opts, limit: 100_000 });
    return saveCsv(`muse-activity-${stamp()}.csv`, ['time', 'account', 'event', 'detail'], rows.map((a) => [new Date(a.at).toISOString(), a.slotName, a.kind, a.detail]));
  });
  handle('broadcasts:export', (opts = {}) => {
    const names = Object.fromEntries(db.listSlots().map((s) => [s.id, s.name]));
    const rows = [];
    for (const b of db.listBroadcasts({ ...opts, limit: 500 })) {
      for (const t of b.targets) rows.push([new Date(b.createdAt).toISOString(), b.prompt, names[t.slotId] ?? '', t.sentPrompt, t.status, t.error, t.reply ?? '']);
    }
    return saveCsv(`muse-replies-${stamp()}.csv`, ['time', 'prompt', 'account', 'prompt sent', 'status', 'error', 'reply'], rows);
  });
  handle('app:info', () => ({ version: app.getVersion(), dataPath: app.getPath('userData') }));
  handle('updates:state', () => updater.state());
  handle('updates:check', async () => {
    await updater.check();
    return updater.state();
  });
  handle('updates:install', () => updater.install());
  handle('updates:openReleases', () => shell.openExternal(updater.state().releasesUrl));
  handle('app:openDataFolder', () => shell.openPath(app.getPath('userData')));
}

app.whenReady().then(async () => {
  if (!app.hasSingleInstanceLock()) return;
  db = openDb(path.join(app.getPath('userData'), 'musemanager.sqlite'));
  db.pruneActivity(Date.now() - 180 * 86_400_000); // keep six months of history
  lock = createLock({ db });
  // Pasted files are only needed while they're being sent: clear out anything older than a day.
  try {
    for (const d of fs.readdirSync(outboxDir())) {
      const full = path.join(outboxDir(), d);
      if (Date.now() - fs.statSync(full).mtimeMs > 86_400_000) fs.rmSync(full, { recursive: true, force: true });
    }
  } catch {}
  updater = createUpdater({ db, onState: () => mainWindow?.webContents.send('updates:changed', updater.state()) });
  profiles = createProfiles({
    db,
    onSignedOut: notifySignedOut,
    onChange: emitChanged,
    onClear: (id) => panes.destroy(id),
    onSession: (id, ses) => network.apply(id, ses),
  });
  network = createNetwork({ db, sessionFor: (id) => profiles.sessionFor(id), slotForSession: (ses) => profiles.slotForSession(ses) });
  panes = createPanes({ db, profiles, getWindow: () => mainWindow, onChange: emitChanged, onFocus: (id) => monitor.seen(id) });
  monitor = createMonitor({ db, panes, onChange: emitChanged, onReplyReady: notifyReply });
  panes.setLocked(lock.isLocked());
  lock.onChange((locked) => {
    panes.setLocked(locked);
    profiles.setLocked(locked);
    mainWindow?.webContents.send('lock:changed', lockState());
    if (!locked) emitChanged();
  });
  // Lock when the computer locks or sleeps, and after the chosen idle time.
  powerMonitor.on('lock-screen', () => lock.lock());
  powerMonitor.on('suspend', () => lock.lock());
  setInterval(() => {
    const min = lock.autoLockMin();
    if (min && powerMonitor.getSystemIdleTime() >= min * 60) lock.lock();
  }, 30_000);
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

  buildMenu({ send: sendMenu, isDev: !!DEV_URL || !app.isPackaged });
  createMainWindow();
  updater.start();
  profiles.refreshAll().catch(() => {});
  // Sign-in watchdog: re-check every few minutes so a dropped account shows up before you broadcast to it.
  setInterval(() => profiles.refreshAll().catch(() => {}), 5 * 60_000);
  // Put idle background panes to sleep (Settings → "Sleep idle panes after").
  setInterval(() => {
    const slept = panes.sleepIdle(db.getSettings().sleepAfterMin, monitor.isBusy);
    for (const id of slept) db.logActivity(id, 'pane_slept');
    if (slept.length) emitChanged();
  }, Number(process.env.MUSEMANAGER_SLEEP_CHECK_MS) || 60_000);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => db?.close());
