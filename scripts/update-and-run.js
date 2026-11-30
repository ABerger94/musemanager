#!/usr/bin/env node
'use strict';
// Keep-current launcher for a git-checkout install (e.g. the ASUS). Run this INSTEAD of starting the
// app directly — e.g. `node scripts/update-and-run.js` from a shortcut or the Task Scheduler. It:
//   1. fetches the current branch and fast-forwards to the latest pushed commit,
//   2. reinstalls deps only if package-lock changed, and rebuilds the renderer,
//   3. starts the app.
// If any update step fails (offline, local commits that can't fast-forward, etc.) it LOGS the reason
// and still launches the current build, so the app always comes up — a bad network never leaves you
// with a dead launcher. This is what stops "merged code sat unrunning."
// On Windows it also re-stamps the app icon into electron.exe before launching (see ensureExeIcon).
//
//   node scripts/update-and-run.js              # update, then launch
//   node scripts/update-and-run.js --no-launch  # update only (used by tests / a scheduled pre-pull)

const { execFileSync, spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const root = path.resolve(__dirname, '..');
const WIN = process.platform === 'win32';
const log = (m) => console.log(`[update-and-run] ${m}`);
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: root, shell: WIN, ...opts });
const run = (cmd, args) => sh(cmd, args, { stdio: 'inherit' });
const capture = (cmd, args) => sh(cmd, args, { encoding: 'utf8' }).trim();
const lockPath = path.join(root, 'package-lock.json');
const readLock = () => {
  try {
    return fs.readFileSync(lockPath, 'utf8');
  } catch {
    return '';
  }
};

function update() {
  const branch = capture('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
  log(`branch ${branch}: fetching…`);
  run('git', ['fetch', 'origin', branch]);
  const local = capture('git', ['rev-parse', 'HEAD']);
  const remote = capture('git', ['rev-parse', `origin/${branch}`]);
  if (local === remote) {
    log('already up to date');
    return;
  }
  const lockBefore = readLock();
  log(`behind origin/${branch} (${local.slice(0, 7)} → ${remote.slice(0, 7)}); fast-forwarding…`);
  run('git', ['merge', '--ff-only', `origin/${branch}`]); // --ff-only: never clobber local commits
  if (readLock() !== lockBefore) {
    log('dependencies changed; npm ci…');
    run('npm', ['ci']);
  }
  log('building renderer…');
  run('npx', ['vite', 'build']);
  log('updated.');
}

try {
  update();
} catch (e) {
  log(`update skipped (${e.message.split('\n')[0]}); launching the current build.`);
}

if (process.argv.includes('--no-launch')) {
  log('done (--no-launch).');
  process.exit(0);
}

// Windows taskbar buttons for an unpackaged Electron app fall back to the exe's embedded
// icon (the Electron atom) — window icons, shortcut icons, and the AppUserModelId together
// did not move it (2026-11-30). What worked: write build/icon.ico into electron.exe itself
// with rcedit (tools/rcedit-x64.exe, kept in the checkout, not the repo). npm ci restores
// the pristine exe, so re-apply whenever the stamp next to the exe doesn't match the
// current icon. Best-effort like the update step: a failure logs and the launch proceeds.
function ensureExeIcon() {
  if (!WIN) return;
  const exe = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
  const icon = path.join(root, 'build', 'icon.ico');
  const rcedit = path.join(root, 'tools', 'rcedit-x64.exe');
  if (!fs.existsSync(exe) || !fs.existsSync(icon) || !fs.existsSync(rcedit)) return;
  const stamp = path.join(root, 'node_modules', 'electron', 'dist', '.muse-icon-stamp');
  const iconHash = require('node:crypto').createHash('sha256').update(fs.readFileSync(icon)).digest('hex');
  try {
    if (fs.readFileSync(stamp, 'utf8') === iconHash) return; // already patched for this icon
  } catch {
    // no stamp yet — patch below
  }
  const backup = `${exe}.orig`;
  if (!fs.existsSync(backup)) fs.copyFileSync(exe, backup);
  execFileSync(
    rcedit,
    [exe, '--set-icon', icon, '--set-version-string', 'ProductName', 'Muse Manager', '--set-version-string', 'FileDescription', 'Muse Manager'],
    { stdio: 'inherit' },
  );
  fs.writeFileSync(stamp, iconHash);
  log('exe icon patched (Muse Manager).');
}

try {
  ensureExeIcon();
} catch (e) {
  log(`exe icon patch skipped (${e.message.split('\n')[0]}); launching anyway.`);
}

log('starting the app…');
const child = spawn('npx', ['electron', '.'], { cwd: root, stdio: 'inherit', shell: WIN });
child.on('exit', (code) => process.exit(code ?? 0));
