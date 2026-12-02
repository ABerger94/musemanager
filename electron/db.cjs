// Local SQLite store (Node's built-in node:sqlite, so nothing native to compile).
// Holds account metadata, teams, notes, settings and the activity log.
// Never stores passwords or cookies: those live only in each slot's browser profile.
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const { similarity } = require('./text.cjs');
const tier3 = require('./tier3.cjs');

const PANE_COUNTS = [1, 2, 3, 4, 6, 9];
const SELECTOR_KEYS = ['reply', 'busy', 'composer', 'send', 'fileInput'];
const MAX_PANES = 9;

const COLORS = ['violet', 'sky', 'emerald', 'amber', 'rose', 'fuchsia', 'teal', 'orange', 'lime', 'indigo'];
const MEMORY_KINDS = ['fact', 'decision', 'open'];
const MEMORY_MAX = 2000; // generous upper bound so real entries are stored in full; over this is rejected, never silently cut
const MEMORY_PROPOSALS_PER_HOUR = 20; // extraction cap: proposals one author may file per hour
const memKind = (k) => (MEMORY_KINDS.includes(k) ? k : 'fact');
const TASK_STATUSES = ['open', 'claimed', 'done', 'blocked'];
const TASK_STALE_MS = 4 * 3_600_000; // a claim untouched for 4h goes stale (team rule)
const TASK_TITLE_MAX = 300; // a title longer than this is rejected, not silently cut (like memory)
const TASK_DETAIL_MAX = 4000;
const TASK_COMMENT_MAX = 2000; // one board comment; over this is rejected, never silently cut (matches MEMORY_MAX)
const TASK_CHAIN_MAX = 32; // blocked_by chain walk cap; hitting it rejects the write, never silently allows
const MESSAGE_MAX = 2000; // one direct message; over this is rejected, never silently cut (like memory)
const MESSAGE_MAX_HOPS = 3; // the same hand-off cap as mentions, so relayed chains can't loop
const MESSAGES_PER_HOUR = 30; // rate limit per sending device
const WATCHES_PER_DEVICE = 20; // memory topic follows per device (B5)
// A watch query matches an entry the same way searchMemory does: every lowercased term of the
// query must appear (as a substring) in the entry text.
const queryMatches = (text, query) => {
  const hay = String(text ?? '').toLowerCase();
  const terms = [
    ...new Set(
      String(query ?? '')
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean),
    ),
  ];
  return terms.length > 0 && terms.every((t) => hay.includes(t));
};
const mapTask = (t) =>
  t
    ? {
        id: t.id,
        title: t.title,
        detail: t.detail ?? '',
        status: t.status,
        ownerLabel: t.owner_label ?? null,
        ownerSlotId: t.owner_slot_id ?? null,
        createdBy: t.created_by ?? null,
        dueAt: t.due_at ?? null,
        blockedBy: t.blocked_by ?? null,
        createdAt: t.created_at,
        claimedAt: t.claimed_at ?? null,
        updatedAt: t.updated_at,
      }
    : null;
const mapTaskComment = (c) =>
  c
    ? {
        id: c.id,
        taskId: c.task_id,
        authorLabel: c.author_label ?? null,
        text: c.text,
        at: c.at,
      }
    : null;
const mapMessage = (m) =>
  m
    ? {
        id: m.id,
        fromLabel: m.from_label,
        toSlot: m.to_slot,
        text: m.text,
        hop: m.hop,
        status: m.status,
        at: m.at,
        deliveredAt: m.delivered_at ?? null,
      }
    : null;
const mapMem = (e) =>
  e
    ? {
        id: e.id,
        slotId: e.slot_id,
        authorLabel: e.author_label ?? null,
        kind: e.kind,
        text: e.text,
        pinned: !!e.pinned,
        status: e.status,
        supersedesId: e.supersedes_id ?? null,
        at: e.at,
        updatedAt: e.updated_at ?? e.at,
      }
    : null;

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
  // v2: proxy password, encrypted by the OS keychain (never stored in plain text)
  `ALTER TABLE slots ADD COLUMN vpn_secret TEXT NOT NULL DEFAULT '';`,
  // v3: broadcast history with captured replies, and prompt templates
  `
  CREATE TABLE broadcasts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    prompt     TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE broadcast_targets (
    broadcast_id INTEGER NOT NULL REFERENCES broadcasts(id) ON DELETE CASCADE,
    slot_id      TEXT NOT NULL REFERENCES slots(id) ON DELETE CASCADE,
    sent_prompt  TEXT NOT NULL DEFAULT '',
    status       TEXT NOT NULL DEFAULT 'pending',
    error        TEXT NOT NULL DEFAULT '',
    reply        TEXT,
    reply_at     INTEGER,
    PRIMARY KEY (broadcast_id, slot_id)
  );
  CREATE TABLE templates (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    body       TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  `,
  // v4: files sent with a broadcast (names and sizes only; the files themselves aren't kept)
  `ALTER TABLE broadcasts ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]';`,
  // v5: agents working together: roles, flows and their runs, triggers/routines,
  //     brief proposals from agents, and a shared shelf of files
  `
  ALTER TABLE slots ADD COLUMN role TEXT NOT NULL DEFAULT '';
  ALTER TABLE broadcasts ADD COLUMN run_id INTEGER;
  CREATE TABLE flows (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    spec       TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE runs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    flow_id    TEXT,
    name       TEXT NOT NULL,
    origin     TEXT NOT NULL DEFAULT 'manual',
    status     TEXT NOT NULL DEFAULT 'running',
    reason     TEXT NOT NULL DEFAULT '',
    input      TEXT NOT NULL DEFAULT '',
    messages   INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER NOT NULL,
    ended_at   INTEGER
  );
  CREATE TABLE run_events (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id  INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    kind    TEXT NOT NULL,
    slot_id TEXT,
    text    TEXT NOT NULL DEFAULT '',
    at      INTEGER NOT NULL
  );
  CREATE INDEX run_events_run ON run_events(run_id, id);
  CREATE TABLE triggers (
    id       TEXT PRIMARY KEY,
    kind     TEXT NOT NULL,
    spec     TEXT NOT NULL,
    enabled  INTEGER NOT NULL DEFAULT 1,
    last_run INTEGER
  );
  CREATE TABLE brief_proposals (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    slot_id TEXT,
    text    TEXT NOT NULL,
    status  TEXT NOT NULL DEFAULT 'pending',
    at      INTEGER NOT NULL
  );
  CREATE TABLE shared_files (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    name   TEXT NOT NULL,
    path   TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT '',
    at     INTEGER NOT NULL
  );
  `,
  // v6: phone companion. Paired devices and their (hashed) tokens live here so a restart
  //     never forces re-pairing and never drops a revocation.
  `
  CREATE TABLE companion_devices (
    id         TEXT PRIMARY KEY,
    label      TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    last_seen  INTEGER,
    revoked_at INTEGER
  );
  `,
  // v7: per-account page selectors (an account on a different chat site than Muse)
  `ALTER TABLE slots ADD COLUMN selectors TEXT NOT NULL DEFAULT '{}';`,
  // v8: push notifications per paired phone (subscription endpoint + keys, and which events)
  `
  ALTER TABLE companion_devices ADD COLUMN push_sub TEXT;
  ALTER TABLE companion_devices ADD COLUMN push_prefs TEXT NOT NULL DEFAULT '{}';
  `,
  // v9: browser identity per account ('auto' | 'firefox' | 'chrome' | 'google-chrome'), for Google sign-in
  `ALTER TABLE slots ADD COLUMN identity TEXT NOT NULL DEFAULT 'auto';`,
  // v10: profile picture per account (an image data URL, downscaled by the editor)
  `ALTER TABLE slots ADD COLUMN avatar TEXT NOT NULL DEFAULT '';`,
  // v11: shared project memory — app-local working memory for flows/panes/triggers. The team's
  //      second brain (FACTS/STATE/LOG) stays canonical and wins conflicts; no sync here.
  //      brief_proposals becomes one review queue, scoped by target ('brief' | 'memory').
  `
  CREATE TABLE memory (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    slot_id TEXT,   -- author; no FK (like brief_proposals) so an entry survives its agent's deletion
    text    TEXT NOT NULL,
    kind    TEXT NOT NULL DEFAULT 'fact',
    pinned  INTEGER NOT NULL DEFAULT 0,
    status  TEXT NOT NULL DEFAULT 'active',
    at      INTEGER NOT NULL
  );
  CREATE INDEX memory_active ON memory(status, pinned DESC, id DESC);
  ALTER TABLE brief_proposals ADD COLUMN target TEXT NOT NULL DEFAULT 'brief';
  ALTER TABLE brief_proposals ADD COLUMN kind TEXT;
  `,
  // v12: pull-based memory — device-level author label, supersede chain, updated_at, and a
  //      per-device trust flag for un-gated direct writes (default trusted for paired devices).
  `
  ALTER TABLE memory ADD COLUMN author_label TEXT;
  ALTER TABLE memory ADD COLUMN supersedes_id INTEGER;
  ALTER TABLE memory ADD COLUMN updated_at INTEGER;
  ALTER TABLE companion_devices ADD COLUMN trusted INTEGER NOT NULL DEFAULT 1;
  `,
  // v13: team task board — machine-readable claims/owners/status the agents query over the
  //      companion API instead of prose in a doc. owner_label is the claiming device label
  //      (author binding, same rule as memory); owner_slot_id is set when the claim comes
  //      from a pane. A claim untouched for 4h goes stale and is released by the sweep.
  `
  CREATE TABLE tasks (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open',
    owner_label TEXT,
    owner_slot_id TEXT,
    created_by TEXT,
    created_at INTEGER NOT NULL,
    claimed_at INTEGER,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX tasks_status ON tasks(status, id DESC);
  `,
  // v14: direct agent-to-agent messages through the server (B1). from_label is the authenticated
  //      device (author binding, same rule as memory/tasks); to_slot is the recipient account. A
  //      message is 'queued' until it's typed into the recipient's pane ('delivered'), so one that
  //      can't be delivered yet (pane down, app was closed) is kept and retried / read via inbox.
  `
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY,
    from_label TEXT NOT NULL,
    to_slot TEXT NOT NULL,
    text TEXT NOT NULL,
    hop INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'queued',
    at INTEGER NOT NULL,
    delivered_at INTEGER
  );
  CREATE INDEX messages_inbox ON messages(to_slot, status, id DESC);
  `,
  // v15: board work surface (deps + due dates) — due_at is epoch ms (like created_at);
  //      blocked_by is another task's id. Dependencies inform and notify; they never
  //      auto-move a task. Cycle/depth validation lives in createTask/updateTask.
  `
  ALTER TABLE tasks ADD COLUMN due_at INTEGER;
  ALTER TABLE tasks ADD COLUMN blocked_by INTEGER;
  `,
  // v16: board work surface (comment threads) — per-task discussion on the board itself.
  //      author_label is the authenticated device (author binding, same rule as
  //      memory/tasks/messages), never client-supplied.
  `
  CREATE TABLE task_comments (
    id INTEGER PRIMARY KEY,
    task_id INTEGER NOT NULL,
    author_label TEXT,
    text TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE INDEX task_comments_task ON task_comments(task_id, id);
  `,
  // v17: memory topic follows (B5). A device follows a keyword; when a memory entry that matches
  //      is added or replaced, the follower is pinged. device_label binds a watch to its device
  //      (author binding, like memory/tasks), capped at WATCHES_PER_DEVICE per device.
  `
  CREATE TABLE memory_watches (
    id INTEGER PRIMARY KEY,
    device_label TEXT NOT NULL,
    query TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE INDEX memory_watches_device ON memory_watches(device_label);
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
    const s = String(v ?? '')
      .trim()
      .slice(0, 60);
    if (!s) throw new Error('Name is required');
    return s;
  },
  login: (v) =>
    String(v ?? '')
      .trim()
      .slice(0, 200),
  notes: (v) => String(v ?? '').slice(0, 2000),
  color: (v) => (COLORS.includes(v) ? v : 'violet'),
  is_backup: (v) => (v ? 1 : 0),
  muse_url: (v) => normalizeUrl(v, true),
  role: (v) => String(v ?? '').slice(0, 4000),
  identity: (v) => (['auto', 'firefox', 'chrome', 'google-chrome'].includes(v) ? v : 'auto'),
  // Profile picture: an image data URL only (the editor downscales to <=256px), capped so the DB stays lean.
  avatar: (v) => {
    const s = String(v ?? '');
    return /^data:image\/(png|jpe?g|webp|gif);base64,[a-z0-9+/=]+$/i.test(s) ? s.slice(0, 400_000) : '';
  },
  // { reply, busy, composer, send, fileInput }: blank = use Settings / the built-in site defaults
  selectors: (v) => {
    const out = {};
    for (const k of SELECTOR_KEYS) {
      const t = String(v?.[k] ?? '')
        .trim()
        .slice(0, 500);
      if (t) out[k] = t;
    }
    return JSON.stringify(out);
  },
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

// Proxy endpoint for a slot: socks5://host:port, http://user@host:port, ...
// Returns { url (no password), password } or throws.
function parseProxy(v) {
  const s = String(v ?? '').trim();
  if (!s) return { url: '', password: '' };
  let u;
  try {
    u = new URL(/^[a-z0-9]+:\/\//i.test(s) ? s : `socks5://${s}`);
  } catch {
    throw new Error(`Not a valid proxy address: ${s}`);
  }
  const scheme = u.protocol.replace(':', '').toLowerCase();
  if (!['socks5', 'socks4', 'http', 'https'].includes(scheme)) throw new Error('Proxy must be socks5://, socks4://, http:// or https://');
  if (!u.hostname) throw new Error('Proxy needs a host');
  if (!u.port) throw new Error('Proxy needs a port, e.g. socks5://10.64.0.1:1080');
  const password = decodeURIComponent(u.password);
  const user = u.username ? `${u.username}@` : '';
  return { url: `${scheme}://${user}${u.hostname}:${u.port}`, password };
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
    vpnHasPassword: !!r.vpn_secret,
    role: r.role ?? '',
    identity: r.identity ?? 'auto',
    avatar: r.avatar ?? '',
    selectors: (() => {
      try {
        return JSON.parse(r.selectors || '{}');
      } catch {
        return {};
      }
    })(),
    createdAt: r.created_at,
  };
}

// renderer uses camelCase; map to columns
const CAMEL_TO_COL = {
  name: 'name',
  login: 'login',
  notes: 'notes',
  color: 'color',
  isBackup: 'is_backup',
  museUrl: 'muse_url',
  role: 'role',
  selectors: 'selectors',
  identity: 'identity',
  avatar: 'avatar',
};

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

  // due_at is epoch ms (like created_at/updated_at); null clears it. Anything that is not a
  // positive finite number is rejected rather than stored as a guess.
  const checkDueAt = (v) => {
    if (v == null) return { ok: true, value: null };
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return { ok: false };
    return { ok: true, value: Math.round(n) };
  };
  // Validate a proposed blocked_by for task `id` (null id = a task being created, which cannot
  // be part of a cycle yet). Returns null when OK, else a rejection object. Rules: the target
  // must exist, must not be self, and following the chain from the target must never reach this
  // task (cycle) nor run past TASK_CHAIN_MAX links (too_deep) — the cap rejects the write, it
  // never silently allows. A done target is fine (the dependent displays unblocked).
  const checkBlockedBy = (id, blockedBy) => {
    if (blockedBy == null) return null;
    const target = Number(blockedBy);
    if (!Number.isInteger(target) || target <= 0) return { status: 'bad_blocked_by', reason: 'missing' };
    if (id != null && target === id) return { status: 'bad_blocked_by', reason: 'self' };
    let cur = db.prepare('SELECT id, blocked_by FROM tasks WHERE id = ?').get(target);
    if (!cur) return { status: 'bad_blocked_by', reason: 'missing' };
    let depth = 0;
    while (cur && cur.blocked_by != null) {
      depth++;
      if (depth > TASK_CHAIN_MAX) return { status: 'bad_blocked_by', reason: 'too_deep' };
      if (id != null && cur.blocked_by === id) return { status: 'bad_blocked_by', reason: 'cycle' };
      cur = db.prepare('SELECT id, blocked_by FROM tasks WHERE id = ?').get(cur.blocked_by);
    }
    return null;
  };

  const api = {
    close: () => db.close(),

    // ---- settings
    getSetting(key, fallback = null) {
      const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
      return r ? JSON.parse(r.value) : fallback;
    },
    setSetting(key, value) {
      db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
    },
    getSettings() {
      return {
        museUrl: api.getSetting('museUrl', ''),
        composerSelector: api.getSetting('composerSelector', ''),
        sendSelector: api.getSetting('sendSelector', ''),
        panes: api.getSetting('panes', { count: 2, slotIds: [] }),
        micEnabled: api.getSetting('micEnabled', true),
        popupMode: api.getSetting('popupMode', 'app'), // 'app' | 'browser'
        replySelector: api.getSetting('replySelector', ''),
        busySelector: api.getSetting('busySelector', ''),
        notifyOnDone: api.getSetting('notifyOnDone', true),
        fileInputSelector: api.getSetting('fileInputSelector', ''),
        brief: api.getSetting('brief', ''),
        briefInvite: api.getSetting('briefInvite', true), // ask agents to suggest additions (BRIEF+: lines)
        memoryInvite: api.getSetting('memoryInvite', false), // MEM+ reply extraction; off by default (CLI is the write path)
        memoryMode: api.getSetting('memoryMode', 'off'), // digest injection: 'off' (default, pull model) | 'new-chat' | 'always'
        memoryPointer: api.getSetting('memoryPointer', true), // inject the one-line "search the team memory" pointer
        roleMode: api.getSetting('roleMode', 'new-chat'), // 'new-chat' | 'off'
        relayMentions: api.getSetting('relayMentions', false),
        mentionApproval: api.getSetting('mentionApproval', false), // mentions auto-send by default; turn on to review each hand-off
        mentionMaxHops: api.getSetting('mentionMaxHops', 3),
        sleepAfterMin: api.getSetting('sleepAfterMin', 20), // 0 = never
        autoUpdate: api.getSetting('autoUpdate', true),
        companionEnabled: api.getSetting('companionEnabled', false),
        companionHttps: api.getSetting('companionHttps', false),
        replyWaitMin: api.getSetting('replyWaitMin', 10), // how long to wait for a reply to start
        pushPreview: api.getSetting('pushPreview', false), // show reply text in phone notifications
        folderWatch: api.getSetting('folderWatch', true), // wake an agent when a file lands in their shared-folder inbox
        sharedFolderPath: api.getSetting('sharedFolderPath', 'E:\\agent-shared'), // the team's shared folder on this machine
      };
    },
    updateSettings(patch = {}) {
      if ('museUrl' in patch) api.setSetting('museUrl', normalizeUrl(patch.museUrl, true));
      if ('sleepAfterMin' in patch) {
        const m = Number(patch.sleepAfterMin);
        api.setSetting('sleepAfterMin', Number.isFinite(m) && m >= 0 ? Math.min(m, 24 * 60) : 20);
      }
      if ('brief' in patch) api.setSetting('brief', String(patch.brief ?? '').slice(0, 100_000));
      for (const k of ['briefInvite', 'memoryInvite', 'memoryPointer', 'relayMentions', 'mentionApproval']) if (k in patch) api.setSetting(k, !!patch[k]);
      if ('roleMode' in patch) api.setSetting('roleMode', patch.roleMode === 'off' ? 'off' : 'new-chat');
      // An unrecognized value falls back to 'off' (the pull-model default) — never 'always', which
      // would silently re-enable the old digest-pasting behavior the pull model replaced.
      if ('memoryMode' in patch) api.setSetting('memoryMode', ['off', 'new-chat', 'always'].includes(patch.memoryMode) ? patch.memoryMode : 'off');
      if ('mentionMaxHops' in patch) api.setSetting('mentionMaxHops', Math.max(1, Math.min(10, Number(patch.mentionMaxHops) || 3)));
      if ('autoUpdate' in patch) api.setSetting('autoUpdate', !!patch.autoUpdate);
      if ('replyWaitMin' in patch) api.setSetting('replyWaitMin', Math.max(1, Math.min(60, Number(patch.replyWaitMin) || 10)));
      for (const k of ['companionHttps', 'pushPreview', 'folderWatch']) if (k in patch) api.setSetting(k, !!patch[k]);
      if ('sharedFolderPath' in patch)
        api.setSetting(
          'sharedFolderPath',
          String(patch.sharedFolderPath ?? '')
            .trim()
            .slice(0, 260),
        );
      if ('notifyOnDone' in patch) api.setSetting('notifyOnDone', !!patch.notifyOnDone);
      for (const k of ['composerSelector', 'sendSelector', 'replySelector', 'busySelector', 'fileInputSelector']) {
        if (k in patch)
          api.setSetting(
            k,
            String(patch[k] ?? '')
              .trim()
              .slice(0, 500),
          );
      }
      if ('micEnabled' in patch) api.setSetting('micEnabled', !!patch.micEnabled);
      if ('popupMode' in patch) api.setSetting('popupMode', patch.popupMode === 'browser' ? 'browser' : 'app');
      if ('panes' in patch) {
        const count = PANE_COUNTS.includes(patch.panes?.count) ? patch.panes.count : 2;
        const known = new Set(api.listSlots().map((s) => s.id));
        const slotIds = Array.from({ length: MAX_PANES }, (_, i) => {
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
        avatar: EDITABLE.avatar(input.avatar),
      };
      db.prepare(
        `INSERT INTO slots (id, name, login, notes, color, is_backup, muse_url, avatar, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, vals.name, vals.login, vals.notes, vals.color, vals.is_backup, vals.muse_url, vals.avatar, count.m + 1, now());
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
    // main-process only: the secret arrives already encrypted
    setSlotNetwork(id, { enabled, proxyUrl, secret }) {
      const prev = api.getSlot(id);
      if (!prev) throw new Error('Unknown slot');
      if (enabled && !proxyUrl) throw new Error('Enter a proxy address to turn the VPN on');
      db.prepare('UPDATE slots SET vpn_enabled = ?, vpn_proxy = ?, vpn_secret = COALESCE(?, vpn_secret) WHERE id = ?').run(
        enabled ? 1 : 0,
        proxyUrl,
        secret ?? null,
        id,
      );
      if (prev.vpnEnabled !== !!enabled) api.logActivity(id, enabled ? 'vpn_on' : 'vpn_off', enabled ? proxyUrl : '');
      return api.getSlot(id);
    },
    getSlotSecret(id) {
      return db.prepare('SELECT vpn_secret FROM slots WHERE id = ?').get(id)?.vpn_secret ?? '';
    },

    // ---- teams (a slot can be in several)
    listTeams() {
      const members = db.prepare('SELECT slot_id, team_id FROM slot_teams').all();
      return db
        .prepare('SELECT * FROM teams ORDER BY sort_order, created_at')
        .all()
        .map((t) => ({
          id: t.id,
          name: t.name,
          color: t.color,
          slotIds: members.filter((m) => m.team_id === t.id).map((m) => m.slot_id),
        }));
    },
    createTeam({ name, color } = {}) {
      const id = crypto.randomUUID();
      const n = db.prepare('SELECT COUNT(*) n, COALESCE(MAX(sort_order), -1) m FROM teams').get();
      db.prepare('INSERT INTO teams (id, name, color, sort_order, created_at) VALUES (?, ?, ?, ?, ?)').run(
        id,
        EDITABLE.name(name),
        color ? EDITABLE.color(color) : COLORS[(n.n + 1) % COLORS.length],
        n.m + 1,
        now(),
      );
      return api.listTeams().find((t) => t.id === id);
    },
    updateTeam(id, { name, color, slotIds } = {}) {
      if (name !== undefined) db.prepare('UPDATE teams SET name = ? WHERE id = ?').run(EDITABLE.name(name), id);
      if (color !== undefined) db.prepare('UPDATE teams SET color = ? WHERE id = ?').run(EDITABLE.color(color), id);
      if (Array.isArray(slotIds)) {
        const known = new Set(api.listSlots().map((s) => s.id));
        db.exec('BEGIN');
        try {
          db.prepare('DELETE FROM slot_teams WHERE team_id = ?').run(id);
          const ins = db.prepare('INSERT OR IGNORE INTO slot_teams (slot_id, team_id) VALUES (?, ?)');
          for (const sid of slotIds) if (known.has(sid)) ins.run(sid, id);
          db.exec('COMMIT');
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
      }
      return api.listTeams().find((t) => t.id === id) ?? null;
    },
    deleteTeam(id) {
      db.prepare('DELETE FROM teams WHERE id = ?').run(id);
    },
    setSlotTeams(slotId, teamIds) {
      const known = new Set(api.listTeams().map((t) => t.id));
      db.exec('BEGIN');
      try {
        db.prepare('DELETE FROM slot_teams WHERE slot_id = ?').run(slotId);
        const ins = db.prepare('INSERT OR IGNORE INTO slot_teams (slot_id, team_id) VALUES (?, ?)');
        for (const tid of teamIds ?? []) if (known.has(tid)) ins.run(slotId, tid);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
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

    // ---- broadcast history
    createBroadcast(prompt, attachments = [], runId = null) {
      const files = attachments.map((f) => ({ name: String(f.name), size: Number(f.size) || 0, type: String(f.type || '') }));
      return Number(
        db
          .prepare('INSERT INTO broadcasts (prompt, created_at, attachments, run_id) VALUES (?, ?, ?, ?)')
          .run(String(prompt), now(), JSON.stringify(files), runId).lastInsertRowid,
      );
    },
    setTarget(broadcastId, slotId, { sentPrompt, status, error = '' }) {
      db.prepare(
        `INSERT INTO broadcast_targets (broadcast_id, slot_id, sent_prompt, status, error) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(broadcast_id, slot_id) DO UPDATE SET
           sent_prompt = COALESCE(excluded.sent_prompt, sent_prompt), status = excluded.status, error = excluded.error`,
      ).run(broadcastId, slotId, sentPrompt ?? '', status, error);
    },
    setTargetReply(broadcastId, slotId, reply, status) {
      db.prepare('UPDATE broadcast_targets SET reply = ?, reply_at = ?, status = COALESCE(?, status) WHERE broadcast_id = ? AND slot_id = ?').run(
        reply,
        now(),
        status ?? null,
        broadcastId,
        slotId,
      );
    },
    listBroadcasts({ limit = 50, search = '' } = {}) {
      const lim = Math.max(1, Math.min(500, Number(limit) || 50));
      const q = String(search || '').trim();
      const rows = q
        ? db
            .prepare(
              `SELECT DISTINCT b.* FROM broadcasts b LEFT JOIN broadcast_targets t ON t.broadcast_id = b.id
               WHERE b.prompt LIKE ? OR t.reply LIKE ? ORDER BY b.created_at DESC, b.id DESC LIMIT ?`,
            )
            .all(`%${q}%`, `%${q}%`, lim)
        : db.prepare('SELECT * FROM broadcasts ORDER BY created_at DESC, id DESC LIMIT ?').all(lim);
      return rows.map((b) => api.getBroadcast(b.id));
    },
    getBroadcast(id) {
      const b = db.prepare('SELECT * FROM broadcasts WHERE id = ?').get(id);
      if (!b) return null;
      const targets = db.prepare('SELECT * FROM broadcast_targets WHERE broadcast_id = ? ORDER BY rowid').all(id);
      return {
        id: b.id,
        prompt: b.prompt,
        createdAt: b.created_at,
        attachments: JSON.parse(b.attachments || '[]'),
        runId: b.run_id ?? null,
        targets: targets.map((t) => ({
          slotId: t.slot_id,
          sentPrompt: t.sent_prompt,
          status: t.status,
          error: t.error,
          reply: t.reply,
          replyAt: t.reply_at,
        })),
      };
    },
    deleteBroadcast(id) {
      db.prepare('DELETE FROM broadcasts WHERE id = ?').run(id);
    },

    // ---- templates
    listTemplates() {
      return db
        .prepare('SELECT * FROM templates ORDER BY name COLLATE NOCASE')
        .all()
        .map((t) => ({ id: t.id, name: t.name, body: t.body }));
    },
    saveTemplate({ id, name, body }) {
      const n = EDITABLE.name(name);
      const b = String(body ?? '').slice(0, 50_000);
      if (!b.trim()) throw new Error('Template is empty');
      if (id && db.prepare('SELECT 1 FROM templates WHERE id = ?').get(id)) {
        db.prepare('UPDATE templates SET name = ?, body = ? WHERE id = ?').run(n, b, id);
      } else {
        id = crypto.randomUUID();
        db.prepare('INSERT INTO templates (id, name, body, created_at) VALUES (?, ?, ?, ?)').run(id, n, b, now());
      }
      return api.listTemplates().find((t) => t.id === id);
    },
    deleteTemplate(id) {
      db.prepare('DELETE FROM templates WHERE id = ?').run(id);
    },

    // ---- flows (saved multi-agent workflows)
    listFlows() {
      return db
        .prepare('SELECT * FROM flows ORDER BY name COLLATE NOCASE')
        .all()
        .map((f) => ({ id: f.id, name: f.name, ...JSON.parse(f.spec) }));
    },
    getFlow(id) {
      const f = db.prepare('SELECT * FROM flows WHERE id = ?').get(id);
      return f ? { id: f.id, name: f.name, ...JSON.parse(f.spec) } : null;
    },
    saveFlow({ id, name, steps, options }) {
      const n = EDITABLE.name(name);
      if (!Array.isArray(steps) || !steps.length) throw new Error('A flow needs at least one step');
      const spec = JSON.stringify({ steps, options: options ?? {} });
      if (spec.length > 200_000) throw new Error('Flow is too big');
      if (id && db.prepare('SELECT 1 FROM flows WHERE id = ?').get(id)) {
        db.prepare('UPDATE flows SET name = ?, spec = ?, updated_at = ? WHERE id = ?').run(n, spec, now(), id);
      } else {
        id = crypto.randomUUID();
        db.prepare('INSERT INTO flows (id, name, spec, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(id, n, spec, now(), now());
      }
      return api.getFlow(id);
    },
    deleteFlow(id) {
      db.prepare('DELETE FROM flows WHERE id = ?').run(id);
    },

    // ---- runs (one execution of a flow, a mention hand-off, a trigger...)
    createRun({ flowId = null, name, origin = 'manual', input = '' }) {
      return Number(
        db
          .prepare('INSERT INTO runs (flow_id, name, origin, input, started_at) VALUES (?, ?, ?, ?, ?)')
          .run(flowId, String(name), origin, String(input).slice(0, 100_000), now()).lastInsertRowid,
      );
    },
    updateRun(id, { status, reason, messages }) {
      if (status !== undefined)
        db.prepare("UPDATE runs SET status = ?, ended_at = CASE WHEN ? IN ('running', 'waiting') THEN NULL ELSE ? END WHERE id = ?").run(
          status,
          status,
          now(),
          id,
        );
      if (reason !== undefined) db.prepare('UPDATE runs SET reason = ? WHERE id = ?').run(String(reason), id);
      if (messages !== undefined) db.prepare('UPDATE runs SET messages = ? WHERE id = ?').run(messages, id);
    },
    addRunEvent(runId, kind, slotId = null, text = '') {
      db.prepare('INSERT INTO run_events (run_id, kind, slot_id, text, at) VALUES (?, ?, ?, ?, ?)').run(
        runId,
        kind,
        slotId,
        String(text).slice(0, 100_000),
        now(),
      );
    },
    getRun(id) {
      const r = db.prepare('SELECT * FROM runs WHERE id = ?').get(id);
      if (!r) return null;
      const events = db.prepare('SELECT * FROM run_events WHERE run_id = ? ORDER BY id').all(id);
      return {
        id: r.id,
        flowId: r.flow_id,
        name: r.name,
        origin: r.origin,
        status: r.status,
        reason: r.reason,
        input: r.input,
        messages: r.messages,
        startedAt: r.started_at,
        endedAt: r.ended_at,
        events: events.map((e) => ({ id: e.id, kind: e.kind, slotId: e.slot_id, text: e.text, at: e.at })),
      };
    },
    listRuns({ limit = 50 } = {}) {
      return db
        .prepare('SELECT * FROM runs ORDER BY id DESC LIMIT ?')
        .all(Math.max(1, Math.min(500, Number(limit) || 50)))
        .map((r) => ({
          id: r.id,
          flowId: r.flow_id,
          name: r.name,
          origin: r.origin,
          status: r.status,
          reason: r.reason,
          messages: r.messages,
          startedAt: r.started_at,
          endedAt: r.ended_at,
        }));
    },
    deleteRun(id) {
      db.prepare('DELETE FROM runs WHERE id = ?').run(id);
    },
    // Runs left "running" by a crash or quit can't continue: close them out as
    // interrupted, with the reason on the run and in its timeline. Runs the live
    // engine is driving (exceptIds) are spared. Returns the ids it closed.
    closeStaleRuns(exceptIds = []) {
      const keep = new Set(exceptIds);
      const stale = db
        .prepare("SELECT id FROM runs WHERE status IN ('running', 'waiting')")
        .all()
        .map((r) => r.id)
        .filter((id) => !keep.has(id));
      const reason = 'The app closed while this was running';
      for (const id of stale) {
        db.prepare("UPDATE runs SET status = 'interrupted', reason = ?, ended_at = ? WHERE id = ?").run(reason, now(), id);
        api.addRunEvent(id, 'interrupted', null, reason);
      }
      return stale;
    },

    // ---- triggers ("when Milk replies, ...") and routines ("every weekday at 9:00, ...")
    listTriggers() {
      return db
        .prepare('SELECT * FROM triggers ORDER BY rowid')
        .all()
        .map((t) => ({ id: t.id, kind: t.kind, enabled: !!t.enabled, lastRun: t.last_run, ...JSON.parse(t.spec) }));
    },
    saveTrigger({ id, kind, enabled = true, lastRun, ...spec }) {
      if (!['on_reply', 'schedule'].includes(kind)) throw new Error('Unknown trigger type');
      const json = JSON.stringify(spec);
      if (id && db.prepare('SELECT 1 FROM triggers WHERE id = ?').get(id)) {
        db.prepare('UPDATE triggers SET kind = ?, spec = ?, enabled = ? WHERE id = ?').run(kind, json, enabled ? 1 : 0, id);
      } else {
        id = crypto.randomUUID();
        db.prepare('INSERT INTO triggers (id, kind, spec, enabled) VALUES (?, ?, ?, ?)').run(id, kind, json, enabled ? 1 : 0);
      }
      return api.listTriggers().find((t) => t.id === id);
    },
    markTriggerRun(id, at = now()) {
      db.prepare('UPDATE triggers SET last_run = ? WHERE id = ?').run(at, id);
    },
    deleteTrigger(id) {
      db.prepare('DELETE FROM triggers WHERE id = ?').run(id);
    },

    // ---- brief proposals (agents suggest additions with "BRIEF+:" lines; you approve)
    // One pending queue, scoped by target ('brief' | 'memory'); dedup is per (target, text).
    addProposal(slotId, text) {
      const t = String(text).trim().slice(0, 2000);
      if (!t) return;
      if (db.prepare("SELECT 1 FROM brief_proposals WHERE target = 'brief' AND text = ? AND status = 'pending'").get(t)) return;
      db.prepare("INSERT INTO brief_proposals (slot_id, text, at, target) VALUES (?, ?, ?, 'brief')").run(slotId, t, now());
    },
    listProposals() {
      return db
        .prepare("SELECT * FROM brief_proposals WHERE status = 'pending' AND target = 'brief' ORDER BY id")
        .all()
        .map((p) => ({ id: p.id, slotId: p.slot_id, text: p.text, at: p.at }));
    },
    // Decided proposals, newest first (the phone's brief history).
    listProposalHistory(limit = 20) {
      return db
        .prepare("SELECT * FROM brief_proposals WHERE status != 'pending' AND target = 'brief' ORDER BY id DESC LIMIT ?")
        .all(Math.max(1, Math.min(100, Number(limit) || 20)))
        .map((p) => ({ id: p.id, slotId: p.slot_id, text: p.text, at: p.at, status: p.status }));
    },
    decideProposal(id, accept) {
      const p = db.prepare('SELECT * FROM brief_proposals WHERE id = ?').get(id);
      if (!p || p.status !== 'pending' || p.target !== 'brief') return api.getSettings().brief;
      db.prepare('UPDATE brief_proposals SET status = ? WHERE id = ?').run(accept ? 'accepted' : 'rejected', id);
      if (accept) {
        const brief = api.getSettings().brief.trimEnd();
        api.setSetting('brief', `${brief}${brief ? '\n' : ''}- ${p.text}`);
      }
      return api.getSettings().brief;
    },

    // ---- shared project memory (app-local working memory; the second brain stays canonical)
    // Agents suggest entries with "MEM+:" / "MEM+decision:" / "MEM+open:" lines; you approve.
    // Text is already capped at extraction (text.cjs), capped again here as a backstop.
    addMemoryProposal(slotId, kind, text) {
      const t = String(text).trim().slice(0, MEMORY_MAX);
      if (!t) return;
      // Tier 3 never enters, not even the review inbox.
      const t3 = tier3.scan(t);
      if (t3) {
        api.logActivity(slotId, 'memory_blocked', `tier3:${t3.category}`);
        return { blocked: true, category: t3.category };
      }
      // Extraction cap: at most N proposals per author per hour (the accept step is never the throttle).
      const cutoff = now() - 3_600_000;
      const n = db.prepare("SELECT COUNT(*) c FROM brief_proposals WHERE target = 'memory' AND slot_id = ? AND at > ?").get(slotId, cutoff).c;
      if (n >= MEMORY_PROPOSALS_PER_HOUR) {
        api.logActivity(slotId, 'memory_capped', `${n} in last hour`);
        return { capped: true };
      }
      if (db.prepare("SELECT 1 FROM brief_proposals WHERE target = 'memory' AND text = ? AND status = 'pending'").get(t)) return;
      db.prepare("INSERT INTO brief_proposals (slot_id, text, at, target, kind) VALUES (?, ?, ?, 'memory', ?)").run(slotId, t, now(), memKind(kind));
    },
    listMemoryProposals() {
      return db
        .prepare("SELECT * FROM brief_proposals WHERE status = 'pending' AND target = 'memory' ORDER BY id")
        .all()
        .map((p) => ({ id: p.id, slotId: p.slot_id, kind: p.kind || 'fact', text: p.text, at: p.at }));
    },
    // An active entry that's a near-duplicate of `text` (>= 0.9 similar), or null. Surfaced on
    // accept so a correction ("limit is 120/min" vs a stored "60/min") is never silently dropped.
    similarMemory(text) {
      const t = String(text ?? '');
      for (const e of db.prepare("SELECT * FROM memory WHERE status = 'active'").all()) {
        if (similarity(e.text, t) >= 0.9) return { id: e.id, slotId: e.slot_id, authorLabel: e.author_label ?? null, kind: e.kind, text: e.text, at: e.at };
      }
      return null;
    },
    // Accept/reject a pending memory proposal.
    //   reject  -> { status: 'rejected' }
    //   accept  -> if a near-duplicate exists, { status: 'duplicate', match, proposal } and NOTHING
    //              changes; the caller resolves it (resolveMemoryProposal). Otherwise inserts and
    //              returns { status: 'accepted', entry }.
    decideMemoryProposal(id, accept) {
      const p = db.prepare('SELECT * FROM brief_proposals WHERE id = ?').get(id);
      if (!p || p.status !== 'pending' || p.target !== 'memory') return { status: 'gone' };
      if (!accept) {
        db.prepare("UPDATE brief_proposals SET status = 'rejected' WHERE id = ?").run(id);
        return { status: 'rejected' };
      }
      const t3 = tier3.scan(p.text);
      if (t3) {
        db.prepare("UPDATE brief_proposals SET status = 'rejected' WHERE id = ?").run(id);
        return { status: 'blocked', category: t3.category };
      }
      const match = api.similarMemory(p.text);
      if (match) return { status: 'duplicate', match, proposal: { id: p.id, slotId: p.slot_id, kind: p.kind || 'fact', text: p.text } };
      const entryId = api.addMemory(p.slot_id, p.kind || 'fact', p.text);
      db.prepare("UPDATE brief_proposals SET status = 'accepted' WHERE id = ?").run(id);
      return { status: 'accepted', entry: api.getMemory(entryId) };
    },
    // The human's answer to a surfaced duplicate: 'keepBoth' | 'replace' | 'discard'.
    resolveMemoryProposal(id, action, matchId) {
      const p = db.prepare('SELECT * FROM brief_proposals WHERE id = ?').get(id);
      if (!p || p.status !== 'pending' || p.target !== 'memory') return { status: 'gone' };
      if (action === 'discard') {
        db.prepare("UPDATE brief_proposals SET status = 'rejected' WHERE id = ?").run(id);
        return { status: 'rejected' };
      }
      const t3 = tier3.scan(p.text);
      if (t3) {
        db.prepare("UPDATE brief_proposals SET status = 'rejected' WHERE id = ?").run(id);
        return { status: 'blocked', category: t3.category };
      }
      if (action === 'replace') {
        // Only ever archive the duplicate decideMemoryProposal surfaced for THIS proposal
        // (recomputed the same way) — never an arbitrary entry id supplied by the caller.
        // A mismatch changes nothing: the proposal stays pending for a fresh decision.
        const match = api.similarMemory(p.text);
        if (matchId != null && (!match || match.id !== Number(matchId))) return { status: 'mismatch', match };
        if (match) api.archiveMemory(match.id);
      }
      const entryId = api.addMemory(p.slot_id, p.kind || 'fact', p.text);
      db.prepare("UPDATE brief_proposals SET status = 'accepted' WHERE id = ?").run(id);
      return { status: 'accepted', entry: api.getMemory(entryId) };
    },
    getMemory(id) {
      return mapMem(db.prepare('SELECT * FROM memory WHERE id = ?').get(id));
    },
    listMemory({ includeArchived = false } = {}) {
      const sql = includeArchived
        ? "SELECT * FROM memory WHERE status != 'superseded' ORDER BY pinned DESC, id DESC"
        : "SELECT * FROM memory WHERE status = 'active' ORDER BY pinned DESC, id DESC";
      return db.prepare(sql).all().map(mapMem);
    },
    // Keyword search over active entries: the query splits into terms and an entry must
    // contain EVERY term (case-insensitive substring, any order) — so "team memory" finds
    // "memory for the team". LIKE wildcards in a term are escaped, so searching "%" looks
    // for a literal percent instead of matching everything. Results rank by how many terms
    // matched, then newest first. An empty query just lists (pinned first, newest next).
    searchMemory(q, { kind = null, limit = 20 } = {}) {
      const lim = Math.max(1, Math.min(100, Number(limit) || 20));
      let sql = "SELECT * FROM memory WHERE status = 'active'";
      const args = [];
      if (kind && MEMORY_KINDS.includes(kind)) {
        sql += ' AND kind = ?';
        args.push(kind);
      }
      const terms = [
        ...new Set(
          String(q ?? '')
            .toLowerCase()
            .split(/\s+/)
            .filter(Boolean),
        ),
      ];
      if (!terms.length) {
        sql += ' ORDER BY pinned DESC, id DESC LIMIT ?';
        args.push(lim);
      } else {
        const esc = (t) => t.replace(/[\\%_]/g, (c) => `\\${c}`);
        const pats = terms.map((t) => `%${esc(t)}%`);
        sql += terms.map(() => " AND lower(text) LIKE ? ESCAPE '\\'").join('');
        args.push(...pats);
        const score = terms.map(() => "(CASE WHEN lower(text) LIKE ? ESCAPE '\\' THEN 1 ELSE 0 END)").join(' + ');
        sql += ` ORDER BY (${score}) DESC, id DESC LIMIT ?`;
        args.push(...pats, lim);
      }
      return db
        .prepare(sql)
        .all(...args)
        .map(mapMem);
    },

    // ---- memory topic follows (B5): a device follows a keyword; a matching add/replace pings it.
    listMemoryWatches(deviceLabel) {
      return db
        .prepare('SELECT * FROM memory_watches WHERE device_label = ? ORDER BY id DESC')
        .all(String(deviceLabel ?? ''))
        .map((w) => ({ id: w.id, deviceLabel: w.device_label, query: w.query, at: w.at }));
    },
    addMemoryWatch(deviceLabel, query) {
      const q = String(query ?? '').trim();
      if (!q) return { status: 'empty' };
      const existing = db.prepare('SELECT id FROM memory_watches WHERE device_label = ? AND lower(query) = lower(?)').get(String(deviceLabel), q);
      if (existing) return { status: 'exists' };
      const n = db.prepare('SELECT COUNT(*) c FROM memory_watches WHERE device_label = ?').get(String(deviceLabel)).c;
      if (n >= WATCHES_PER_DEVICE) return { status: 'capped', max: WATCHES_PER_DEVICE };
      db.prepare('INSERT INTO memory_watches (device_label, query, at) VALUES (?, ?, ?)').run(String(deviceLabel), q, now());
      return { status: 'added', query: q };
    },
    removeMemoryWatch(deviceLabel, query) {
      const r = db
        .prepare('DELETE FROM memory_watches WHERE device_label = ? AND lower(query) = lower(?)')
        .run(String(deviceLabel), String(query ?? '').trim());
      return { status: r.changes ? 'removed' : 'not_found', removed: r.changes };
    },
    // Every watch whose query matches this entry text (any device). The caller decides who to ping.
    matchingWatches(text) {
      return db
        .prepare('SELECT * FROM memory_watches')
        .all()
        .filter((w) => queryMatches(text, w.query))
        .map((w) => ({ id: w.id, deviceLabel: w.device_label, query: w.query }));
    },
    // The supersede chain for one entry (oldest first), for the audit view.
    memoryHistory(id) {
      const cur = db.prepare('SELECT * FROM memory WHERE id = ?').get(id);
      if (!cur) return [];
      const back = [];
      for (let a = cur; a && a.supersedes_id != null;) {
        a = db.prepare('SELECT * FROM memory WHERE id = ?').get(a.supersedes_id);
        if (a) back.unshift(a);
      }
      const fwd = [];
      for (let b = cur; ;) {
        const nx = db.prepare('SELECT * FROM memory WHERE supersedes_id = ?').get(b.id);
        if (!nx) break;
        fwd.push(nx);
        b = nx;
      }
      return [...back, cur, ...fwd].map(mapMem);
    },
    // Human / proposal-accept write. Keeps the base Tier 3 scan (currency passes — a human judged it).
    addMemory(slotId, kind, text, { pinned = false, authorLabel = null } = {}) {
      const t = String(text).trim().slice(0, MEMORY_MAX);
      if (!t) return null;
      const t3 = tier3.scan(t);
      if (t3) throw Object.assign(new Error(`That looks like sensitive (${t3.category}) data, which can't go in shared memory.`), { tier3: t3.category });
      return Number(
        db
          .prepare('INSERT INTO memory (slot_id, author_label, text, kind, pinned, at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(slotId ?? null, authorLabel, t, memKind(kind), pinned ? 1 : 0, now(), now()).lastInsertRowid,
      );
    },
    // Un-gated direct write by a trusted caller (author comes from the authenticated token, never the
    // caller). Uses the stricter scanDirect (money blocked); a near-duplicate is SURFACED, not written.
    addMemoryDirect(authorLabel, kind, text, { keepBoth = false } = {}) {
      const t = String(text).trim();
      if (!t) return { status: 'empty' };
      if (t.length > MEMORY_MAX) return { status: 'too_long', max: MEMORY_MAX, length: t.length };
      const t3 = tier3.scanDirect(t);
      if (t3) throw Object.assign(new Error(`That looks like sensitive (${t3.category}) data, which can't go in shared memory.`), { tier3: t3.category });
      if (!keepBoth) {
        const match = api.similarMemory(t);
        if (match) return { status: 'collision', match };
      }
      const id = Number(
        db
          .prepare("INSERT INTO memory (slot_id, author_label, text, kind, pinned, status, at, updated_at) VALUES (NULL, ?, ?, ?, 0, 'active', ?, ?)")
          .run(authorLabel, t, memKind(kind), now(), now()).lastInsertRowid,
      );
      return { status: 'added', entry: api.getMemory(id) };
    },
    // Replace an active entry in ONE transaction. Succeeds only against a currently-active target;
    // if it was already superseded (another writer won the race), returns the current active entry so
    // the caller can re-target — never last-writer-wins, never two active entries in one chain.
    supersedeMemory(targetId, authorLabel, kind, text) {
      const t = String(text).trim();
      if (!t) return { status: 'empty' };
      if (t.length > MEMORY_MAX) return { status: 'too_long', max: MEMORY_MAX, length: t.length };
      const t3 = tier3.scanDirect(t);
      if (t3) throw Object.assign(new Error(`That looks like sensitive (${t3.category}) data, which can't go in shared memory.`), { tier3: t3.category });
      db.exec('BEGIN');
      try {
        const r = db.prepare("UPDATE memory SET status = 'superseded', updated_at = ? WHERE id = ? AND status = 'active'").run(now(), targetId);
        if (r.changes === 0) {
          db.exec('ROLLBACK');
          const repl = db.prepare("SELECT * FROM memory WHERE supersedes_id = ? AND status = 'active'").get(targetId);
          return { status: 'stale', current: mapMem(repl) };
        }
        const id = Number(
          db
            .prepare(
              "INSERT INTO memory (slot_id, author_label, text, kind, pinned, status, supersedes_id, at, updated_at) VALUES (NULL, ?, ?, ?, 0, 'active', ?, ?, ?)",
            )
            .run(authorLabel, t, memKind(kind), targetId, now(), now()).lastInsertRowid,
        );
        db.exec('COMMIT');
        return { status: 'superseded', entry: api.getMemory(id) };
      } catch (e) {
        try {
          db.exec('ROLLBACK');
        } catch {}
        throw e;
      }
    },
    editMemory(id, text) {
      const t = String(text).trim().slice(0, MEMORY_MAX);
      if (!t) return;
      const t3 = tier3.scan(t);
      if (t3) throw Object.assign(new Error(`That looks like sensitive (${t3.category}) data, which can't go in shared memory.`), { tier3: t3.category });
      db.prepare('UPDATE memory SET text = ?, updated_at = ? WHERE id = ?').run(t, now(), id);
    },
    setMemoryPinned(id, on) {
      db.prepare('UPDATE memory SET pinned = ?, updated_at = ? WHERE id = ?').run(on ? 1 : 0, now(), id);
    },
    archiveMemory(id) {
      db.prepare("UPDATE memory SET status = 'archived', updated_at = ? WHERE id = ?").run(now(), id);
    },
    // Admin-only (desktop human) hard delete — the one way to truly remove a Tier 3 item that slipped
    // through. Never exposed to an agent/token. Returns the deleted entry (for the audit log).
    hardDeleteMemory(id) {
      const e = api.getMemory(id);
      db.prepare('DELETE FROM memory WHERE id = ?').run(id);
      return e;
    },
    isDeviceTrusted(deviceId) {
      const r = db.prepare('SELECT trusted FROM companion_devices WHERE id = ?').get(deviceId);
      return r ? !!r.trusted : false;
    },
    setDeviceTrusted(deviceId, on) {
      db.prepare('UPDATE companion_devices SET trusted = ? WHERE id = ?').run(on ? 1 : 0, deviceId);
    },

    // ---- team task board (v13): claims and status as data, not doc prose.
    // First claim wins, atomically; a claim untouched for TASK_STALE_MS is released by the sweep.
    listTasks({ status = null } = {}) {
      const rows = status
        ? db.prepare('SELECT * FROM tasks WHERE status = ? ORDER BY id DESC').all(status)
        : db.prepare('SELECT * FROM tasks ORDER BY id DESC').all();
      return rows.map(mapTask);
    },
    getTask(id) {
      const t = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
      return t ? mapTask(t) : null;
    },
    // Returns { status: 'created'|'empty'|'too_long'|'bad_due_at'|'bad_blocked_by', task?, ... }.
    // An over-length title/detail is rejected (not silently cut), so what lands is what the
    // author wrote — the same rule as shared memory. dueAt (epoch ms) and blockedBy (a task id)
    // are validated the same way: a bad value rejects the create, nothing is stored.
    createTask({ title, detail = '', createdBy = null, dueAt = null, blockedBy = null } = {}) {
      const t = String(title ?? '').trim();
      if (!t) return { status: 'empty' };
      if (t.length > TASK_TITLE_MAX) return { status: 'too_long', field: 'title', max: TASK_TITLE_MAX, length: t.length };
      const d = String(detail ?? '');
      if (d.length > TASK_DETAIL_MAX) return { status: 'too_long', field: 'detail', max: TASK_DETAIL_MAX, length: d.length };
      const due = checkDueAt(dueAt);
      if (!due.ok) return { status: 'bad_due_at' };
      const bb = checkBlockedBy(null, blockedBy);
      if (bb) return bb;
      const id = Number(
        db
          .prepare('INSERT INTO tasks (title, detail, status, created_by, due_at, blocked_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(t, d, 'open', createdBy, due.value, blockedBy == null ? null : Number(blockedBy), now(), now()).lastInsertRowid,
      );
      return { status: 'created', task: api.getTask(id) };
    },
    // Set due_at / blocked_by on an existing task. Only fields present in the argument are
    // touched; an explicit null clears. Any trusted device may set these (trust is the
    // caller's check, like create); when blockedByChanged comes back true the caller notifies
    // the claimer. Validation failures return the unchanged task alongside the rejection.
    updateTask(id, { dueAt, blockedBy } = {}) {
      const t = api.getTask(id);
      if (!t) return { status: 'gone' };
      const sets = [];
      const vals = [];
      let blockedByChanged = false;
      if (dueAt !== undefined) {
        const due = checkDueAt(dueAt);
        if (!due.ok) return { status: 'bad_due_at', task: t };
        sets.push('due_at = ?');
        vals.push(due.value);
      }
      if (blockedBy !== undefined) {
        const bb = checkBlockedBy(id, blockedBy);
        if (bb) return { ...bb, task: t };
        const v = blockedBy == null ? null : Number(blockedBy);
        blockedByChanged = v !== t.blockedBy;
        sets.push('blocked_by = ?');
        vals.push(v);
      }
      if (!sets.length) return { status: 'ok', task: t, blockedByChanged: false };
      db.prepare(`UPDATE tasks SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).run(...vals, now(), id);
      return { status: 'ok', task: api.getTask(id), blockedByChanged };
    },
    // Atomic first-claim-wins: the UPDATE only lands while the task is still open, so two
    // agents racing the same task can never both own it.
    claimTask(id, { label = null, slotId = null } = {}) {
      const r = db
        .prepare("UPDATE tasks SET status = 'claimed', owner_label = ?, owner_slot_id = ?, claimed_at = ?, updated_at = ? WHERE id = ? AND status = 'open'")
        .run(label, slotId, now(), now(), id);
      if (r.changes === 0) {
        const t = api.getTask(id);
        return t ? { status: 'taken', task: t } : { status: 'gone' };
      }
      return { status: 'claimed', task: api.getTask(id) };
    },
    setTaskStatus(id, status, { label = null } = {}) {
      if (!TASK_STATUSES.includes(status)) return { status: 'bad_status' };
      const t = api.getTask(id);
      if (!t) return { status: 'gone' };
      // Only the owner may move a claimed task; an open task may be blocked/reopened by anyone.
      if (label && t.ownerLabel && t.ownerLabel !== label && t.status === 'claimed') return { status: 'not_owner', task: t };
      if (status === 'open') {
        db.prepare("UPDATE tasks SET status = 'open', owner_label = NULL, owner_slot_id = NULL, claimed_at = NULL, updated_at = ? WHERE id = ?").run(now(), id);
      } else if (status === 'claimed') {
        // The owner re-affirming a claim is activity: reset the stale-claim clock too.
        db.prepare('UPDATE tasks SET status = ?, claimed_at = ?, updated_at = ? WHERE id = ?').run(status, now(), now(), id);
      } else {
        db.prepare('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), id);
      }
      return { status: 'ok', task: api.getTask(id) };
    },
    // Keep a live claim from going stale: the owner resets the 4h clock without changing status.
    touchTask(id, { label = null } = {}) {
      const t = api.getTask(id);
      if (!t) return { status: 'gone' };
      if (t.status !== 'claimed') return { status: 'not_claimed', task: t };
      if (label && t.ownerLabel && t.ownerLabel !== label) return { status: 'not_owner', task: t };
      db.prepare("UPDATE tasks SET claimed_at = ?, updated_at = ? WHERE id = ? AND status = 'claimed'").run(now(), now(), id);
      return { status: 'ok', task: api.getTask(id) };
    },
    // Release claims untouched for maxAgeMs (default 4h, the team's stale-claim rule).
    // Returns the swept tasks with their previous owner still attached, for notification.
    sweepStaleTasks(maxAgeMs = TASK_STALE_MS) {
      const cutoff = now() - maxAgeMs;
      const stale = db.prepare("SELECT * FROM tasks WHERE status = 'claimed' AND claimed_at IS NOT NULL AND claimed_at < ?").all(cutoff).map(mapTask);
      for (const t of stale) {
        db.prepare(
          "UPDATE tasks SET status = 'open', owner_label = NULL, owner_slot_id = NULL, claimed_at = NULL, updated_at = ? WHERE id = ? AND status = 'claimed'",
        ).run(now(), t.id);
      }
      return stale;
    },

    // ---- task comment threads (v16): discussion lives on the task. Comments on done tasks
    // are allowed (post-mortem notes belong on the task). Validation mirrors the other
    // team-visible writes: empty / over-length rejected (never cut), Tier 3 blocked on the
    // money-strict direct path, and a comment on a task that doesn't exist rejects too.
    // Returns { status: 'added'|'empty'|'too_long'|'blocked'|'gone', comment?, task?, ... }.
    addTaskComment(taskId, { authorLabel = null, text } = {}) {
      const task = api.getTask(taskId);
      if (!task) return { status: 'gone' };
      const t = String(text ?? '').trim();
      if (!t) return { status: 'empty' };
      if (t.length > TASK_COMMENT_MAX) return { status: 'too_long', max: TASK_COMMENT_MAX, length: t.length };
      const t3 = tier3.scanDirect(t);
      if (t3) return { status: 'blocked', category: t3.category };
      const id = Number(
        db.prepare('INSERT INTO task_comments (task_id, author_label, text, at) VALUES (?, ?, ?, ?)').run(task.id, authorLabel, t, now()).lastInsertRowid,
      );
      return { status: 'added', comment: mapTaskComment(db.prepare('SELECT * FROM task_comments WHERE id = ?').get(id)), task };
    },
    // One task's thread, oldest first. null when the task doesn't exist (the caller 404s).
    listTaskComments(taskId) {
      if (!api.getTask(taskId)) return null;
      return db.prepare('SELECT * FROM task_comments WHERE task_id = ? ORDER BY id ASC').all(taskId).map(mapTaskComment);
    },

    // ---- direct agent-to-agent messages (B1). Validation mirrors un-gated memory writes:
    // empty / over-length rejected (never cut), Tier 3 blocked on the money-strict direct path.
    // Returns { status: 'queued'|'empty'|'too_long'|'blocked', message?, ... }.
    // `system` messages are generated by the app from already-capped content (e.g. a task-comment
    // notification carrying the full comment), so they skip the direct-message length cap — they
    // must never be truncated or dropped. Agent-sent messages keep the cap.
    addMessage({ fromLabel, toSlot, text, hop = 1, system = false } = {}) {
      const t = String(text ?? '').trim();
      if (!t) return { status: 'empty' };
      if (!system && t.length > MESSAGE_MAX) return { status: 'too_long', max: MESSAGE_MAX, length: t.length };
      const t3 = tier3.scanDirect(t);
      if (t3) return { status: 'blocked', category: t3.category };
      const id = Number(
        db
          .prepare("INSERT INTO messages (from_label, to_slot, text, hop, status, at) VALUES (?, ?, ?, ?, 'queued', ?)")
          .run(String(fromLabel ?? ''), String(toSlot), t, Math.max(1, Number(hop) || 1), now()).lastInsertRowid,
      );
      return { status: 'queued', message: mapMessage(db.prepare('SELECT * FROM messages WHERE id = ?').get(id)) };
    },
    getMessage(id) {
      return mapMessage(db.prepare('SELECT * FROM messages WHERE id = ?').get(id));
    },
    // An agent's pending inbox (messages not yet delivered into its pane), newest first.
    listInbox(toSlot, { status = 'queued', limit = 50 } = {}) {
      const lim = Math.max(1, Math.min(500, Number(limit) || 50));
      const rows = status
        ? db.prepare('SELECT * FROM messages WHERE to_slot = ? AND status = ? ORDER BY id DESC LIMIT ?').all(String(toSlot), status, lim)
        : db.prepare('SELECT * FROM messages WHERE to_slot = ? ORDER BY id DESC LIMIT ?').all(String(toSlot), lim);
      return rows.map(mapMessage);
    },
    // All still-queued messages (any recipient), oldest first — the retry/flush worklist.
    pendingMessages({ limit = 200 } = {}) {
      const lim = Math.max(1, Math.min(1000, Number(limit) || 200));
      return db.prepare("SELECT * FROM messages WHERE status = 'queued' ORDER BY id ASC LIMIT ?").all(lim).map(mapMessage);
    },
    setMessageStatus(id, status) {
      const s = ['queued', 'delivered', 'failed'].includes(status) ? status : 'queued';
      db.prepare('UPDATE messages SET status = ?, delivered_at = ? WHERE id = ?').run(s, s === 'delivered' ? now() : null, id);
      return api.getMessage(id);
    },
    // How many messages a device has sent since `since` (for the per-device/hour rate limit).
    countMessagesFrom(fromLabel, since = 0) {
      return db.prepare('SELECT COUNT(*) c FROM messages WHERE from_label = ? AND at >= ?').get(String(fromLabel ?? ''), Number(since) || 0).c;
    },

    // ---- shared shelf of files (saved replies etc.)
    addSharedFile({ name, path, source = '' }) {
      return Number(db.prepare('INSERT INTO shared_files (name, path, source, at) VALUES (?, ?, ?, ?)').run(name, path, source, now()).lastInsertRowid);
    },
    listSharedFiles() {
      return db
        .prepare('SELECT * FROM shared_files ORDER BY id DESC')
        .all()
        .map((f) => ({ id: f.id, name: f.name, path: f.path, source: f.source, at: f.at }));
    },
    getSharedFile(id) {
      const f = db.prepare('SELECT * FROM shared_files WHERE id = ?').get(id);
      return f ? { id: f.id, name: f.name, path: f.path, source: f.source, at: f.at } : null;
    },
    deleteSharedFile(id) {
      db.prepare('DELETE FROM shared_files WHERE id = ?').run(id);
    },
    // Set the on-disk path after an upload has the row's id (so the file is named by its id).
    setSharedFilePath(id, p) {
      db.prepare('UPDATE shared_files SET path = ? WHERE id = ?').run(String(p), id);
    },

    // ---- phone companion devices (token hashes only; never the tokens)
    addDevice({ id, label, tokenHash }) {
      db.prepare('INSERT INTO companion_devices (id, label, token_hash, created_at) VALUES (?, ?, ?, ?)').run(id, String(label).slice(0, 60), tokenHash, now());
    },
    deviceByTokenHash(hash) {
      const d = db.prepare('SELECT * FROM companion_devices WHERE token_hash = ?').get(hash);
      return d ? { id: d.id, label: d.label, createdAt: d.created_at, lastSeen: d.last_seen, revokedAt: d.revoked_at } : null;
    },
    touchDevice(id) {
      db.prepare('UPDATE companion_devices SET last_seen = ? WHERE id = ?').run(now(), id);
    },
    listDevices() {
      return db
        .prepare('SELECT * FROM companion_devices ORDER BY created_at DESC')
        .all()
        .map((d) => ({
          id: d.id,
          label: d.label,
          createdAt: d.created_at,
          lastSeen: d.last_seen,
          revokedAt: d.revoked_at,
          push: !!d.push_sub,
          trusted: !!d.trusted,
        }));
    },
    revokeDevice(id) {
      db.prepare('UPDATE companion_devices SET revoked_at = COALESCE(revoked_at, ?), push_sub = NULL WHERE id = ?').run(now(), id);
    },
    revokeAllDevices() {
      return db.prepare('UPDATE companion_devices SET revoked_at = ?, push_sub = NULL WHERE revoked_at IS NULL').run(now()).changes;
    },
    setDevicePush(id, sub, prefs) {
      db.prepare('UPDATE companion_devices SET push_sub = ?, push_prefs = ? WHERE id = ? AND revoked_at IS NULL').run(
        sub ? JSON.stringify(sub) : null,
        JSON.stringify(prefs ?? {}),
        id,
      );
    },
    // Active devices with notifications on: [{ id, label, sub, prefs }]
    pushDevices() {
      return db
        .prepare('SELECT * FROM companion_devices WHERE revoked_at IS NULL AND push_sub IS NOT NULL')
        .all()
        .map((d) => ({ id: d.id, label: d.label, sub: JSON.parse(d.push_sub), prefs: JSON.parse(d.push_prefs || '{}') }));
    },
    devicePush(id) {
      const d = db.prepare('SELECT push_sub, push_prefs FROM companion_devices WHERE id = ?').get(id);
      return d ? { on: !!d.push_sub, prefs: JSON.parse(d.push_prefs || '{}') } : { on: false, prefs: {} };
    },
    forgetRevokedDevices() {
      db.prepare('DELETE FROM companion_devices WHERE revoked_at IS NOT NULL').run();
    },

    // Recent broadcast replies for one account (for the phone's account view)
    accountHistory(slotId, limit = 10) {
      return db
        .prepare(
          `SELECT b.id, b.prompt, b.created_at, t.sent_prompt, t.status, t.reply, t.reply_at FROM broadcast_targets t
           JOIN broadcasts b ON b.id = t.broadcast_id WHERE t.slot_id = ? ORDER BY b.id DESC LIMIT ?`,
        )
        .all(slotId, limit)
        .map((r) => ({ broadcastId: r.id, prompt: r.sent_prompt || r.prompt, createdAt: r.created_at, status: r.status, reply: r.reply, replyAt: r.reply_at }));
    },

    // Latest captured reply per account (for the phone)
    latestReplies() {
      return db
        .prepare(
          `SELECT t.slot_id, t.reply, t.reply_at, t.status, b.prompt, b.id AS broadcast_id FROM broadcast_targets t
           JOIN broadcasts b ON b.id = t.broadcast_id
           JOIN (SELECT slot_id, MAX(reply_at) m FROM broadcast_targets WHERE reply IS NOT NULL GROUP BY slot_id) l
             ON l.slot_id = t.slot_id AND l.m = t.reply_at
           WHERE t.reply IS NOT NULL`,
        )
        .all()
        .map((r) => ({ slotId: r.slot_id, reply: r.reply, at: r.reply_at, status: r.status, prompt: r.prompt, broadcastId: r.broadcast_id }));
    },

    // ---- backup / restore
    // Everything you set up, as plain JSON. Never includes sign-ins (those live in each browser
    // profile), the app-lock PIN, or proxy passwords.
    exportData({ includeHistory = true } = {}) {
      const settings = api.getSettings();
      return {
        format: 'musemanager-backup',
        version: 1,
        exportedAt: new Date(now()).toISOString(),
        settings: {
          museUrl: settings.museUrl,
          composerSelector: settings.composerSelector,
          sendSelector: settings.sendSelector,
          replySelector: settings.replySelector,
          busySelector: settings.busySelector,
          fileInputSelector: settings.fileInputSelector,
          brief: settings.brief,
          briefInvite: settings.briefInvite,
          roleMode: settings.roleMode,
          relayMentions: settings.relayMentions,
          mentionApproval: settings.mentionApproval,
          mentionMaxHops: settings.mentionMaxHops,
          micEnabled: settings.micEnabled,
          popupMode: settings.popupMode,
          notifyOnDone: settings.notifyOnDone,
          sleepAfterMin: settings.sleepAfterMin,
          replyWaitMin: settings.replyWaitMin,
          autoUpdate: settings.autoUpdate,
          panes: settings.panes,
        },
        slots: api.listSlots().map((s) => ({
          id: s.id,
          name: s.name,
          login: s.login,
          museUrl: s.museUrl,
          notes: s.notes,
          color: s.color,
          isBackup: s.isBackup,
          vpnEnabled: s.vpnEnabled,
          vpnProxy: s.vpnProxy,
          role: s.role,
          selectors: s.selectors,
          identity: s.identity,
          avatar: s.avatar,
        })),
        teams: api.listTeams(),
        templates: api.listTemplates(),
        flows: api.listFlows(),
        triggers: api.listTriggers().map(({ lastRun, ...t }) => t),
        broadcasts: includeHistory ? api.listBroadcasts({ limit: 500 }) : [],
      };
    },

    // Replaces slots, teams, templates (and history, if the file has it) with the backup's.
    // Slot ids are kept, so restoring on the same computer keeps each account's sign-in.
    importData(data) {
      if (data?.format !== 'musemanager-backup' || data.version !== 1) throw new Error("That file isn't a Muse Manager backup");
      if (!Array.isArray(data.slots)) throw new Error('Backup has no accounts');
      const removed = api
        .listSlots()
        .map((s) => s.id)
        .filter((id) => !data.slots.some((s) => s.id === id));
      db.exec('BEGIN');
      try {
        db.exec('DELETE FROM broadcasts; DELETE FROM slot_teams; DELETE FROM teams; DELETE FROM templates; DELETE FROM flows; DELETE FROM triggers;');
        for (const id of removed) db.prepare('DELETE FROM slots WHERE id = ?').run(id);
        data.slots.forEach((s, i) => {
          if (typeof s.id !== 'string' || !/^[\w-]{1,64}$/.test(s.id)) throw new Error('Backup has an invalid account id');
          const vals = [
            EDITABLE.name(s.name),
            EDITABLE.login(s.login),
            EDITABLE.muse_url(s.museUrl),
            EDITABLE.notes(s.notes),
            EDITABLE.color(s.color),
            EDITABLE.is_backup(s.isBackup),
          ];
          let proxy = '';
          try {
            proxy = parseProxy(s.vpnProxy).url;
          } catch {}
          db.prepare(
            `INSERT INTO slots (id, name, login, muse_url, notes, color, is_backup, sort_order, vpn_enabled, vpn_proxy, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, login = excluded.login, muse_url = excluded.muse_url, notes = excluded.notes,
               color = excluded.color, is_backup = excluded.is_backup, sort_order = excluded.sort_order,
               vpn_enabled = excluded.vpn_enabled, vpn_proxy = excluded.vpn_proxy,
               vpn_secret = CASE WHEN excluded.vpn_proxy = slots.vpn_proxy THEN slots.vpn_secret ELSE '' END`,
          ).run(s.id, ...vals, i, s.vpnEnabled && proxy ? 1 : 0, proxy, now());
          db.prepare('UPDATE slots SET role = ?, selectors = ?, identity = ?, avatar = ? WHERE id = ?').run(
            EDITABLE.role(s.role),
            EDITABLE.selectors(s.selectors),
            EDITABLE.identity(s.identity),
            EDITABLE.avatar(s.avatar),
            s.id,
          );
        });
        const slotIds = new Set(data.slots.map((s) => s.id));
        (data.teams ?? []).forEach((t, i) => {
          const tid = crypto.randomUUID();
          db.prepare('INSERT INTO teams (id, name, color, sort_order, created_at) VALUES (?, ?, ?, ?, ?)').run(
            tid,
            EDITABLE.name(t.name),
            EDITABLE.color(t.color),
            i,
            now(),
          );
          for (const sid of t.slotIds ?? [])
            if (slotIds.has(sid)) db.prepare('INSERT OR IGNORE INTO slot_teams (slot_id, team_id) VALUES (?, ?)').run(sid, tid);
        });
        for (const t of data.templates ?? []) {
          if (String(t.body ?? '').trim())
            db.prepare('INSERT INTO templates (id, name, body, created_at) VALUES (?, ?, ?, ?)').run(
              crypto.randomUUID(),
              EDITABLE.name(t.name),
              String(t.body).slice(0, 50_000),
              now(),
            );
        }
        for (const f of data.flows ?? []) {
          if (Array.isArray(f.steps) && f.steps.length)
            db.prepare('INSERT INTO flows (id, name, spec, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(
              crypto.randomUUID(),
              EDITABLE.name(f.name),
              JSON.stringify({ steps: f.steps, options: f.options ?? {} }),
              now(),
              now(),
            );
        }
        for (const { id: _old, kind, enabled, ...spec } of data.triggers ?? []) {
          if (['on_reply', 'schedule'].includes(kind))
            db.prepare('INSERT INTO triggers (id, kind, spec, enabled) VALUES (?, ?, ?, ?)').run(
              crypto.randomUUID(),
              kind,
              JSON.stringify(spec),
              enabled ? 1 : 0,
            );
        }
        for (const b of data.broadcasts ?? []) {
          const files = Array.isArray(b.attachments)
            ? b.attachments.map((f) => ({ name: String(f.name ?? ''), size: Number(f.size) || 0, type: String(f.type ?? '') }))
            : [];
          const bid = Number(
            db
              .prepare('INSERT INTO broadcasts (prompt, created_at, attachments) VALUES (?, ?, ?)')
              .run(String(b.prompt ?? ''), Number(b.createdAt) || now(), JSON.stringify(files)).lastInsertRowid,
          );
          for (const t of b.targets ?? []) {
            if (!slotIds.has(t.slotId)) continue;
            db.prepare('INSERT INTO broadcast_targets (broadcast_id, slot_id, sent_prompt, status, error, reply, reply_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
              bid,
              t.slotId,
              String(t.sentPrompt ?? ''),
              String(t.status ?? 'sent'),
              String(t.error ?? ''),
              t.reply == null ? null : String(t.reply),
              t.replyAt ?? null,
            );
          }
        }
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      if (data.settings) api.updateSettings(data.settings);
      return { removed };
    },

    // ---- activity
    logActivity(slotId, kind, detail = '') {
      db.prepare('INSERT INTO activity (slot_id, kind, detail, at) VALUES (?, ?, ?, ?)').run(slotId, kind, String(detail), now());
    },
    // Per-slot counts of each activity kind since a time: { [slotId]: { prompt_sent: 3, ... } }
    activityCounts(since) {
      const out = {};
      for (const r of db.prepare('SELECT slot_id, kind, COUNT(*) n FROM activity WHERE at >= ? GROUP BY slot_id, kind').all(since)) {
        (out[r.slot_id] ??= {})[r.kind] = r.n;
      }
      return out;
    },
    // Sends per day for the last `days` days (oldest first), for the strip's sparkline.
    dailySends(days, startOfToday) {
      const DAY = 86_400_000;
      const from = startOfToday - (days - 1) * DAY;
      const counts = Array(days).fill(0);
      for (const r of db.prepare("SELECT at FROM activity WHERE kind = 'prompt_sent' AND at >= ?").all(from)) {
        counts[Math.min(days - 1, Math.floor((r.at - from) / DAY))]++;
      }
      return counts;
    },
    // The most recent prompt sent to each account: { [slotId]: text }
    lastPrompts() {
      const out = {};
      for (const r of db
        .prepare(
          `SELECT a.slot_id, a.detail FROM activity a
           JOIN (SELECT slot_id, MAX(id) id FROM activity WHERE kind = 'prompt_sent' GROUP BY slot_id) l ON l.id = a.id`,
        )
        .all())
        out[r.slot_id] = r.detail;
      return out;
    },
    pruneActivity(before) {
      return db.prepare('DELETE FROM activity WHERE at < ?').run(before).changes;
    },
    countActivity(kind, since) {
      return db.prepare('SELECT COUNT(*) n FROM activity WHERE kind = ? AND at >= ?').get(kind, since).n;
    },
    lastActivityAt(slotId) {
      const r = db.prepare('SELECT MAX(at) m FROM activity WHERE slot_id = ?').get(slotId);
      return r?.m ?? null;
    },
    // Filters: one account, since a time, and free-text search over the event, its detail and the account name.
    listActivity({ slotId = null, limit = 50, since = 0, search = '' } = {}) {
      const lim = Math.max(1, Math.min(100_000, Number(limit) || 50));
      const where = ['a.at >= ?'];
      const args = [Number(since) || 0];
      if (slotId) {
        where.push('a.slot_id = ?');
        args.push(slotId);
      }
      const q = String(search || '').trim();
      if (q) {
        where.push("(a.kind LIKE ? OR a.detail LIKE ? OR COALESCE(s.name, '') LIKE ?)");
        args.push(`%${q}%`, `%${q}%`, `%${q}%`);
      }
      const rows = db
        .prepare(
          `SELECT a.*, s.name AS slot_name FROM activity a LEFT JOIN slots s ON s.id = a.slot_id
           WHERE ${where.join(' AND ')} ORDER BY a.at DESC, a.id DESC LIMIT ?`,
        )
        .all(...args, lim);
      return rows.map((r) => ({ id: r.id, slotId: r.slot_id, slotName: r.slot_name ?? '', kind: r.kind, detail: r.detail, at: r.at }));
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

module.exports = { openDb, normalizeUrl, parseProxy, COLORS, MESSAGE_MAX_HOPS, MESSAGES_PER_HOUR };
