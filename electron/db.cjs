// Local SQLite store (Node's built-in node:sqlite, so nothing native to compile).
// Holds account metadata, teams, notes, settings and the activity log.
// Never stores passwords or cookies: those live only in each slot's browser profile.
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');

const COLORS = ['violet', 'sky', 'emerald', 'amber', 'rose', 'fuchsia', 'teal', 'orange', 'lime', 'indigo'];

const MIGRATIONS = [
  // v1: slots, teams, activity log, settings
  `
  CREATE TABLE slots (
    id             TEXT PRIMARY KEY,
    name           TEXT NOT NULL,
    login          TEXT NOT NULL DEFAULT '',
    muse_url       TEXT NOT NULL DEFAULT '',
    notes          TEXT NOT NULL DEFAULT '',
    color          TEXT NOT NULL DEFAULT 'violet',
    is_backup      INTEGER NOT NULL DEFAULT 0,
    sort_order     INTEGER NOT NULL DEFAULT 0,
    signed_in      INTEGER NOT NULL DEFAULT 0,
    last_active_at INTEGER,
    vpn_enabled    INTEGER NOT NULL DEFAULT 0,
    vpn_proxy      TEXT NOT NULL DEFAULT '',
    created_at     INTEGER NOT NULL
  );
  CREATE TABLE teams (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    color      TEXT NOT NULL DEFAULT 'sky',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE slot_teams (
    slot_id TEXT NOT NULL REFERENCES slots(id) ON DELETE CASCADE,
    team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    PRIMARY KEY (slot_id, team_id)
  );
  CREATE TABLE activity (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    slot_id TEXT REFERENCES slots(id) ON DELETE CASCADE,
    kind    TEXT NOT NULL,
    detail  TEXT NOT NULL DEFAULT '',
    at      INTEGER NOT NULL
  );
  CREATE INDEX activity_slot_at ON activity(slot_id, at DESC);
  CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
];

const DEFAULT_SLOTS = [
  { name: 'Milk', color: 'sky' },
  { name: 'Boo', color: 'violet' },
  { name: 'Aeva', color: 'emerald' },
  { name: 'Cereal', color: 'amber' },
];

// Fields the renderer may set. Everything else (signed_in, last_active_at, ...) is main-process owned.
const EDITABLE = {
  name: (v) => {
    const s = String(v ?? '').trim().slice(0, 60);
    if (!s) throw new Error('Name is required');
    return s;
  },
  login: (v) => String(v ?? '').trim().slice(0, 200),
  notes: (v) => String(v ?? '').slice(0, 2000),
  color: (v) => (COLORS.includes(v) ? v : 'violet'),
  is_backup: (v) => (v ? 1 : 0),
  muse_url: (v) => normalizeUrl(v, true),
};

function normalizeUrl(v, allowEmpty) {
  const s = String(v ?? '').trim();
  if (!s) {
    if (allowEmpty) return '';
    throw new Error('URL is required');
  }
  let u;
  try {
    u = new URL(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    throw new Error(`Not a valid URL: ${s}`);
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('URL must be http(s)');
  return u.toString();
}

function rowToSlot(r) {
  return {
    id: r.id,
    name: r.name,
    login: r.login,
    museUrl: r.muse_url,
    notes: r.notes,
    color: r.color,
    isBackup: !!r.is_backup,
    sortOrder: r.sort_order,
    signedIn: !!r.signed_in,
    lastActiveAt: r.last_active_at ?? null,
    vpnEnabled: !!r.vpn_enabled,
    vpnProxy: r.vpn_proxy,
    createdAt: r.created_at,
  };
}

// renderer uses camelCase; map to columns
const CAMEL_TO_COL = { name: 'name', login: 'login', notes: 'notes', color: 'color', isBackup: 'is_backup', museUrl: 'muse_url' };

function openDb(file, { now = () => Date.now(), seed = true } = {}) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

  const version = db.prepare('PRAGMA user_version').get().user_version;
  for (let v = version; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  const api = {
    close: () => db.close(),

    // ---- settings
    getSetting(key, fallback = null) {
      const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
      return r ? JSON.parse(r.value) : fallback;
    },
    setSetting(key, value) {
      db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
        key,
        JSON.stringify(value),
      );
    },
    getSettings() {
      return {
        museUrl: api.getSetting('museUrl', ''),
        composerSelector: api.getSetting('composerSelector', ''),
        sendSelector: api.getSetting('sendSelector', ''),
        panes: api.getSetting('panes', { count: 2, slotIds: [] }),
      };
    },
    updateSettings(patch = {}) {
      if ('museUrl' in patch) api.setSetting('museUrl', normalizeUrl(patch.museUrl, true));
      for (const k of ['composerSelector', 'sendSelector']) {
        if (k in patch) api.setSetting(k, String(patch[k] ?? '').trim().slice(0, 500));
      }
      if ('panes' in patch) {
        const count = [1, 2, 3, 4].includes(patch.panes?.count) ? patch.panes.count : 2;
        const known = new Set(api.listSlots().map((s) => s.id));
        const slotIds = Array.from({ length: 4 }, (_, i) => {
          const id = patch.panes?.slotIds?.[i];
          return known.has(id) ? id : null;
        });
        api.setSetting('panes', { count, slotIds });
      }
      return api.getSettings();
    },

    // ---- slots
    listSlots() {
      return db.prepare('SELECT * FROM slots ORDER BY sort_order, created_at').all().map(rowToSlot);
    },
    getSlot(id) {
      const r = db.prepare('SELECT * FROM slots WHERE id = ?').get(id);
      return r ? rowToSlot(r) : null;
    },
    createSlot(input = {}) {
      const id = crypto.randomUUID();
      const count = db.prepare('SELECT COUNT(*) n, COALESCE(MAX(sort_order), -1) m FROM slots').get();
      const vals = {
        name: EDITABLE.name(input.name ?? `Account ${count.n + 1}`),
        login: EDITABLE.login(input.login),
        notes: EDITABLE.notes(input.notes),
        color: input.color ? EDITABLE.color(input.color) : COLORS[count.n % COLORS.length],
        is_backup: EDITABLE.is_backup(input.isBackup),
        muse_url: EDITABLE.muse_url(input.museUrl),
      };
      db.prepare(
        `INSERT INTO slots (id, name, login, notes, color, is_backup, muse_url, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, vals.name, vals.login, vals.notes, vals.color, vals.is_backup, vals.muse_url, count.m + 1, now());
      api.logActivity(id, 'slot_created', vals.name);
      return api.getSlot(id);
    },
    updateSlot(id, patch = {}) {
      const sets = [];
      const args = [];
      for (const [key, value] of Object.entries(patch)) {
        const col = CAMEL_TO_COL[key];
        if (!col) continue; // ignore non-editable fields
        sets.push(`${col} = ?`);
        args.push(EDITABLE[col](value));
      }
      if (sets.length) db.prepare(`UPDATE slots SET ${sets.join(', ')} WHERE id = ?`).run(...args, id);
      return api.getSlot(id);
    },
    deleteSlot(id) {
      db.prepare('DELETE FROM slots WHERE id = ?').run(id);
    },
    reorderSlots(ids) {
      const stmt = db.prepare('UPDATE slots SET sort_order = ? WHERE id = ?');
      db.exec('BEGIN');
      try {
        ids.forEach((id, i) => stmt.run(i, id));
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      return api.listSlots();
    },
    // main-process only
    setSignedIn(id, signedIn) {
      const prev = db.prepare('SELECT signed_in FROM slots WHERE id = ?').get(id);
      if (!prev) return false;
      const next = signedIn ? 1 : 0;
      if (prev.signed_in === next) return false;
      db.prepare('UPDATE slots SET signed_in = ? WHERE id = ?').run(next, id);
      api.logActivity(id, signedIn ? 'signed_in' : 'signed_out');
      return true;
    },
    touchSlot(id) {
      db.prepare('UPDATE slots SET last_active_at = ? WHERE id = ?').run(now(), id);
    },

    // ---- activity
    logActivity(slotId, kind, detail = '') {
      db.prepare('INSERT INTO activity (slot_id, kind, detail, at) VALUES (?, ?, ?, ?)').run(slotId, kind, String(detail), now());
    },
    countActivity(kind, since) {
      return db.prepare('SELECT COUNT(*) n FROM activity WHERE kind = ? AND at >= ?').get(kind, since).n;
    },
    listActivity({ slotId = null, limit = 50 } = {}) {
      const lim = Math.max(1, Math.min(500, Number(limit) || 50));
      const rows = slotId
        ? db.prepare('SELECT * FROM activity WHERE slot_id = ? ORDER BY at DESC, id DESC LIMIT ?').all(slotId, lim)
        : db.prepare('SELECT * FROM activity ORDER BY at DESC, id DESC LIMIT ?').all(lim);
      return rows.map((r) => ({ id: r.id, slotId: r.slot_id, kind: r.kind, detail: r.detail, at: r.at }));
    },
  };

  if (seed && !api.getSetting('seeded', false)) {
    if (db.prepare('SELECT COUNT(*) n FROM slots').get().n === 0) {
      for (const s of DEFAULT_SLOTS) api.createSlot(s);
    }
    api.setSetting('seeded', true);
  }

  return api;
}

module.exports = { openDb, normalizeUrl, COLORS };
