// One isolated browser profile per account slot.
// Each slot gets its own persistent Electron session partition: separate cookies,
// localStorage, IndexedDB, cache. Partitions are keyed by the slot's id (not its name),
// so renaming a slot never loses its sign-in.
const { BrowserWindow, session, shell, systemPreferences } = require('electron');
const path = require('node:path');
const { decide, popupAllowed } = require('./permissions.cjs');
const { actsAsFirefox, firefoxProfile, firefoxHeaders, actsAsChrome, chromeProfile, chromeHeaders } = require('./identity.cjs');

// macOS also asks the user once, at the OS level, before any app can use the microphone.
async function osAllowsMic() {
  if (process.platform !== 'darwin') return true;
  if (systemPreferences.getMediaAccessStatus('microphone') === 'granted') return true;
  return systemPreferences.askForMediaAccess('microphone');
}

const NO_URL = 'Set the Muse URL in Settings (or on this slot) first';
const partitionFor = (slotId) => `persist:muse-${slotId}`;

// Strip "Electron/x" and the app token so sign-in pages treat the profile as a normal Chrome.
function cleanUserAgent(ua) {
  return ua
    .replace(/\sElectron\/\S+/g, '')
    .replace(/\smusemanager\/\S+/gi, '')
    .replace(/\sMuse Manager\/\S+/gi, '');
}

function createProfiles({ db, onChange, onClear, onSession, onSignedOut }) {
  const windows = new Map(); // slotId -> BrowserWindow
  const configured = new Set();
  const slotBySession = new WeakMap();
  const micLogged = new Set(); // log the first microphone use per account per run
  const readyBySlot = new Map(); // slotId -> Promise that resolves once the network route is applied

  const urlFor = (slot) => slot.museUrl || db.getSettings().museUrl || '';

  function sessionFor(slotId) {
    const ses = session.fromPartition(partitionFor(slotId));
    if (!configured.has(slotId)) {
      configured.add(slotId);
      ses.setUserAgent(cleanUserAgent(ses.getUserAgent()));
      // Microphone (Muse's own site only), speaker selection, fullscreen, clipboard. Nothing else.
      const ctx = () => {
        const slot = db.getSlot(slotId);
        return { museUrl: slot ? urlFor(slot) : '', micEnabled: db.getSettings().micEnabled };
      };
      ses.setPermissionRequestHandler((wc, permission, cb, details = {}) => {
        const ok = decide({ permission, requestingUrl: details.requestingUrl || wc?.getURL(), mediaTypes: details.mediaTypes, ...ctx() });
        if (!ok || permission !== 'media') return cb(ok);
        osAllowsMic()
          .then((granted) => {
            if (granted && !micLogged.has(slotId)) {
              micLogged.add(slotId);
              db.logActivity(slotId, 'mic_allowed', details.requestingUrl || '');
              onChange();
            }
            cb(granted);
          })
          .catch(() => cb(false));
      });
      ses.setPermissionCheckHandler((wc, permission, origin, details = {}) =>
        decide({ permission, requestingUrl: details.requestingUrl || origin, mediaTypes: details.mediaType, ...ctx() }),
      );
      // Browser identity (see identity.cjs): on Google's sign-in pages (or everywhere, per account)
      // requests carry a Firefox identity with no Chrome client hints...
      ses.webRequest.onBeforeSendHeaders((details, cb) => {
        const mode = identityOf(slotId);
        let top = '';
        try {
          top = details.frame?.top?.url || '';
        } catch {}
        if (mode === 'google-chrome') {
          // Genuine-Chrome identity (see identity.cjs): for accounts where the Firefox disguise
          // itself gets refused by Google's first-party sign-in.
          if (actsAsChrome(mode, details.url, top)) cb({ requestHeaders: chromeHeaders(details.requestHeaders, chromeProfile()) });
          else cb({});
        } else if (mode !== 'chrome' && actsAsFirefox(mode, details.url, top)) cb({ requestHeaders: firefoxHeaders(details.requestHeaders, firefoxProfile()) });
        else cb({});
      });
      // ...and the pages' own scripts see the same (identity-preload.cjs runs first in every frame)
      ses.registerPreloadScript({ type: 'frame', id: 'mm-identity', filePath: path.join(__dirname, 'identity-preload.cjs') });
      slotBySession.set(ses, slotId);
      readyBySlot.set(
        slotId,
        Promise.resolve(onSession?.(slotId, ses)).catch((e) => console.error('network setup failed', e)),
      );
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
    if (db.setSignedIn(slotId, signedIn)) {
      if (!signedIn) onSignedOut?.(slotId); // was signed in, isn't any more
      onChange();
    }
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

  // Each account's identity mode, read on every request so cached for a moment
  const identityCache = new Map();
  function identityOf(slotId) {
    const c = identityCache.get(slotId);
    if (c && Date.now() - c.at < 2000) return c.mode;
    const mode = db.getSlot(slotId)?.identity || 'auto';
    identityCache.set(slotId, { mode, at: Date.now() });
    return mode;
  }
  const identityChanged = (slotId) => identityCache.delete(slotId);

  function webPreferencesFor(slotId) {
    sessionFor(slotId);
    return {
      // Tells identity-preload.cjs this account's mode and what Firefox / real Chrome look like here
      additionalArguments: [
        `--mm-identity=${identityOf(slotId)}`,
        `--mm-firefox=${encodeURIComponent(JSON.stringify(firefoxProfile()))}`,
        `--mm-chrome=${encodeURIComponent(JSON.stringify(chromeProfile()))}`,
      ],
      partition: partitionFor(slotId),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Hidden panes must keep running so broadcasts reach them.
      backgroundThrottling: false,
      // Let Muse's spoken replies play without an extra click first.
      autoplayPolicy: 'no-user-gesture-required',
    };
  }

  // Shared by pop-out windows and docked panes.
  function wireContents(wc, slotId) {
    // On VPN, keep WebRTC (voice) from revealing the real IP. Off VPN, leave it alone so voice works normally.
    // Re-checked on every load, so toggling the VPN takes effect on the next reload.
    const applyRtcPolicy = () => {
      if (!wc.isDestroyed()) wc.setWebRTCIPHandlingPolicy(db.getSlot(slotId)?.vpnEnabled ? 'disable_non_proxied_udp' : 'default');
    };
    applyRtcPolicy();
    wc.on('did-start-loading', applyRtcPolicy);

    const webPreferences = webPreferencesFor(slotId);
    // Popups (e.g. "Sign in with Google", voice or share windows) open inside the same profile,
    // so they see the same sign-in and route. Settings can send them to the default browser instead.
    wc.setWindowOpenHandler(({ url: target }) => {
      if (!popupAllowed(target)) return { action: 'deny' };
      if (db.getSettings().popupMode === 'browser' && /^https?:/i.test(target)) {
        shell.openExternal(target);
        return { action: 'deny' };
      }
      const slotName = db.getSlot(slotId)?.name ?? '';
      return {
        action: 'allow',
        overrideBrowserWindowOptions: { autoHideMenuBar: true, title: slotName, backgroundColor: '#ffffff', webPreferences },
      };
    });
    wc.on('will-navigate', (e, target) => {
      if (!/^https?:/i.test(target) && !/^about:blank/i.test(target)) {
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
      icon: path.join(__dirname, '..', 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png'), // .ico on Windows: see main.cjs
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
    if (db.getSlot(slotId)) {
      // (Skipped when the account itself was just removed, e.g. by a restore.)
      db.logActivity(slotId, 'profile_cleared');
      db.setSignedIn(slotId, false);
    }
    onChange();
  }

  function reloadWindow(slotId) {
    const w = windows.get(slotId);
    if (w && !w.isDestroyed()) w.webContents.reload();
  }

  // App lock: hide every pop-out account window (and its sign-in pop-ups) until unlocked.
  function setLocked(locked) {
    for (const w of BrowserWindow.getAllWindows()) {
      const ses = w.webContents.session;
      if (!slotBySession.has(ses)) continue;
      if (locked) w.hide();
      else w.showInactive();
    }
  }

  const slotForSession = (ses) => slotBySession.get(ses) ?? null;

  const windowContents = (slotId) => {
    const w = windows.get(slotId);
    return w && !w.isDestroyed() ? w.webContents : null;
  };

  const openIds = () => [...windows.entries()].filter(([, w]) => !w.isDestroyed()).map(([id]) => id);

  return {
    identityChanged,
    windowContents,
    open,
    close,
    clear,
    ready,
    reloadWindow,
    setLocked,
    sessionFor,
    slotForSession,
    refreshStatus,
    refreshAll,
    openIds,
    partitionFor,
    webPreferencesFor,
    wireContents,
    urlFor,
    touch,
    NO_URL,
  };
}

module.exports = { createProfiles, partitionFor, cleanUserAgent };
