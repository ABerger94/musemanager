const { app, BrowserWindow, ipcMain, session, shell, screen, Notification, dialog, powerMonitor, systemPreferences } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { openDb, MESSAGE_MAX_HOPS, MESSAGES_PER_HOUR } = require('./db.cjs');
const { createProfiles } = require('./profiles.cjs');
const { createPanes } = require('./panes.cjs');
const { createNetwork } = require('./network.cjs');
const { buildMenu } = require('./menu.cjs');
const { createMonitor } = require('./monitor.cjs');
const { renderPrompt } = require('./template.cjs');
const { toCsv } = require('./csv.cjs');
const { createLock } = require('./lock.cjs');
const { createUpdater } = require('./updater.cjs');
const { createGitUpdate } = require('./git-update.cjs');
const { describe: describeFile } = require('./attach.cjs');
const tier3 = require('./tier3.cjs');
const { sanitizeFilename, diskName, looksTextual } = require('./files.cjs');
const { createDelivery } = require('./delivery.cjs');
const { messageBody, flushQueued, taskNotifications } = require('./messaging.cjs');
const { fillFlowVars, findMentions, findProposals, findMemoryProposals, memoryDigest } = require('./text.cjs');
const { createRunner } = require('./runner.cjs');
const { replyMatches, lastScheduledOccurrence } = require('./trigger-match.cjs');
const { createCompanionAuth } = require('./companion-auth.cjs');
const { createCompanionServer, resolveTailscaleIPv4, PORT: COMPANION_PORT } = require('./companion-server.cjs');
const webpush = require('./webpush.cjs');
const { ensureCertificate } = require('./tailscale-tls.cjs');
const { createFileWatcher, buildFileMessage, buildCatchupMessage, parsePickup } = require('./watcher.cjs');

const DEV_URL = process.env.VITE_DEV_SERVER_URL;
app.setName('Muse Manager');
if (process.platform === 'win32') app.setAppUserModelId('app.musemanager.desktop'); // needed for Windows notifications
// Turn off Chromium's "client hints" (the Sec-CH-UA request headers and navigator.userAgentData).
// They announce Chromium even when a profile presents itself as Firefox for Google sign-in; with
// them off there's nothing to contradict the Firefox identity. Sites fall back to the user agent.
app.commandLine.appendSwitch('disable-features', 'UserAgentClientHint,UserAgentClientHintFullVersionList,UserAgentClientHintsGREASEUpdate');
// Tests only: point real-looking hostnames at a local stand-in server, and accept its self-signed cert.
if (process.env.MUSEMANAGER_TEST_HOST_RULES) {
  app.commandLine.appendSwitch('host-resolver-rules', process.env.MUSEMANAGER_TEST_HOST_RULES);
  app.commandLine.appendSwitch('no-proxy-server');
  app.commandLine.appendSwitch('ignore-certificate-errors');
}
// Lets tests (or a second install) use a throwaway data folder.
if (process.env.MUSEMANAGER_USER_DATA) app.setPath('userData', process.env.MUSEMANAGER_USER_DATA);

let db;
let profiles;
let panes;
let network;
let monitor;
let lock;
let updater;
let gitUpdate;
let delivery;
let runner;
let companion;
let companionAuth;
let folderWatcher;

// Files you've added to the broadcast box. Only these can be attached to a Muse page:
// ones you picked, dropped or pasted (pasted ones are saved to a temporary outbox first).
const MAX_FILES = 20;
const MAX_TOTAL_BYTES = 500 * 1024 * 1024;
const MAX_PASTE_BYTES = 50 * 1024 * 1024;
const granted = new Map(); // path -> { path, name, size, type }
const outboxDir = () => path.join(app.getPath('userData'), 'outbox');
const sharedDir = () => path.join(app.getPath('userData'), 'shared');
function grant(p) {
  const info = describeFile(p);
  granted.set(info.path, info);
  return info;
}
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
  phonePush('signouts', { title: `${slot?.name ?? 'An account'} was signed out`, body: 'Sign in again on the laptop.', tag: `signout-${slotId}`, url: '/' });
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: `${slot?.name ?? 'An account'} was signed out`, body: 'Open it in Muse Manager to sign in again.' });
  n.on('click', () => {
    mainWindow?.show();
    mainWindow?.focus();
    mainWindow?.webContents.send('menu', 'tab:dashboard');
  });
  n.show();
}

// One broadcast: validated, recorded, then delivered to each account in turn through the shared
// delivery queue. Returns its id at once; `done` resolves with per-account results.
// Used by the desktop broadcast box and the phone companion alike.
function startBroadcast({ text: rawText, slotIds, filePaths = [] }) {
  const text = String(rawText ?? '');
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
  const teams = db.listTeams();
  const broadcastId = db.createBroadcast(text, files);
  for (const id of ids) db.setTarget(broadcastId, id, { sentPrompt: '', status: 'pending' });
  emitChanged();
  const done = (async () => {
    const results = [];
    for (const id of ids) {
      const slot = db.getSlot(id);
      const withBrief = fillFlowVars(text, { brief: briefText(), memory: memoryText() });
      const sentPrompt = renderPrompt(
        withBrief,
        slot,
        teams.filter((t) => t.slotIds.includes(id)).map((t) => t.name),
      );
      const r = await delivery.deliver(id, sentPrompt, { files, broadcastId });
      results.push({ slotId: id, ...r });
      emitChanged();
    }
    return results;
  })();
  return { broadcastId, ids, done };
}

// ---- team interconnection helpers (wake-ups, memory pings, presence) ----
// Resolve who authored something to the slot that should hear about it. Memory entries carry
// either a slot id (pane-era writes) or a device author label ("Milk VM"); the label's first
// word is the agent's name.
function slotForAuthor({ label = null, slotId = null } = {}) {
  if (slotId && db.getSlot(slotId)) return db.getSlot(slotId);
  if (!label) return null;
  const first = String(label).trim().split(/\s+/)[0].toLowerCase();
  return db.listSlots().find((s) => s.name.toLowerCase() === first) ?? null;
}

// One-off messages into agents' panes, outside any user-composed broadcast. Fire-and-forget:
// a failed ping is logged, never thrown into the caller's request.
function pingBroadcast(slotIds, text) {
  const ids = (slotIds ?? []).filter(Boolean);
  if (!ids.length) return;
  try {
    const { done } = startBroadcast({ text, slotIds: ids });
    done.catch(() => {});
  } catch (e) {
    db.logActivity(null, 'ping_failed', e.message);
  }
}
function pingAgent(slotId, text) {
  if (slotId) pingBroadcast([slotId], text);
}

// Memory topic follows (B5): when an entry is added or replaced, ping each follower whose watch
// matches — never the author of the change, and at most once per follower per entry.
function notifyWatchers(entry, authorLabel) {
  if (!entry) return;
  const authorSlot = slotForAuthor({ label: authorLabel });
  const seen = new Set();
  for (const w of db.matchingWatches(entry.text)) {
    const slot = slotForAuthor({ label: w.deviceLabel });
    if (!slot || seen.has(slot.id)) continue;
    if (authorSlot && slot.id === authorSlot.id) continue; // never ping the author of the change
    seen.add(slot.id);
    pingAgent(
      slot.id,
      `Team memory: a new entry matches your watch "${w.query}" — #${entry.id}: "${String(entry.text).slice(0, 100)}". Get the current wording with: muse-memory get ${entry.id}`,
    );
    db.logActivity(slot.id, 'memory_watch_ping', `#${entry.id} ~ "${w.query}"`);
  }
}

// Type one direct message into a recipient's pane. Returns true when it reached the pane (sent or
// unconfirmed), false when delivery failed (signed out, pane down) so the caller keeps it queued.
async function deliverMessage(slotId, fromLabel, text) {
  try {
    const r = await delivery.deliver(slotId, messageBody(fromLabel, text));
    return r.status !== 'failed';
  } catch {
    return false;
  }
}

// Task board notifications (B4): create/done/blocked turn into durable messages (B1), so a ping
// reaches a teammate even if their pane is closed and shows up in their inbox.
function notifyTask(event) {
  try {
    for (const n of taskNotifications(db, event)) {
      // system: board notifications carry already-capped content (e.g. the full task comment), so
      // they bypass the direct-message length cap and are never truncated or dropped for length.
      const r = db.addMessage({ fromLabel: event.byLabel, toSlot: n.toSlot, text: n.text, system: true });
      if (r.status !== 'queued') continue; // e.g. a Tier 3 reason is dropped, not sent
      db.logActivity(n.toSlot, 'task_notified', n.text.slice(0, 120));
      deliverMessage(n.toSlot, event.byLabel, r.message.text)
        .then((ok) => ok && db.setMessageStatus(r.message.id, 'delivered'))
        .catch(() => {});
    }
  } catch (e) {
    db.logActivity(null, 'task_notify_failed', e.message);
  }
}

// Presence is derived, not reported: pane state + last activity + the task the agent
// currently owns on the board. Nothing for an agent to remember to update.
function buildPresence() {
  const claimed = db.listTasks({ status: 'claimed' });
  const nowMs = Date.now();
  return db.listSlots().map((s) => {
    const mine = claimed.filter((t) => t.ownerSlotId === s.id || (t.ownerLabel && slotForAuthor({ label: t.ownerLabel })?.id === s.id));
    const task = mine[0];
    // Deadlines surface here: the nearest due date across the agent's claimed tasks, and
    // how many of them are already overdue. Tasks without a due date don't count.
    const dues = mine.map((t) => t.dueAt).filter((d) => d != null);
    return {
      slotId: s.id,
      name: s.name,
      color: s.color,
      signedIn: !!s.signedIn,
      state: monitor.statusOf(s.id).state,
      lastActivityAt: db.lastActivityAt(s.id),
      currentTask: task ? { id: task.id, title: task.title } : null,
      nearestDue: dues.length ? Math.min(...dues) : null,
      overdueCount: dues.filter((d) => d < nowMs).length,
    };
  });
}

async function rereadReply(broadcastId, slotId) {
  const b = db.getBroadcast(broadcastId);
  const t = b?.targets.find((x) => x.slotId === slotId);
  if (!t) throw new Error('That reply no longer exists');
  if (!panes.contents(slotId)) panes.ensure(slotId);
  const r = await monitor.reread(slotId, t.sentPrompt || b.prompt);
  if (!r.ok) throw new Error(r.error);
  db.setTargetReply(broadcastId, slotId, r.reply, 'replied');
  emitChanged();
  return r;
}

// ---- Phone companion: a second front-end on the same engine (see companion-server.cjs)
function companionHandlers() {
  const names = () => Object.fromEntries(db.listSlots().map((s) => [s.id, s.name]));
  const startOfDay = () => new Date().setHours(0, 0, 0, 0);
  return {
    touchDevice: (id) => db.touchDevice(id),
    deviceActive: (id) => db.listDevices().some((d) => d.id === id && !d.revokedAt),
    state: () => ({
      slots: db.listSlots().map((s) => ({
        id: s.id,
        name: s.name,
        color: s.color,
        avatar: s.avatar,
        isBackup: s.isBackup,
        signedIn: s.signedIn,
        status: monitor.statusOf(s.id).state,
      })),
      teams: db.listTeams().map((t) => ({ id: t.id, name: t.name, color: t.color, slotIds: t.slotIds })),
      sentToday: db.countActivity('prompt_sent', startOfDay()),
      desktopLocked: lock.isLocked(),
      templates: db.listTemplates(),
      proposals: db.listProposals().length,
      memoryProposals: db.listMemoryProposals().length,
      activeRuns: runner.active().length,
      pendingApprovals: runner.active().filter((r) => r.pending).length,
    }),
    replies: () => {
      const n = names();
      return db.latestReplies().map((r) => ({ ...r, name: n[r.slotId] ?? 'Deleted account' }));
    },
    stageAttachment: (name, bytes) => {
      const dir = path.join(outboxDir(), `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
      fs.mkdirSync(dir, { recursive: true });
      const p = path.join(dir, name);
      fs.writeFileSync(p, bytes);
      return grant(p);
    },
    broadcast: ({ targets, text, files }) => {
      let started;
      try {
        started = startBroadcast({ text, slotIds: targets, filePaths: files });
      } catch (e) {
        throw Object.assign(e, { status: 400 }); // a message for the phone, e.g. "Pick at least one account"
      }
      const { broadcastId, ids, done } = started;
      done.catch(() => {});
      const n = names();
      return { broadcastId, targets: ids.map((id) => ({ slotId: id, name: n[id], status: 'queued' })), targetNames: ids.map((id) => n[id]) };
    },
    getBroadcast: (id) => {
      const b = db.getBroadcast(id);
      if (!b) return null;
      const n = names();
      // 'pending' = still queued behind other accounts
      return { ...b, targets: b.targets.map((t) => ({ ...t, name: n[t.slotId], status: t.status === 'pending' ? 'queued' : t.status })) };
    },
    flows: () => {
      const active = runner.active();
      return {
        flows: db.listFlows().map((f) => ({ id: f.id, name: f.name, steps: f.steps, options: f.options ?? {}, approval: f.options?.approval === 'each' })),
        activeRuns: active.map((a) => {
          const r = db.getRun(a.runId);
          return { ...a, name: r?.name, flowId: r?.flowId, status: r?.status, pendingName: a.pending ? names()[a.pending.slotId] : null };
        }),
        recentRuns: db.listRuns({ limit: 25 }),
        triggers: db.listTriggers(),
      };
    },
    runFlow: (flowId, input) => {
      const flow = db.getFlow(flowId);
      if (!flow) throw Object.assign(new Error('That flow no longer exists'), { status: 404 });
      return { runId: runner.start(flow, { input, origin: 'phone' }), name: flow.name };
    },
    // Idempotent: stopping a flow with nothing running is a successful no-op
    stopFlow: (flowId) => {
      const runs = runner.active().filter((a) => db.getRun(a.runId)?.flowId === flowId);
      runs.forEach((a) => runner.stop(a.runId));
      return { ok: true, stopped: runs.length };
    },
    stopRun: (runId) => {
      const isActive = runner.active().some((a) => a.runId === runId);
      if (isActive) runner.stop(runId);
      return { ok: true, alreadyFinished: !isActive };
    },
    getRun: (id) => {
      const r = db.getRun(id);
      if (!r) return null;
      const n = names();
      const a = runner.active().find((x) => x.runId === id);
      return {
        ...r,
        events: r.events.map((e) => ({ ...e, name: n[e.slotId] ?? null })),
        pending: a?.pending ? { ...a.pending, name: n[a.pending.slotId] } : null,
        maxMessages: a?.maxMessages,
      };
    },
    decide: (runId, decision) => {
      try {
        runner.decide(runId, decision);
        return { ok: true };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    },
    listBroadcasts: (limit) => {
      const n = names();
      return db.listBroadcasts({ limit }).map((b) => ({
        id: b.id,
        prompt: b.prompt,
        createdAt: b.createdAt,
        runId: b.runId,
        attachments: b.attachments.map((f) => f.name),
        targets: b.targets.map((t) => ({
          slotId: t.slotId,
          name: n[t.slotId],
          status: t.status === 'pending' ? 'queued' : t.status,
          reply: t.reply ? t.reply.slice(0, 20000) : null,
          replyAt: t.replyAt,
        })),
      }));
    },
    reread: async (broadcastId, slotId) => {
      try {
        return { ok: true, ...(await rereadReply(broadcastId, slotId)) };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    },
    account: (id) => {
      const s = db.getSlot(id);
      if (!s) return null;
      return {
        id: s.id,
        name: s.name,
        color: s.color,
        avatar: s.avatar,
        role: s.role,
        notes: s.notes,
        signedIn: s.signedIn,
        status: monitor.statusOf(id).state,
        lastActiveAt: s.lastActiveAt,
        lastPrompt: db.lastPrompts()[id] ?? '',
        history: db.accountHistory(id, 10),
      };
    },
    brief: () => {
      const n = names();
      return {
        brief: db.getSettings().brief,
        invite: db.getSettings().briefInvite,
        proposals: db.listProposals().map((p) => ({ ...p, name: n[p.slotId] ?? 'an agent' })),
        history: db.listProposalHistory(20).map((p) => ({ ...p, name: n[p.slotId] ?? 'an agent' })),
      };
    },
    decideProposal: (id, accept) => {
      db.decideProposal(id, accept);
      emitChanged();
    },
    // Shared memory for the phone: active entries (read), and the pending proposals to approve.
    memory: () => {
      const n = names();
      return {
        entries: db.listMemory().map((e) => ({ ...e, name: e.slotId ? (n[e.slotId] ?? 'an agent') : 'you' })),
        proposals: db.listMemoryProposals().map((p) => ({ ...p, name: n[p.slotId] ?? 'an agent' })),
        invite: db.getSettings().memoryInvite,
      };
    },
    // Deciding a proposal IS the human gate, so over the API only a trusted device may do it
    // (mirrors memorySupersede). The desktop UI never passes through here — it calls
    // db.decideMemoryProposal / db.resolveMemoryProposal directly over IPC, where the human
    // at the keyboard is the gate and no device exists.
    decideMemory: (device, id, accept) => {
      if (!device || !db.isDeviceTrusted(device.id)) return { status: 'forbidden' };
      const r = db.decideMemoryProposal(id, !!accept);
      emitChanged();
      return r;
    },
    resolveMemory: (device, id, action, matchId) => {
      if (!device || !db.isDeviceTrusted(device.id)) return { status: 'forbidden' };
      const r = db.resolveMemoryProposal(id, action, matchId);
      emitChanged();
      return r;
    },
    // ---- pull-model memory API (agents query/write over SSH; author = the authenticated device) ----
    memorySearch: (q, kind, limit) => db.searchMemory(q, { kind, limit }),
    memoryEntries: (kind, limit) => db.searchMemory('', { kind, limit }),
    memoryGet: (id) => ({ entry: db.getMemory(id), history: db.memoryHistory(id) }),
    // add: a trusted device writes active memory directly; anything else files a proposal. The author
    // label is the device's own label — never taken from the request body.
    memoryWrite: (device, { kind, text, keepBoth } = {}) => {
      try {
        if (db.isDeviceTrusted(device.id)) {
          const r = db.addMemoryDirect(device.label, kind, text, { keepBoth: !!keepBoth });
          emitChanged();
          if (r.status === 'added') notifyWatchers(r.entry, device.label);
          // Collision routing: the author of the near-duplicate hears about it too, so the
          // two versions get reconciled by the people who wrote them, not silently by one.
          if (r.status === 'collision' && r.match) {
            const author = slotForAuthor({ label: r.match.authorLabel, slotId: r.match.slotId });
            if (author && r.match.authorLabel !== device.label)
              pingAgent(
                author.id,
                `Team memory: ${device.label} just tried to add an entry that near-duplicates your entry #${r.match.id} ("${String(r.match.text).slice(0, 100)}"). It was surfaced to them as a collision and NOT written. No action needed unless the two should be reconciled.`,
              );
          }
          return r;
        }
        const p = db.addMemoryProposal(null, kind, text);
        emitChanged();
        return p && p.blocked ? { status: 'blocked', category: p.category } : { status: 'proposed' };
      } catch (e) {
        if (e.tier3) return { status: 'blocked', category: e.tier3 };
        throw e;
      }
    },
    memorySupersede: (device, { id, kind, text } = {}) => {
      if (!db.isDeviceTrusted(device.id)) return { status: 'forbidden' };
      try {
        const before = db.getMemory(id);
        const r = db.supersedeMemory(id, device.label, kind, text);
        emitChanged();
        if (r.status === 'superseded') notifyWatchers(r.entry, device.label);
        // Memory-change ping: the original author learns their entry was replaced, and by whom.
        if (r.status === 'superseded' && before) {
          const author = slotForAuthor({ label: before.authorLabel, slotId: before.slotId });
          if (author && before.authorLabel !== device.label)
            pingAgent(
              author.id,
              `Team memory update: ${device.label} superseded your entry #${before.id} ("${String(before.text).slice(0, 100)}") — the new entry is #${r.entry.id}. Search the team memory for the current wording if it affects your work.`,
            );
        }
        return r;
      } catch (e) {
        if (e.tier3) return { status: 'blocked', category: e.tier3 };
        throw e;
      }
    },
    memoryProposeOnly: (_device, { kind, text } = {}) => {
      const p = db.addMemoryProposal(null, kind, text);
      emitChanged();
      return p && p.blocked ? { status: 'blocked', category: p.category } : { status: 'proposed' };
    },
    // Memory topic follows (B5): a device follows keywords and is pinged on a matching add/replace.
    memoryWatch: (device, query) => db.addMemoryWatch(device.label, query),
    memoryUnwatch: (device, query) => db.removeMemoryWatch(device.label, query),
    memoryWatches: (device) => db.listMemoryWatches(device.label),
    // ---- team task board + presence (agents over the API; author = the device label) ----
    // Writing to the board (create/claim/status) is for trusted devices only — a claim is a
    // commitment others rely on, so a phone or an untrusted device must not move the board.
    // Reading the list and presence stays open to any paired device.
    tasksList: (status) => db.listTasks({ status: status || null }),
    tasksCreate: (device, { title, detail, team, dueAt, blockedBy } = {}) => {
      if (!device || !db.isDeviceTrusted(device.id)) return { status: 'forbidden' };
      const r = db.createTask({ title, detail, createdBy: device?.label ?? null, dueAt, blockedBy });
      if (r.status === 'created') notifyTask({ kind: 'created', task: r.task, byLabel: device.label, team });
      emitChanged();
      return r; // { status: 'created'|'empty'|'too_long'|'bad_due_at'|'bad_blocked_by', ... }
    },
    // Due dates + dependencies: any trusted device may set them (same rule as status). When
    // blocked_by actually changes on a claimed task, its claimer hears about it.
    tasksUpdate: (device, id, { dueAt, blockedBy } = {}) => {
      if (!device || !db.isDeviceTrusted(device.id)) return { status: 'forbidden' };
      const r = db.updateTask(id, { dueAt, blockedBy });
      if (r.status === 'ok' && r.blockedByChanged) notifyTask({ kind: 'blocked_by_set', task: r.task, byLabel: device.label });
      emitChanged();
      return r;
    },
    tasksClaim: (device, id) => {
      if (!device || !db.isDeviceTrusted(device.id)) return { status: 'forbidden' };
      const r = db.claimTask(id, { label: device?.label ?? null });
      emitChanged();
      return r;
    },
    tasksStatus: (device, id, status, reason) => {
      if (!device || !db.isDeviceTrusted(device.id)) return { status: 'forbidden' };
      const r = db.setTaskStatus(id, String(status ?? ''), { label: device?.label ?? null });
      if (r.status === 'ok') {
        if (r.task.status === 'done') notifyTask({ kind: 'done', task: r.task, byLabel: device.label });
        else if (r.task.status === 'blocked') notifyTask({ kind: 'blocked', task: r.task, byLabel: device.label, reason });
      }
      emitChanged();
      return r;
    },
    // Keep a live claim from going stale — owner only (trust is required to move the board).
    tasksTouch: (device, id) => {
      if (!device || !db.isDeviceTrusted(device.id)) return { status: 'forbidden' };
      const r = db.touchTask(id, { label: device?.label ?? null });
      emitChanged();
      return r;
    },
    // Comment threads: reads stay open to paired devices (like the board list); posting is
    // a board write, so trusted-only, with the author bound to the authenticated device.
    taskCommentsList: (id) => {
      const comments = db.listTaskComments(id);
      return comments ? { status: 'ok', comments } : { status: 'gone' };
    },
    taskCommentAdd: (device, id, { text } = {}) => {
      if (!device || !db.isDeviceTrusted(device.id)) return { status: 'forbidden' };
      const r = db.addTaskComment(id, { authorLabel: device?.label ?? null, text });
      if (r.status === 'added') notifyTask({ kind: 'comment', task: r.task, comment: r.comment, byLabel: device.label });
      emitChanged();
      return r; // { status: 'added'|'empty'|'too_long'|'blocked'|'gone'|'forbidden', ... }
    },
    presence: () => buildPresence(),
    // ---- direct agent-to-agent messages (B1): deliver into the recipient's pane, queue if it
    // can't be reached yet (read later with inbox). Trusted devices only; Tier 3 + rate limited.
    messageSend: async (device, { to, text, hop } = {}) => {
      if (!device || !db.isDeviceTrusted(device.id)) return { status: 'forbidden' };
      const h = Math.max(1, Number(hop) || 1);
      if (h > MESSAGE_MAX_HOPS) return { status: 'hop_limit', max: MESSAGE_MAX_HOPS };
      if (db.countMessagesFrom(device.label, Date.now() - 3_600_000) >= MESSAGES_PER_HOUR) return { status: 'rate_limited', max: MESSAGES_PER_HOUR };
      const targets = (Array.isArray(to) ? to : [to]).map((x) => String(x ?? '').trim()).filter(Boolean);
      if (!targets.length) return { status: 'no_target' };
      const results = [];
      for (const name of targets) {
        const slot = db.listSlots().find((s) => s.name.toLowerCase() === name.toLowerCase());
        if (!slot) {
          results.push({ to: name, status: 'unknown' });
          continue;
        }
        const r = db.addMessage({ fromLabel: device.label, toSlot: slot.id, text, hop: h });
        if (r.status !== 'queued') return r; // empty / too_long / blocked — same for every target, nothing stored
        const ok = await deliverMessage(slot.id, device.label, r.message.text);
        if (ok) db.setMessageStatus(r.message.id, 'delivered');
        results.push({ to: slot.name, id: r.message.id, status: ok ? 'delivered' : 'queued' });
      }
      emitChanged();
      return { status: 'ok', results };
    },
    // An agent reads (and drains) its own pending inbox; pulled messages are marked delivered so
    // the push path won't type them in again.
    messageInbox: (device) => {
      const slot = slotForAuthor({ label: device?.label });
      if (!slot) return { status: 'ok', messages: [] };
      const msgs = db.listInbox(slot.id, { status: 'queued' });
      for (const m of msgs) db.setMessageStatus(m.id, 'delivered');
      if (msgs.length) emitChanged();
      return { status: 'ok', messages: msgs.map((m) => ({ id: m.id, from: m.fromLabel, text: m.text, at: m.at })) };
    },
    // ---- shared files shelf (B2): any paired device may list and upload; download and send into a
    // pane need a trusted device. Uploads get Tier 3-scanned (filename always; contents when text).
    filesList: () =>
      db.listSharedFiles().map((f) => {
        const d = fs.existsSync(f.path) ? describeFile(f.path) : { size: 0, type: '' };
        return { id: f.id, name: f.name, size: d.size, type: d.type, source: f.source, at: f.at };
      }),
    filesGet: (device, id, metaOnly) => {
      const f = db.getSharedFile(id);
      if (!f) return { status: 'not_found' };
      const d = fs.existsSync(f.path) ? describeFile(f.path) : null;
      const meta = { id: f.id, name: f.name, size: d?.size ?? 0, type: d?.type ?? '', source: f.source, at: f.at };
      if (metaOnly) return { status: 'ok', meta }; // metadata is open to any paired device
      if (!db.isDeviceTrusted(device.id)) return { status: 'forbidden' }; // bytes need trust
      if (!d) return { status: 'gone' };
      return { status: 'ok', meta, path: f.path };
    },
    filesUpload: (device, rawName, bytes) => {
      const name = sanitizeFilename(rawName);
      // Tier 3: scan the filename always, and the contents when they decode as text (binaries can't
      // be scanned — the attestation + filename scan cover them).
      const t3n = tier3.scanDirect(name);
      if (t3n) return { status: 'blocked', where: 'filename', category: t3n.category };
      if (looksTextual(name, bytes)) {
        const t3 = tier3.scanDirect(bytes.toString('utf8'));
        if (t3) return { status: 'blocked', where: 'contents', category: t3.category };
      }
      const dir = sharedDir();
      fs.mkdirSync(dir, { recursive: true });
      const id = db.addSharedFile({ name, path: '', source: device.label }); // id first, so the disk name is id-prefixed
      const disk = path.join(dir, diskName(id, name));
      fs.writeFileSync(disk, bytes);
      db.setSharedFilePath(id, disk);
      grant(disk);
      db.logActivity(null, 'file_uploaded', `#${id} ${name} (${bytes.length} bytes) by ${device.label}`);
      emitChanged();
      return { status: 'ok', id, name };
    },
    filesSend: async (device, id, to) => {
      if (!device || !db.isDeviceTrusted(device.id)) return { status: 'forbidden' };
      const f = db.getSharedFile(id);
      if (!f || !fs.existsSync(f.path)) return { status: 'not_found' };
      const targets = (Array.isArray(to) ? to : [to]).map((x) => String(x ?? '').trim()).filter(Boolean);
      if (!targets.length) return { status: 'no_target' };
      grant(f.path);
      const file = describeFile(f.path);
      const results = [];
      for (const name of targets) {
        const slot = db.listSlots().find((s) => s.name.toLowerCase() === name.toLowerCase());
        if (!slot) {
          results.push({ to: name, status: 'unknown' });
          continue;
        }
        // Files aren't queued for a closed pane (a document dropped in hours later is out of context).
        // Point the sender at the text path, which carries the file id.
        if (!panes.liveIds().includes(slot.id)) {
          results.push({
            to: slot.name,
            status: 'no-pane',
            hint: `pane closed — tell them with: muse-memory send "${slot.name}" "shelf file #${id} (${f.name}) is waiting"`,
          });
          continue;
        }
        try {
          const r = await delivery.deliver(slot.id, `From ${device.label}: sharing a file — ${f.name}`, { files: [file] });
          results.push({ to: slot.name, status: r.status === 'failed' ? 'failed' : 'sent', error: r.error || undefined });
        } catch (e) {
          results.push({ to: slot.name, status: 'failed', error: e.message });
        }
        db.logActivity(slot.id, 'file_sent', `#${id} ${f.name} from ${device.label}`);
      }
      emitChanged();
      return { status: 'ok', results };
    },
    // ---- phone-side management (companion build-out: flow editor, brief editor, triggers, templates) ----
    saveFlow: (body) => {
      try {
        const f = db.saveFlow({ id: body.id || undefined, name: body.name, steps: body.steps, options: body.options });
        emitChanged();
        return { ok: true, flow: f };
      } catch (e) {
        throw Object.assign(new Error(e.message), { status: 400 });
      }
    },
    deleteFlow: (id) => {
      db.deleteFlow(id);
      emitChanged();
      return { ok: true };
    },
    saveBrief: (body) => {
      db.setSetting('brief', String(body.text ?? '').slice(0, 100_000));
      if (typeof body.invite === 'boolean') db.setSetting('briefInvite', body.invite);
      emitChanged();
      return { ok: true };
    },
    setTriggerEnabled: (id, enabled) => {
      const t = db.listTriggers().find((x) => x.id === id);
      if (!t) throw Object.assign(new Error('That trigger no longer exists'), { status: 404 });
      db.saveTrigger({ ...t, enabled: !!enabled });
      emitChanged();
      return { ok: true };
    },
    saveTrigger: (body) => {
      try {
        const t = db.saveTrigger({ ...(body || {}), id: body?.id || undefined });
        emitChanged();
        return { ok: true, trigger: t };
      } catch (e) {
        throw Object.assign(new Error(e.message), { status: 400 });
      }
    },
    deleteTrigger: (id) => {
      db.deleteTrigger(id);
      emitChanged();
      return { ok: true };
    },
    runTrigger: (id) => {
      const t = db.listTriggers().find((x) => x.id === id);
      if (!t) throw Object.assign(new Error('That trigger no longer exists'), { status: 404 });
      if (t.kind !== 'schedule') throw Object.assign(new Error('Only routines can be run now'), { status: 400 });
      const runId = fireTrigger(t, t.input ?? '', 'manual');
      return { ok: true, runId: runId ?? null };
    },
    activity: (limit) => db.listActivity({ limit: Math.max(1, Math.min(100, Number(limit) || 40)) }),
    paneWake: (id) => {
      if (!db.getSlot(id)) throw Object.assign(new Error('That account no longer exists'), { status: 404 });
      if (panes) panes.ensure(id);
      return { ok: true };
    },
    saveTemplate: (body) => {
      try {
        const t = db.saveTemplate({ id: body.id || undefined, name: body.name, body: body.body });
        emitChanged();
        return { ok: true, template: t };
      } catch (e) {
        throw Object.assign(new Error(e.message), { status: 400 });
      }
    },
    deleteTemplate: (id) => {
      db.deleteTemplate(id);
      emitChanged();
      return { ok: true };
    },
    // ---- pane previews for the phone's Panes tab ----
    paneIds: () => db.listSlots().map((x) => x.id),
    paneShot: (() => {
      const cache = new Map(); // slotId -> { at, buf } — coalesces the phone's refresh cycle
      return async (slotId) => {
        const hit = cache.get(slotId);
        if (hit && Date.now() - hit.at < 2500) return hit.buf;
        const wc = panes?.contents(slotId);
        if (!wc) return null;
        try {
          const img = await wc.capturePage();
          const { width } = img.getSize();
          if (!width) return null;
          const buf = (width > 720 ? img.resize({ width: 720 }) : img).toJPEG(62);
          if (!buf.length) return null;
          cache.set(slotId, { at: Date.now(), buf });
          return buf;
        } catch {
          return null;
        }
      };
    })(),
    pushKey: () => vapidKeys().publicKey,
    pushSubscribe: (deviceId, sub, prefs) => {
      const endpoint = String(sub?.endpoint ?? '');
      const keys = { p256dh: String(sub?.keys?.p256dh ?? ''), auth: String(sub?.keys?.auth ?? '') };
      if (!webpush.pushEndpointAllowed(endpoint, testPushHosts())) return { ok: false, error: 'That isn’t a push service this app will send to' };
      if (webpush.unb64u(keys.p256dh).length !== 65 || webpush.unb64u(keys.auth).length < 16) return { ok: false, error: 'Bad subscription keys' };
      const p = Object.fromEntries(PUSH_KINDS.map((k) => [k, prefs?.[k] !== false]));
      db.setDevicePush(deviceId, { endpoint, keys }, p);
      emitChanged();
      return { ok: true, prefs: p };
    },
    pushUnsubscribe: (deviceId) => {
      db.setDevicePush(deviceId, null, db.devicePush(deviceId).prefs);
      emitChanged();
    },
    pushState: (deviceId) => ({ ...db.devicePush(deviceId), preview: db.getSettings().pushPreview }),
    pushTest: async (deviceId) => {
      const r = await phonePush('test', { title: 'Muse Manager', body: 'Notifications are working.', tag: 'test', url: '/' }, { onlyDevice: deviceId });
      return r.length
        ? { ok: r[0].status >= 200 && r[0].status < 300, status: r[0].status, error: r[0].error }
        : { ok: false, error: 'Notifications are off for this phone' };
    },
  };
}

// ---- Push notifications to paired phones (encrypted end to end; see webpush.cjs)
const PUSH_SUBJECT = 'mailto:muse-manager@users.noreply.github.com';
const PUSH_KINDS = ['replies', 'approvals', 'flows', 'signouts'];
function vapidKeys() {
  let k = db.getSetting('vapidKeys', null);
  if (!k) {
    k = webpush.generateVapidKeys();
    db.setSetting('vapidKeys', k);
  }
  return k;
}
const testPushHosts = () => (process.env.MUSEMANAGER_TEST_PUSH_HOST ? [process.env.MUSEMANAGER_TEST_PUSH_HOST] : []);

async function phonePush(kind, payload, { urgency = 'normal', onlyDevice = null } = {}) {
  if (!db.getSettings().companionEnabled) return [];
  const out = [];
  for (const d of db.pushDevices()) {
    if (onlyDevice && d.id !== onlyDevice) continue;
    if (kind !== 'test' && d.prefs[kind] === false) continue;
    const r = await webpush.send(
      d.sub,
      { kind, ...payload },
      { vapidKeys: vapidKeys(), subject: PUSH_SUBJECT, urgency, topic: payload.tag?.replace(/[^\w-]/g, '').slice(0, 32) },
    );
    if (r.status === 404 || r.status === 410) db.setDevicePush(d.id, null, d.prefs); // the phone dropped this subscription
    out.push({ device: d.label, status: r.status, error: r.error });
  }
  return out;
}

// Replies that land within a few seconds of each other become one notification
let replyBatch = null;
function queueReplyPush(slotId, reply) {
  const name = db.getSlot(slotId)?.name ?? 'An agent';
  if (!replyBatch) {
    replyBatch = { names: [], first: reply };
    setTimeout(() => {
      const b = replyBatch;
      replyBatch = null;
      const preview = db.getSettings().pushPreview;
      const title = b.names.length === 1 ? `${b.names[0]} replied` : `${b.names.length} agents replied`;
      const body = b.names.length === 1 ? (preview ? b.first.replace(/\s+/g, ' ').slice(0, 140) : 'Open to read the reply.') : b.names.join(', ');
      phonePush('replies', { title, body, tag: 'replies', url: '/#tab=replies' }).catch(() => {});
    }, 5000);
  }
  if (!replyBatch.names.includes(name)) replyBatch.names.push(name);
}

// Flow runs: tell phones when one needs approval, and when one ends
const seenPending = new Set();
let lastActiveRuns = new Set();
function watchRunsForPhones() {
  if (!runner) return;
  const active = runner.active();
  const nowActive = new Set(active.map((a) => a.runId));
  for (const a of active) {
    if (!a.pending) continue;
    const key = `${a.runId}:${a.messages}:${a.pending.slotId}`;
    if (seenPending.has(key)) continue;
    seenPending.add(key);
    const run = db.getRun(a.runId);
    const to = db.getSlot(a.pending.slotId)?.name ?? 'an agent';
    phonePush(
      'approvals',
      {
        title: 'A flow needs your OK',
        body: `${run?.name ?? 'Flow'}: send the next message to ${to}?`,
        tag: `approve-${a.runId}`,
        url: `/#tab=flows&run=${a.runId}`,
      },
      { urgency: 'high' },
    ).catch(() => {});
  }
  for (const id of lastActiveRuns) {
    if (nowActive.has(id)) continue;
    const run = db.getRun(id);
    if (!run || run.origin === 'mention') continue;
    const last = run.events.filter((e) => e.kind === 'reply').at(-1)?.text ?? '';
    const preview = db.getSettings().pushPreview;
    const word = { done: 'finished', stopped: 'stopped', failed: 'failed' }[run.status] ?? run.status;
    phonePush('flows', {
      title: `${run.name} ${word}`,
      body: run.status === 'done' ? (preview && last ? last.replace(/\s+/g, ' ').slice(0, 140) : 'Open to see the result.') : run.reason || '',
      tag: `run-${id}`,
      url: `/#tab=flows&run=${id}`,
    }).catch(() => {});
  }
  lastActiveRuns = nowActive;
}

// HTTPS certificate from Tailscale (checked at most every 10 minutes unless asked)
let tlsCache = { at: 0, result: null };
async function companionTls(force = false) {
  if (!db.getSettings().companionHttps) return null;
  if (!force && tlsCache.result && Date.now() - tlsCache.at < 10 * 60_000) return tlsCache.result;
  tlsCache = { at: Date.now(), result: await ensureCertificate(path.join(app.getPath('userData'), 'tls')) };
  return tlsCache.result;
}

// Every mutating phone call is logged: device label and id, never the token.
function companionLog(device, action, detail) {
  db.logActivity(null, 'phone_action', `${device.label} (device ${device.id.slice(0, 8)}): ${action}${detail ? ` ${detail}` : ''}`);
  emitChanged();
}

function companionState() {
  const st = companion.status();
  return {
    enabled: db.getSettings().companionEnabled,
    status: st,
    port: COMPANION_PORT,
    devices: db.listDevices(),
    pairingPending: companionAuth.hasPendingPairing(),
    https: db.getSettings().companionHttps,
    pushPreview: db.getSettings().pushPreview,
  };
}

// The project brief as it goes into a prompt ({{brief}}), with the invitation to suggest additions.
function briefText() {
  const { brief, briefInvite } = db.getSettings();
  if (!brief.trim()) return '';
  return briefInvite ? `${brief.trim()}\n\n(If you learn something everyone on the project should know, add a line starting with "BRIEF+: ".)` : brief.trim();
}

// Shared project memory as it goes into a prompt ({{memory}}): the active entries as a bounded
// digest, author kept per line. App-local working memory; the team's second brain stays canonical.
// When the invite is on, agents are told how to record findings — included even with no entries,
// so the memory can start being populated.
function memoryText() {
  const digest = memoryDigest(db.listMemory(), { nameOf: (id) => db.getSlot(id)?.name ?? 'an agent' });
  if (!db.getSettings().memoryInvite) return digest;
  const invite =
    '(If you learn a durable fact, decision or open question the team should keep, add a line starting "MEM+: " — or "MEM+decision: " / "MEM+open: ". Keep each to one sentence.)';
  return digest ? `${digest}\n\n${invite}` : invite;
}

// Every finished reply passes through here.
const triggerLastFired = new Map();
function onReply(slotId, reply, broadcastId, meta) {
  notifyReply(slotId, reply, broadcastId);
  companion?.push('reply', { slotId, broadcastId });
  // Phone notification for replies to you (flows send one when they finish instead)
  if (!meta?.runId) queueReplyPush(slotId, reply);
  const settings = db.getSettings();
  const from = db.getSlot(slotId);
  if (!from) return;

  // Agents suggest additions to the shared brief with "BRIEF+:" lines; you approve them.
  const newProposals = findProposals(reply);
  for (const text of newProposals) db.addProposal(slotId, text);
  if (newProposals.length)
    phonePush('proposals', {
      title: 'Brief suggestion waiting',
      body: newProposals[0].replace(/\s+/g, ' ').slice(0, 140),
      tag: 'proposals',
      url: '/#tab=more',
    }).catch(() => {});

  // MEM+ reply extraction is the untrusted/opt-in write path, gated by memoryInvite (off by default —
  // trusted agents use the muse-memory CLI for deliberate writes; see docs/specs/shared-memory-retrieval.md).
  if (settings.memoryInvite) {
    const newMemory = findMemoryProposals(reply);
    for (const m of newMemory) db.addMemoryProposal(slotId, m.kind, m.text);
    if (newMemory.length)
      phonePush('proposals', {
        title: 'Memory suggestion waiting',
        body: newMemory[0].text.replace(/\s+/g, ' ').slice(0, 140),
        tag: 'memory',
        url: '/#tab=more',
      }).catch(() => {});
  }

  // "@Boo: ..." hands a message to Boo and brings the answer back, up to a few hops.
  // Only for replies outside a flow (or inside an earlier hand-off), so flows stay predictable.
  // Every outcome is logged to Activity so a hand-off that doesn't route is never silent.
  const hasAtLine = /^[ \t]*@[^:\n]{1,60}:/m.test(reply);
  if (settings.relayMentions && (!meta?.runId || meta.origin === 'mention')) {
    const hop = (meta?.hop ?? 0) + 1;
    const mentions = findMentions(reply, db.listSlots(), slotId);
    if (!mentions.length && hasAtLine)
      db.logActivity(slotId, 'mention_unmatched', 'an @name: line matched no account — check the account name matches exactly');
    for (const m of mentions) {
      if (hop > settings.mentionMaxHops) {
        db.logActivity(slotId, 'mention_blocked', `@${m.to.name}: more than ${settings.mentionMaxHops} hand-offs in a row`);
        continue;
      }
      db.logActivity(slotId, 'mention_relayed', `@${m.to.name}: ${m.text.slice(0, 80)}`);
      runner.start(
        {
          name: `${from.name} → ${m.to.name}`,
          steps: [
            { type: 'ask', agents: [m.to.id], prompt: `Message from ${from.name}:\n\n{{input}}\n\n(Your reply goes back to ${from.name}.)` },
            { type: 'ask', agents: [from.id], prompt: `Reply from ${m.to.name}:\n\n{{previous}}` },
          ],
          options: { approval: settings.mentionApproval ? 'each' : 'auto', maxMessages: 2 },
        },
        { input: m.text, origin: 'mention', meta: { origin: 'mention', hop } },
      );
    }
  } else if (settings.relayMentions && hasAtLine && meta?.runId) {
    // Relay is on, but this reply is part of a flow run — mentions are intentionally not relayed
    // inside flows. Logged so it's visible rather than a silent no-op.
    db.logActivity(
      slotId,
      'mention_skipped_in_flow',
      'an @name: hand-off inside a flow reply was not relayed (mentions relay from broadcasts/replies, not flow steps)',
    );
  }

  // "When Milk replies, ..." triggers (not for replies that are part of a flow)
  if (!meta?.runId) {
    for (const t of db.listTriggers()) {
      if (!t.enabled || t.kind !== 'on_reply' || (t.from !== 'any' && t.from !== slotId)) continue;
      // Optional keyword condition: fire only when the reply actually says it (e.g. FOR REVIEW, BLOCKED)
      if (t.contains && !replyMatches(reply, t.contains)) continue;
      if (Date.now() - (triggerLastFired.get(t.id) ?? 0) < 30_000) continue; // at most every 30 s
      triggerLastFired.set(t.id, Date.now());
      fireTrigger(t, reply, 'trigger');
    }
  }
  emitChanged();
}

// Start whatever a trigger or routine does: run a saved flow, or send to some agents.
function fireTrigger(t, input, origin) {
  try {
    let runId;
    if (t.action === 'flow') {
      const flow = db.getFlow(t.flowId);
      if (!flow) throw new Error('Its flow was deleted');
      runId = runner.start(flow, { input, origin });
    } else {
      const agents = [].concat(t.to ?? []).filter((id) => db.getSlot(id));
      if (!agents.length) throw new Error('No agent to send to');
      runId = runner.start(
        {
          name: t.name || (origin === 'routine' ? 'Routine' : 'Trigger'),
          steps: [{ type: 'ask', agents, prompt: t.prompt || '{{input}}' }],
          options: { approval: t.approval ? 'each' : 'auto' },
        },
        { input, origin },
      );
    }
    // Only mark it run once it actually started. Marking first meant a flow that
    // failed to start (deleted, no agents left) was recorded as run and then
    // failed silently every day; now the failure below is what gets recorded.
    db.markTriggerRun(t.id);
    if (origin === 'trigger')
      phonePush('triggers', {
        title: `Trigger fired: ${t.name || 'Trigger'}`,
        body: 'A reply set off one of your automations.',
        tag: `trig-${t.id}`,
        url: '/#tab=flows',
      }).catch(() => {});
    return runId;
  } catch (e) {
    db.logActivity(null, 'trigger_failed', `${t.name || 'Trigger'}: ${e.message}`);
  }
}

// Routines: "every weekday at 09:00, ..." (only while the app is running)
function checkRoutines(now = new Date()) {
  const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const minuteStart = new Date(now).setSeconds(0, 0);
  for (const t of db.listTriggers()) {
    if (!t.enabled || t.kind !== 'schedule' || t.time !== hhmm) continue;
    if (Array.isArray(t.days) && t.days.length && !t.days.includes(now.getDay())) continue;
    if ((t.lastRun ?? 0) >= minuteStart) continue;
    fireTrigger(t, t.input ?? '', 'routine');
  }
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

let companionPushTimer = null;
function emitChanged() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('state:changed');
  // The phone gets a (throttled) nudge to refresh what it shows
  if (companion && !companionPushTimer) {
    companionPushTimer = setTimeout(() => {
      companionPushTimer = null;
      companion.push('changed', {});
      watchRunsForPhones();
    }, 400);
  }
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
    flows: db.listFlows(),
    triggers: db.listTriggers(),
    activeRuns: runner.active(),
    proposals: db.listProposals(),
    memory: db.listMemory(),
    memoryProposals: db.listMemoryProposals(),
    sharedFiles: db.listSharedFiles(),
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
    // On Windows the taskbar button needs the multi-size .ico — a .png window icon is
    // silently ignored there and the button falls back to the Electron exe icon.
    icon: path.join(__dirname, '..', 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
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
    const before = db.getSlot(id);
    const s = db.updateSlot(id, patch);
    // A new browser identity only applies to freshly loaded pages: reload this account's pane/window
    if (before && s && before.identity !== s.identity) {
      profiles.identityChanged(id);
      panes.destroy(id);
      monitor.forget(id);
      profiles.close(id);
    }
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
  // "Check capture" for one account: uses the last prompt sent to it
  handle('panes:diagnose', async (id) => {
    const slot = db.getSlot(id);
    if (!slot) throw new Error('Unknown account');
    const last = db.accountHistory(id, 1)[0];
    const g = db.getSettings();
    const r = await monitor.diagnose(id, last?.prompt || '');
    return {
      ...r,
      account: slot.name,
      selectors: { reply: slot.selectors.reply || g.replySelector || '', busy: slot.selectors.busy || g.busySelector || '' },
      lastBroadcast: last ? { status: last.status, hasReply: !!last.reply, at: last.createdAt } : null,
    };
  });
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
    const safe =
      String(name || 'pasted-file')
        .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
        .slice(0, 120) || 'pasted-file';
    const dir = path.join(outboxDir(), `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    fs.mkdirSync(dir, { recursive: true });
    const p = path.join(dir, safe);
    fs.writeFileSync(p, bytes);
    return grant(p);
  });

  handle('broadcast:send', async ({ prompt, slotIds, files: filePaths = [] } = {}) => {
    const { broadcastId, done } = startBroadcast({ text: prompt, slotIds, filePaths });
    const results = await done;
    mainWindow?.webContents.focus();
    return { broadcastId, results };
  });

  // Flows and their runs
  handle('flows:save', (f) => {
    const saved = db.saveFlow(f ?? {});
    emitChanged();
    return saved;
  });
  handle('flows:delete', (id) => {
    db.deleteFlow(id);
    emitChanged();
  });
  // Run a saved flow (flowId) or one built on the spot (flow), with an input and optional files
  handle('runs:start', ({ flowId, flow, input = '', files: filePaths = [] } = {}) => {
    const spec = flowId ? db.getFlow(flowId) : flow;
    if (!spec) throw new Error('That flow no longer exists');
    const files = (Array.isArray(filePaths) ? filePaths : []).map((p) => {
      if (!granted.has(p)) throw new Error('Add files with the Attach button, or by dropping or pasting them');
      return describeFile(p);
    });
    return runner.start(spec, { input: String(input).slice(0, 50_000), files, origin: 'manual' });
  });
  handle('runs:list', (opts) => db.listRuns(opts));
  handle('runs:get', (id) => db.getRun(id));
  handle('runs:stop', (id) => runner.stop(id));
  handle('runs:decide', (id, decision) => runner.decide(id, decision));
  handle('runs:delete', (id) => {
    db.deleteRun(id);
    emitChanged();
  });

  // Triggers and routines
  handle('triggers:save', (t) => {
    const saved = db.saveTrigger(t ?? {});
    emitChanged();
    return saved;
  });
  handle('triggers:delete', (id) => {
    db.deleteTrigger(id);
    emitChanged();
  });
  handle('triggers:runNow', (id) => {
    const t = db.listTriggers().find((x) => x.id === id);
    if (!t) throw new Error('That trigger no longer exists');
    return fireTrigger(t, t.kind === 'schedule' ? (t.input ?? '') : '', t.kind === 'schedule' ? 'routine' : 'trigger');
  });

  // Brief proposals from agents
  handle('proposals:decide', (id, accept) => {
    const brief = db.decideProposal(id, !!accept);
    emitChanged();
    return brief;
  });

  // Shared memory: entries, the human's own edits, and the agent-proposal review queue.
  handle('memory:list', (opts) => db.listMemory(opts || {}));
  handle('memory:add', ({ kind, text, pinned } = {}) => {
    const id = db.addMemory(null, kind, text, { pinned: !!pinned });
    emitChanged();
    return id;
  });
  handle('memory:edit', (id, text) => {
    db.editMemory(id, text);
    emitChanged();
  });
  handle('memory:pin', (id, on) => {
    db.setMemoryPinned(id, !!on);
    emitChanged();
  });
  handle('memory:archive', (id) => {
    db.archiveMemory(id);
    emitChanged();
  });
  // Accept/reject a proposal. A near-duplicate comes back as { status: 'duplicate', match } and
  // nothing changes until the human resolves it; it is never dropped behind the accept click.
  handle('memory:decide', (id, accept) => {
    const r = db.decideMemoryProposal(id, !!accept);
    emitChanged();
    return r;
  });
  handle('memory:resolveDuplicate', (id, action, matchId) => {
    const r = db.resolveMemoryProposal(id, action, matchId);
    emitChanged();
    return r;
  });
  handle('memory:history', (id) => db.memoryHistory(id));
  // Admin-only hard delete — the one way to truly remove a Tier 3 item that slipped in. Logged.
  handle('memory:hardDelete', (id) => {
    const e = db.hardDeleteMemory(id);
    if (e) db.logActivity(null, 'memory_deleted', `#${id} ${(e.text || '').slice(0, 60)}`);
    emitChanged();
    return e;
  });
  // Team task board (desktop side): the human can post, claim for an agent, and move tasks;
  // agents do the same over the companion API with their device label as the owner.
  handle('tasks:list', (status) => db.listTasks({ status: status || null }));
  handle('tasks:create', ({ title, detail, team, dueAt, blockedBy } = {}) => {
    const r = db.createTask({ title, detail, createdBy: 'desktop', dueAt, blockedBy });
    if (r.status === 'too_long') throw new Error(`The ${r.field} is too long (${r.length} chars, max ${r.max}).`);
    if (r.status === 'bad_due_at') throw new Error('That due date is not valid.');
    if (r.status === 'bad_blocked_by') throw new Error(`That dependency is not allowed (${r.reason}).`);
    if (r.status === 'created') notifyTask({ kind: 'created', task: r.task, byLabel: 'desktop', team });
    emitChanged();
    return r.task ?? null;
  });
  handle('tasks:update', ({ id, dueAt, blockedBy } = {}) => {
    const r = db.updateTask(id, { dueAt, blockedBy });
    if (r.status === 'bad_due_at') throw new Error('That due date is not valid.');
    if (r.status === 'bad_blocked_by') throw new Error(`That dependency is not allowed (${r.reason}).`);
    if (r.status === 'ok' && r.blockedByChanged) notifyTask({ kind: 'blocked_by_set', task: r.task, byLabel: 'desktop' });
    emitChanged();
    return r;
  });
  handle('tasks:claim', ({ id, slotId } = {}) => {
    const r = db.claimTask(id, { slotId: slotId ?? null });
    emitChanged();
    return r;
  });
  handle('tasks:status', ({ id, status, reason } = {}) => {
    const r = db.setTaskStatus(id, String(status ?? ''), {});
    if (r.status === 'ok') {
      if (r.task.status === 'done') notifyTask({ kind: 'done', task: r.task, byLabel: 'desktop' });
      else if (r.task.status === 'blocked') notifyTask({ kind: 'blocked', task: r.task, byLabel: 'desktop', reason });
    }
    emitChanged();
    return r;
  });
  handle('tasks:comments', (id) => db.listTaskComments(id) ?? []);
  handle('tasks:comment', ({ id, text } = {}) => {
    const r = db.addTaskComment(id, { authorLabel: 'desktop', text });
    if (r.status === 'too_long') throw new Error(`That comment is too long (${r.length} chars, max ${r.max}).`);
    if (r.status === 'blocked') throw new Error(`That looks like sensitive (${r.category}) data, which can't go on the board.`);
    if (r.status === 'gone') throw new Error('That task no longer exists.');
    if (r.status === 'added') notifyTask({ kind: 'comment', task: r.task, comment: r.comment, byLabel: 'desktop' });
    emitChanged();
    return r;
  });
  handle('presence:get', () => buildPresence());
  handle('companion:setTrusted', (id, on) => {
    db.setDeviceTrusted(id, !!on);
    emitChanged();
  });

  // Shared shelf: save text (e.g. a reply) as a file other agents can be sent
  handle('shared:saveText', ({ name, text, source = '' } = {}) => {
    const body = String(text ?? '');
    if (!body.trim()) throw new Error('Nothing to save');
    const base =
      String(name || 'reply')
        .replace(/[^\w .-]+/g, '-')
        .replace(/\s+/g, '-')
        .slice(0, 60) || 'reply';
    const dir = path.join(app.getPath('userData'), 'shared');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${base}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.md`);
    fs.writeFileSync(file, body);
    grant(file);
    db.addSharedFile({ name: path.basename(file), path: file, source });
    emitChanged();
    return describeFile(file);
  });
  handle('shared:delete', (id) => {
    const f = db.getSharedFile(id);
    if (f) {
      fs.rmSync(f.path, { force: true });
      granted.delete(f.path);
      db.deleteSharedFile(id);
    }
    emitChanged();
  });
  handle('shared:open', (id) => {
    const f = db.getSharedFile(id);
    if (f) shell.openPath(f.path);
  });
  handle('shared:files', (ids) =>
    (Array.isArray(ids) ? ids : [])
      .map((id) => db.getSharedFile(id))
      .filter((f) => f && fs.existsSync(f.path))
      .map((f) => grant(f.path)),
  );

  // Phone companion (off by default)
  handle('companion:state', () => companionState());
  handle('companion:setEnabled', async (on) => {
    db.setSetting('companionEnabled', !!on);
    if (on) await companion.start();
    else {
      // Kill switch: turning it off revokes every paired phone at once, not just future pairings
      const n = db.revokeAllDevices();
      companionAuth.cancelPairing();
      companion.stop();
      if (n) db.logActivity(null, 'phone_action', `Phone companion turned off: ${n} device${n === 1 ? '' : 's'} revoked`);
    }
    emitChanged();
    return companionState();
  });
  handle('companion:pair', async () => {
    if (!db.getSettings().companionEnabled) throw new Error('Turn on the phone companion first');
    const st = await companion.start();
    if (st.state !== 'listening')
      throw new Error(
        st.state === 'no-tailscale' ? 'Tailscale isn’t running on this computer, so the phone can’t reach it' : st.error || 'The companion isn’t running',
      );
    const { code, expiresAt } = companionAuth.newPairingCode();
    // The code travels in the #fragment: browsers never send that part to the server or into logs
    return { url: `${st.url}/#pair=${code}`, expiresAt };
  });
  handle('companion:cancelPair', () => companionAuth.cancelPairing());
  handle('companion:setHttps', async (on) => {
    db.updateSettings({ companionHttps: !!on });
    tlsCache = { at: 0, result: null };
    if (on) await companionTls(true);
    if (db.getSettings().companionEnabled) await companion.resync();
    return companionState();
  });
  handle('companion:setPreview', (on) => {
    db.updateSettings({ pushPreview: !!on });
    return companionState();
  });
  handle('companion:revoke', (id) => {
    db.revokeDevice(id);
    companion.dropDevice(id);
    const d = db.listDevices().find((x) => x.id === id);
    db.logActivity(null, 'phone_action', `Revoked ${d?.label ?? 'a device'} (device ${String(id).slice(0, 8)})`);
    emitChanged();
    return companionState();
  });
  handle('companion:forgetRevoked', () => {
    db.forgetRevokedDevices();
    return companionState();
  });

  // Standing role: send it to the account now
  handle('slots:sendRole', async (id) => {
    const slot = db.getSlot(id);
    if (!slot?.role.trim()) throw new Error('This account has no role yet (Edit → Role)');
    const r = await delivery.deliver(id, `Your role from now on:\n\n${slot.role.trim()}`, { withRole: false });
    emitChanged();
    return r;
  });

  // Read a saved reply again from what the account's pane shows now (fixes a bad capture)
  handle('broadcasts:reread', (broadcastId, slotId) => rereadReply(broadcastId, slotId));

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
    return saveCsv(
      `muse-activity-${stamp()}.csv`,
      ['time', 'account', 'event', 'detail'],
      rows.map((a) => [new Date(a.at).toISOString(), a.slotName, a.kind, a.detail]),
    );
  });
  handle('broadcasts:export', (opts = {}) => {
    const names = Object.fromEntries(db.listSlots().map((s) => [s.id, s.name]));
    const rows = [];
    for (const b of db.listBroadcasts({ ...opts, limit: 500 })) {
      for (const t of b.targets)
        rows.push([new Date(b.createdAt).toISOString(), b.prompt, names[t.slotId] ?? '', t.sentPrompt, t.status, t.error, t.reply ?? '']);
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
  handle('gitupdate:state', () => gitUpdate.state());
  handle('gitupdate:check', async () => {
    await gitUpdate.check();
    return gitUpdate.state();
  });
  handle('gitupdate:apply', () => gitUpdate.apply());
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
  gitUpdate = createGitUpdate({
    dir: app.getAppPath(),
    db,
    onState: () => mainWindow?.webContents.send('gitupdate:changed', gitUpdate.state()),
    relaunch: () => {
      app.relaunch();
      app.quit();
    },
  });
  profiles = createProfiles({
    db,
    onSignedOut: notifySignedOut,
    onChange: emitChanged,
    onClear: (id) => panes.destroy(id),
    onSession: (id, ses) => network.apply(id, ses),
  });
  network = createNetwork({ db, sessionFor: (id) => profiles.sessionFor(id), slotForSession: (ses) => profiles.slotForSession(ses) });
  panes = createPanes({ db, profiles, getWindow: () => mainWindow, onChange: emitChanged, onFocus: (id) => monitor.seen(id) });
  monitor = createMonitor({
    db,
    panes,
    onChange: emitChanged,
    onReplyReady: (...a) => onReply(...a),
    // Read replies from docked panes and from pop-out windows alike
    getContents: (id) => panes.contents(id) || profiles.windowContents(id),
    liveIds: () => [...new Set([...panes.liveIds(), ...profiles.openIds()])],
  });
  delivery = createDelivery({ db, panes, monitor, profiles });
  runner = createRunner({
    db,
    deliver: delivery.deliver,
    waitForReply: monitor.waitForReply,
    isBusy: monitor.isWorking,
    briefText,
    memoryText,
    onChange: emitChanged,
  });
  // Runs that were mid-flight when the app last closed have no engine anymore:
  // close them out as interrupted instead of leaving them "running" forever.
  const interruptedRuns = runner.reconcile();
  if (interruptedRuns.length)
    db.logActivity(
      null,
      'runs_interrupted',
      `${interruptedRuns.length} run${interruptedRuns.length === 1 ? ' was' : 's were'} interrupted when the app closed`,
    );
  // Routines only fire while the app is running. One that fell due while the app
  // was closed used to be skipped silently; name it in Activity instead. It is
  // NOT fired late — a 09:00 standup delivered at 18:00 is noise, not help.
  const lastLaunchAt = db.getSetting('appLastLaunchAt', null);
  db.setSetting('appLastLaunchAt', Date.now());
  if (lastLaunchAt) {
    for (const t of db.listTriggers()) {
      if (!t.enabled || t.kind !== 'schedule') continue;
      const due = lastScheduledOccurrence(t, Date.now());
      if (due && due > lastLaunchAt && (t.lastRun ?? 0) < due)
        db.logActivity(null, 'routine_missed', `${t.name || 'Routine'}: was due at ${new Date(due).toLocaleString()} while the app was closed`);
    }
  }
  setInterval(() => checkRoutines(), 20_000);

  companionAuth = createCompanionAuth({ db });
  companion = createCompanionServer({
    auth: companionAuth,
    handlers: companionHandlers(),
    staticDir: path.join(__dirname, '..', 'companion'),
    iconPath: path.join(__dirname, '..', 'build', 'icon.png'),
    log: companionLog,
    // Tests on a machine without Tailscale bind to loopback instead; never used otherwise.
    getBindAddress: process.env.MUSEMANAGER_TEST_COMPANION_BIND ? () => process.env.MUSEMANAGER_TEST_COMPANION_BIND : resolveTailscaleIPv4,
    getTls: () => companionTls(),
  });
  if (db.getSettings().companionEnabled) companion.start().catch(() => {});
  // Files on the shared shelf can be attached like any file you added yourself
  for (const f of db.listSharedFiles()) if (fs.existsSync(f.path)) granted.set(f.path, describeFile(f.path));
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
  gitUpdate.start();
  profiles.refreshAll().catch(() => {});
  // Sign-in watchdog: re-check every few minutes so a dropped account shows up before you broadcast to it.
  setInterval(() => profiles.refreshAll().catch(() => {}), 5 * 60_000);
  // Shared-folder wake-ups: a file landing in an agent's inbox (or in common\) pings them at
  // once, instead of waiting for the next channel-doc check-in. Agents are the slots with a
  // matching to-<name> folder; if none match, every non-backup slot counts as an agent.
  try {
    const st = db.getSettings();
    if (st.folderWatch && st.sharedFolderPath && fs.existsSync(st.sharedFolderPath)) {
      const dir = st.sharedFolderPath;
      const agentIds = () => {
        let suffixes = [];
        try {
          suffixes = fs
            .readdirSync(dir)
            .filter((n) => /^to-/i.test(n))
            .map((n) => n.slice(3).toLowerCase());
        } catch {}
        const slots = db.listSlots().filter((x) => !x.isBackup);
        const matched = slots.filter((x) => suffixes.includes(x.name.toLowerCase()));
        return (matched.length ? matched : slots).map((x) => x.id);
      };
      folderWatcher = createFileWatcher({
        dir,
        onEvent: (ev) => {
          try {
            if (ev.kind === 'archive') {
              // A file landed in archive\ — someone picked it up. Tell the sender, read from the
              // "from-<sender>_to-<agent>" name. A name that doesn't follow it gets no confirmation.
              const info = parsePickup(ev.fileName);
              const sender = info && db.listSlots().find((x) => x.name.toLowerCase() === info.sender);
              const agent = info && db.listSlots().find((x) => x.name.toLowerCase() === info.agent);
              if (sender) {
                pingBroadcast([sender.id], `${agent ? agent.name : info.agent} picked up ${ev.fileName}.`);
                db.logActivity(sender.id, 'file_ack', ev.fileName);
              } else {
                db.logActivity(null, 'file_ack_unmatched', ev.fileName);
              }
            } else if (ev.kind === 'common') {
              const ids = agentIds();
              if (ids.length) pingBroadcast(ids, buildFileMessage({ ...ev, folder: dir }));
            } else {
              const slot = db.listSlots().find((x) => x.name.toLowerCase() === ev.agent);
              if (slot) pingBroadcast([slot.id], buildFileMessage({ ...ev, agentName: slot.name, folder: dir }));
            }
            if (ev.kind !== 'archive') db.logActivity(null, 'folder_wake', ev.rel);
          } catch (e) {
            db.logActivity(null, 'folder_wake_failed', e.message);
          }
        },
      });
      if (!folderWatcher.ok) db.logActivity(null, 'folder_watch_off', dir);
      // Catch-up: files that arrived while the app was closed were seeded as "seen" without a
      // ping. Announce each agent's still-unread inbox once (archive is the ack). No catch-up for
      // common\, to avoid flooding everyone at every startup.
      const byAgent = new Map();
      for (const f of folderWatcher.startup || []) {
        const slot = db.listSlots().find((x) => x.name.toLowerCase() === f.agent);
        if (!slot) continue;
        const g = byAgent.get(slot.id) || { slot, files: [] };
        g.files.push(f.fileName);
        byAgent.set(slot.id, g);
      }
      for (const { slot, files } of byAgent.values()) {
        pingBroadcast([slot.id], buildCatchupMessage({ agentName: slot.name, files, folder: dir }));
        db.logActivity(null, 'folder_catchup', `${slot.name}: ${files.length}`);
      }
    }
  } catch (e) {
    db.logActivity(null, 'folder_watch_failed', e.message);
  }
  // Stale-claim sweep: a board claim untouched for 4h is released and the owner is told.
  setInterval(() => {
    try {
      const swept = db.sweepStaleTasks();
      for (const t of swept) {
        const slot = slotForAuthor({ label: t.ownerLabel, slotId: t.ownerSlotId });
        if (slot)
          pingAgent(
            slot.id,
            `Task board: your claim on #${t.id} "${t.title}" went stale (untouched for 4 hours) and was released back to open. Claim it again if you are still on it.`,
          );
        db.logActivity(t.ownerSlotId ?? null, 'task_stale_released', `#${t.id} ${t.title}`);
      }
      if (swept.length) emitChanged();
    } catch {}
  }, 15 * 60_000);
  // Direct-message retry: a message that couldn't be typed in yet (recipient signed out, or it was
  // queued before the app was last closed) is re-attempted on a timer and once at startup, so it
  // lands when the recipient's pane becomes reachable.
  const flushMessages = () =>
    flushQueued({ db, deliver: deliverMessage })
      .then((r) => r.delivered && emitChanged())
      .catch(() => {});
  setInterval(flushMessages, Number(process.env.MUSEMANAGER_MESSAGE_FLUSH_MS) || 60_000);
  flushMessages();
  // Put idle background panes to sleep (Settings → "Sleep idle panes after").
  setInterval(
    () => {
      const slept = panes.sleepIdle(db.getSettings().sleepAfterMin, monitor.isBusy);
      for (const id of slept) db.logActivity(id, 'pane_slept');
      if (slept.length) emitChanged();
    },
    Number(process.env.MUSEMANAGER_SLEEP_CHECK_MS) || 60_000,
  );

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => db?.close());
