// Auto-update from GitHub Releases (the repo is public, so no token is needed).
// Works for the installed Windows app and the Linux AppImage. The portable .exe and the
// unsigned macOS build can't replace themselves, so they only say an update exists.
const { app } = require('electron');

function createUpdater({ db, onState }) {
  let state = { status: 'idle' }; // idle | checking | available | downloading | ready | none | error | unsupported
  const set = (s) => {
    state = { ...s, at: Date.now() };
    onState(state);
  };

  const portable = !!process.env.PORTABLE_EXECUTABLE_DIR;
  const canInstall = app.isPackaged && !portable && process.platform !== 'darwin';
  let updater = null;

  if (app.isPackaged) {
    try {
      updater = require('electron-updater').autoUpdater;
      updater.autoDownload = canInstall;
      updater.autoInstallOnAppQuit = canInstall;
      updater.on('checking-for-update', () => set({ status: 'checking' }));
      updater.on('update-not-available', () => set({ status: 'none' }));
      updater.on('update-available', (i) => set({ status: canInstall ? 'downloading' : 'available', version: i.version }));
      updater.on('download-progress', (p) => set({ status: 'downloading', version: state.version, percent: Math.round(p.percent) }));
      updater.on('update-downloaded', (i) => set({ status: 'ready', version: i.version }));
      updater.on('error', (e) => set({ status: 'error', error: String(e?.message || e).split('\n')[0] }));
    } catch (e) {
      updater = null;
    }
  }

  async function check() {
    if (!updater) {
      set({ status: 'unsupported', error: 'Updates work in the installed app, not when running from source.' });
      return state;
    }
    try {
      const r = await updater.checkForUpdates();
      // electron-updater quietly skips builds it can't update (e.g. an unpacked folder)
      if (r == null && ['idle', 'checking'].includes(state.status)) set({ status: 'unsupported', error: "This copy of the app can't check for updates." });
    } catch (e) {
      set({ status: 'error', error: String(e?.message || e).split('\n')[0] });
    }
    return state;
  }

  function start() {
    if (!updater || !db.getSettings().autoUpdate) return;
    setTimeout(check, 15_000);
    setInterval(() => db.getSettings().autoUpdate && check(), 6 * 3600_000);
  }

  return {
    start,
    check,
    install: () => state.status === 'ready' && updater.quitAndInstall(),
    state: () => ({ ...state, canInstall, version: app.getVersion(), releasesUrl: 'https://github.com/ABerger94/musemanager/releases' }),
  };
}

module.exports = { createUpdater };
