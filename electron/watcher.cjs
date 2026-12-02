// Shared-folder watcher: turns "a file landed in the team's shared folder" into a wake-up
// message for the agent it belongs to. Before this, agents only discovered files by polling
// the channel doc on a cadence — minutes to an hour late. The watcher is deliberately dumb:
// it reports NEW files in to-<agent>\ inboxes and in common\; routing and delivery live in
// main.cjs (startBroadcast), so this module stays testable without Electron.
const fs = require('node:fs');
const path = require('node:path');

// 'to-boo' -> { kind: 'inbox', agent: 'boo' }; 'common' -> { kind: 'common' }; else null.
function parseInboxDir(name) {
  const n = String(name ?? '');
  if (n.toLowerCase() === 'common') return { kind: 'common' };
  if (n.toLowerCase() === 'archive') return { kind: 'archive' }; // picked-up files land here (B3)
  const m = n.match(/^to-(.+)$/i);
  if (m) return { kind: 'inbox', agent: m[1].toLowerCase() };
  return null;
}

// Pull the sender and recipient out of a shared filename, by the team's convention
// "..._from-<sender>_to-<agent>_...". Returns { sender, agent } (lowercased) or null when the
// name doesn't follow it (those get no pickup confirmation, only a logged file_ack_unmatched).
function parsePickup(fileName) {
  const m = String(fileName ?? '').match(/from-([^_]+)_to-([^_.]+)/i);
  return m ? { sender: m[1].toLowerCase(), agent: m[2].toLowerCase() } : null;
}

// One level deep: files directly inside to-<agent>\ or common\. Returns [{agent, kind, fileName, rel}]
// for every file not already in `known` (a Set of rel paths), and adds them to `known`.
function scanNewFiles(dir, known) {
  const found = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const target = parseInboxDir(e.name);
    if (!target) continue;
    let files;
    try {
      files = fs.readdirSync(path.join(dir, e.name), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.isFile()) continue;
      const rel = `${e.name}\\${f.name}`;
      if (known.has(rel)) continue;
      known.add(rel);
      found.push({ ...target, fileName: f.name, rel });
    }
  }
  return found;
}

// `folder` is the shared root from the sharedFolderPath setting (default E:\agent-shared), so the
// pickup hints point at the real path rather than a written-in one.
function buildFileMessage({ fileName, kind, agentName, folder = 'E:\\agent-shared' }) {
  const root = String(folder || 'E:\\agent-shared').replace(/[\\/]+$/, '');
  if (kind === 'common')
    return `New file in the shared common folder: ${fileName} (${root}\\common\\). Open it if it concerns you; files meant for one agent land in their own to- folder instead.`;
  return `New file in your shared inbox: ${fileName} (${root}\\to-${String(agentName ?? '').toLowerCase()}\\). Pick it up and move it to archive\\ when you have it, per the README in ${root}\\.`;
}

// One catch-up ping for files that were already sitting in an agent's inbox when the app started
// (they arrived while it was closed, so they were never announced). The archive is the ack, so
// anything still in to-<agent>\ is by definition unread.
function buildCatchupMessage({ agentName, files, folder = 'E:\\agent-shared' }) {
  const root = String(folder || 'E:\\agent-shared').replace(/[\\/]+$/, '');
  const n = files.length;
  const it = n === 1 ? 'it' : 'them';
  return (
    `While the app was closed, ${n} file${n === 1 ? '' : 's'} arrived in your inbox ` +
    `(${root}\\to-${String(agentName ?? '').toLowerCase()}\\): ${files.join(', ')}. ` +
    `Pick ${it} up and move ${it} to archive\\ when you have ${it}, per the README in ${root}\\.`
  );
}

// Watch `dir` and call onEvent for each genuinely new inbox/common file. Seeds the known set
// from whatever is already there (no wake-up storm for pre-existing files), then reacts to
// fs events with a short debounce, re-scanning rather than trusting event payloads (Windows
// event names are unreliable). Returns { close } — close() stops watching.
function createFileWatcher({ dir, onEvent, debounceMs = 800 }) {
  const known = new Set();
  // Seed the known set from whatever is already there (no wake-up storm for pre-existing files),
  // but keep the inbox files so the caller can send a single catch-up ping — those arrived while
  // the app was closed and were never announced. common\ is left out of the catch-up on purpose.
  const startup = scanNewFiles(dir, known).filter((f) => f.kind === 'inbox');
  let timer = null;
  let closed = false;
  const flush = () => {
    timer = null;
    if (closed) return;
    for (const ev of scanNewFiles(dir, known)) {
      try {
        onEvent(ev);
      } catch {
        // one bad event must not kill the watcher
      }
    }
  };
  let watcher = null;
  try {
    watcher = fs.watch(dir, { recursive: true }, () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, debounceMs);
    });
  } catch {
    watcher = null; // folder missing or watch unsupported — caller logs it; app runs on
  }
  return {
    ok: !!watcher,
    startup, // inbox files present at startup, for a one-time catch-up ping
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      try {
        watcher?.close();
      } catch {}
    },
  };
}

module.exports = { parseInboxDir, parsePickup, scanNewFiles, buildFileMessage, buildCatchupMessage, createFileWatcher };
