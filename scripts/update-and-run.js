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

log('starting the app…');
const child = spawn('npx', ['electron', '.'], { cwd: root, stdio: 'inherit', shell: WIN });
child.on('exit', (code) => process.exit(code ?? 0));
