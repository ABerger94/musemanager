// One isolated browser profile per account slot.
// Each slot gets its own persistent Electron session partition: separate cookies,
// localStorage, IndexedDB, cache. Partitions are keyed by the slot's id (not its name),
// so renaming a slot never loses its sign-in.
const { BrowserWindow, session, shell } = require('electron');

const NO_URL = 'Set the Muse URL in Settings (or on this slot) first';
const partitionFor = (slotId) => `persist:muse-${slotId}`;

// Strip "Electron/x" and the app token so sign-in pages treat the profile as a normal Chrome.
function cleanUserAgent(ua) {
  return ua
    .replace(/\sElectron\/\S+/g, '')
    .replace(/\smusemanager\/\S+/gi, '')
    .replace(/\sMuse Manager\/\S+/gi, '');
}

function createProfiles({ db, onChange, onClear, onSession }) {
  const windows = new Map(); // slotId -> BrowserWindow
  const configured = new Set();
  const slotBySession = new WeakMap();
  const readyBySlot = new Map(); // slotId -> Promise that resolves once the network route is applied

  const urlFor = (slot) => slot.museUrl || db.getSettings().museUrl || '';

  function sessionFor(slotId) {
    const ses = session.fromPartition(partitionFor(slotId));
    if (!configured.has(slotId)) {
      configured.add(slotId);
      ses.setUserAgent(cleanUserAgent(ses.getUserAgent()));
      // Profiles never get camera/mic/notifications etc. unless we decide otherwise later.
      ses.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'clipboard-sanitized-write'));
      slotBySession.set(ses, slotId);
      readyBySlot.set(slotId, Promise.resolve(onSession?.(slotId, ses)).catch((e) => console.error('network setup failed', e)));
    }
    return ses;
  }

  // Heuristic: an httpOnly cookie on the Muse origin means a login session exists.
  // Analytics cookies are almost never httpOnly; session cookies almost always are.
  async function detectSignedIn(slotId) {
    const slot = db.getSlot(slotId);
    if (!slot) return false;
    const url = urlFor(slot);
    if (!url) return false;
    const cookies = await sessionFor(slotId).cookies.get({ url });
    return cookies.some((c) => c.httpOnly);
  }

  async function refreshStatus(slotId) {
    const signedIn = await detectSignedIn(slotId);
    if (db.setSignedIn(slotId, signedIn)) onChange();
    return signedIn;
  }

  async function refreshAll() {
    for (const s of db.listSlots()) await refreshStatus(s.id);
  }

  let lastTouch = new Map();
  function touch(slotId) {
    const t = Date.now();
    if (t - (lastTouch.get(slotId) || 0) < 30_000) return;
    lastTouch.set(slotId, t);
    db.touchSlot(slotId);
    onChange();
  }

  // Wait for this before loading anything, so the first request already uses the slot's route.
  function ready(slotId) {
    sessionFor(slotId);
    return readyBySlot.get(slotId);
  }

  function webPreferencesFor(slotId) {
    sessionFor(slotId);
    return {
      partition: partitionFor(slotId),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Hidden panes must keep running so broadcasts reach them.
      backgroundThrottling: false,
    };
  }

  // Shared by pop-out windows and docked panes.
  function wireContents(wc, slotId) {
    // Keep WebRTC from revealing the real IP when the slot goes through a proxy.
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    const webPreferences = webPreferencesFor(slotId);
    // Popups (e.g. "Sign in with Google") stay inside the same profile.
    wc.setWindowOpenHandler(({ url: target }) => {
      if (!/^https?:/i.test(target)) return { action: 'deny' };
      return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences } };
    });
    wc.on('will-navigate', (e, target) => {
      if (!/^https?:/i.test(target)) {
        e.preventDefault();
        if (/^mailto:/i.test(target)) shell.openExternal(target);
      }
    });
    const onActivity = () => {
      touch(slotId);
      refreshStatus(slotId).catch(() => {});
    };
    wc.on('did-navigate', onActivity);
    wc.on('did-navigate-in-page', onActivity);
    wc.on('focus', () => touch(slotId));
    // Sign-in popups get the same protections as the page that opened them.
    wc.on('did-create-window', (child) => wireContents(child.webContents, slotId));
    // If Muse's page crashes, log it and bring it back instead of leaving a blank pane.
    wc.on('render-process-gone', (_e, details) => {
      if (details.reason === 'clean-exit') return;
      db.logActivity(slotId, 'pane_crashed', details.reason);
      onChange();
      setTimeout(() => !wc.isDestroyed() && wc.reload(), 1500);
    });
  }

  function open(slotId) {
    const slot = db.getSlot(slotId);
    if (!slot) throw new Error('Unknown slot');
    const url = urlFor(slot);
    if (!url) throw new Error(NO_URL);

    const existing = windows.get(slotId);
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore();
      existing.focus();
      return;
    }

    const webPreferences = webPreferencesFor(slotId);
    const win = new BrowserWindow({
      width: 1100,
      height: 800,
      title: `${slot.name} — Muse`,
      backgroundColor: '#0b0b10',
      autoHideMenuBar: true,
      webPreferences,
    });
    windows.set(slotId, win);

    // Keep the slot name in the title so windows are easy to tell apart.
    win.on('page-title-updated', (e, title) => {
      e.preventDefault();
      win.setTitle(`${db.getSlot(slotId)?.name ?? slot.name} — ${title}`);
    });

    wireContents(win.webContents, slotId);
    win.on('focus', () => touch(slotId));
    win.on('closed', () => {
      windows.delete(slotId);
      refreshStatus(slotId).catch(() => {});
      onChange();
    });

    db.logActivity(slotId, 'profile_opened', url);
    touch(slotId);
    ready(slotId).then(() => !win.isDestroyed() && win.loadURL(url));
    onChange();
  }

  function close(slotId) {
    const w = windows.get(slotId);
    if (w && !w.isDestroyed()) w.close();
  }

  // Wipes the slot's cookies + storage: effectively signs that account out of this app.
  async function clear(slotId) {
    close(slotId);
    onClear?.(slotId);
    const ses = sessionFor(slotId);
    await ses.clearStorageData();
    await ses.clearCache();
    db.logActivity(slotId, 'profile_cleared');
    db.setSignedIn(slotId, false);
    onChange();
  }

  function reloadWindow(slotId) {
    const w = windows.get(slotId);
    if (w && !w.isDestroyed()) w.webContents.reload();
  }

  const slotForSession = (ses) => slotBySession.get(ses) ?? null;

  const openIds = () => [...windows.entries()].filter(([, w]) => !w.isDestroyed()).map(([id]) => id);

  return { open, close, clear, ready, reloadWindow, sessionFor, slotForSession, refreshStatus, refreshAll, openIds, partitionFor, webPreferencesFor, wireContents, urlFor, touch, NO_URL };
}

module.exports = { createProfiles, partitionFor, cleanUserAgent };
