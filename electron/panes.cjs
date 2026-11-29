// Docked chat panes: one WebContentsView per slot, placed over the rectangles the
// dashboard reserves for them. A view stays alive after it leaves the layout,
// so switching panes never reloads a chat, and broadcasts can reach it while hidden.
const { WebContentsView } = require('electron');

function createPanes({ db, profiles, getWindow, onChange = () => {}, onFocus = () => {} }) {
  const views = new Map(); // slotId -> WebContentsView
  const attached = new Set();
  let hidden = false;
  let locked = false; // app lock: nothing is shown, whatever the dashboard asks
  const lastUsed = new Map(); // slotId -> time it was last on screen / typed into / focused
  const slept = new Set(); // put to sleep to save memory; reloads when shown again
  const used = (id) => lastUsed.set(id, Date.now());
  let lastLayout = [];

  function ensure(slotId) {
    let view = views.get(slotId);
    if (view && !view.webContents.isDestroyed()) return view;
    const slot = db.getSlot(slotId);
    if (!slot) throw new Error('Unknown slot');
    const url = profiles.urlFor(slot);
    if (!url) throw new Error(profiles.NO_URL);

    slept.delete(slotId);
    used(slotId);
    view = new WebContentsView({ webPreferences: profiles.webPreferencesFor(slotId) });
    view.setBackgroundColor('#0b0b10');
    profiles.wireContents(view.webContents, slotId);
    // Lets the dashboard show which panes are making sound.
    view.webContents.on('audio-state-changed', () => onChange());
    view.webContents.on('focus', () => {
      used(slotId);
      onFocus(slotId);
    });
    view.webContents.on('before-input-event', () => used(slotId));
    view.webContents.on('destroyed', () => {
      views.delete(slotId);
      attached.delete(slotId);
    });
    views.set(slotId, view);
    db.logActivity(slotId, 'pane_opened', url);
    profiles.touch(slotId);
    profiles.ready(slotId).then(() => !view.webContents.isDestroyed() && view.webContents.loadURL(url));
    return view;
  }

  // layout: [{ slotId, bounds: {x, y, width, height} }] in window content coordinates.
  function setLayout(layout) {
    lastLayout = Array.isArray(layout) ? layout : [];
    apply();
  }

  function setLocked(l) {
    locked = !!l;
    apply();
  }

  function setHidden(h) {
    hidden = !!h;
    apply();
  }

  function apply() {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    const want = new Map();
    if (!hidden && !locked) {
      for (const { slotId, bounds } of lastLayout) {
        if (!slotId || !bounds || bounds.width < 1 || bounds.height < 1) continue;
        try {
          ensure(slotId);
        } catch {
          continue;
        }
        want.set(slotId, {
          x: Math.round(bounds.x),
          y: Math.round(bounds.y),
          width: Math.round(bounds.width),
          height: Math.round(bounds.height),
        });
      }
    }
    for (const id of [...attached]) {
      if (!want.has(id)) {
        const v = views.get(id);
        if (v) win.contentView.removeChildView(v);
        attached.delete(id);
      }
    }
    for (const [id, b] of want) {
      used(id);
      const v = views.get(id);
      if (!attached.has(id)) {
        win.contentView.addChildView(v);
        attached.add(id);
      }
      v.setBounds(b);
    }
  }

  function contents(slotId) {
    const v = views.get(slotId);
    return v && !v.webContents.isDestroyed() ? v.webContents : null;
  }

  function reload(slotId) {
    contents(slotId)?.reload();
  }
  function back(slotId) {
    const wc = contents(slotId);
    if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  }
  function home(slotId) {
    const slot = db.getSlot(slotId);
    const wc = contents(slotId);
    if (slot && wc) wc.loadURL(profiles.urlFor(slot));
  }

  function destroy(slotId) {
    const v = views.get(slotId);
    if (!v) return;
    const win = getWindow();
    if (win && !win.isDestroyed() && attached.has(slotId)) win.contentView.removeChildView(v);
    attached.delete(slotId);
    views.delete(slotId);
    if (!v.webContents.isDestroyed()) v.webContents.close();
  }

  // A view only receives keyboard input while it's on screen. For accounts that aren't in a
  // visible pane, dock the view *underneath* the dashboard (index 0) for the duration of fn:
  // inside the window, so Chromium treats it as visible, but covered, so you never see it.
  async function withInput(slotId, fn) {
    const view = ensure(slotId);
    used(slotId);
    const win = getWindow();
    // While the app is locked nothing is docked on screen, so this takes the hidden path below:
    // the view sits underneath the lock screen while it's typed into, never visible.
    if (attached.has(slotId) || !win || win.isDestroyed()) return fn(view.webContents);
    const [w, h] = win.getContentSize();
    win.contentView.addChildView(view, 0);
    view.setBounds({ x: 0, y: 0, width: w, height: h });
    try {
      return await fn(view.webContents);
    } finally {
      if (!attached.has(slotId) && !view.webContents.isDestroyed()) win.contentView.removeChildView(view);
    }
  }

  function setMuted(slotId, muted) {
    contents(slotId)?.setAudioMuted(!!muted);
    onChange();
  }

  function audioState(slotId) {
    const wc = contents(slotId);
    return wc ? { audible: wc.isCurrentlyAudible(), muted: wc.isAudioMuted() } : { audible: false, muted: false };
  }

  // Free memory: unload accounts that aren't on screen and haven't been used for a while.
  // Never while Muse is working on something or playing audio.
  function sleepIdle(minutes, isBusy) {
    if (!minutes) return [];
    const cutoff = Date.now() - minutes * 60_000;
    const out = [];
    for (const id of [...views.keys()]) {
      if (attached.has(id)) continue;
      const wc = contents(id);
      if (!wc || wc.isCurrentlyAudible() || isBusy(id)) continue;
      if ((lastUsed.get(id) ?? 0) > cutoff) continue;
      destroy(id);
      slept.add(id);
      out.push(id);
    }
    return out;
  }

  const isAsleep = (id) => slept.has(id) && !views.has(id);
  const liveIds = () => [...views.keys()];

  return { ensure, withInput, setLocked, setMuted, audioState, sleepIdle, isAsleep, setLayout, setHidden, contents, reload, back, home, destroy, liveIds };
}

module.exports = { createPanes };
