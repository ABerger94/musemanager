// Keep-current for a git-checkout install. The release updater (updater.cjs)
// only works in packaged builds, so a checkout — how this app is often run —
// silently drifts behind origin/main and merged fixes never arrive. This
// checks the checkout on launch and every 6 hours, says so in Activity (once
// per newly seen head), and offers a one-click pull + relaunch in Settings.
// It never pulls on its own, and stays silent when the directory isn't a
// checkout or git fails.
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function defaultGit(dir, args) {
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', dir, ...args], { timeout: 60_000, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(String(stdout).trim())));
  });
}

function createGitUpdate({ dir, db, onState = () => {}, git = defaultGit, relaunch = () => {} }) {
  let state = { status: 'idle' }; // idle | checking | current | behind | error | not-a-checkout
  const set = (s) => {
    state = { ...s, at: Date.now() };
    onState(state);
  };

  const isCheckout = () => {
    try {
      return fs.existsSync(path.join(dir, '.git'));
    } catch {
      return false;
    }
  };

  async function check() {
    if (!isCheckout()) {
      set({ status: 'not-a-checkout' });
      return state;
    }
    set({ status: 'checking' });
    try {
      await git(dir, ['fetch', '--quiet', 'origin']);
      const head = await git(dir, ['rev-parse', 'HEAD']);
      const remote = await git(dir, ['rev-parse', 'origin/main']);
      if (head === remote) {
        set({ status: 'current', head });
      } else {
        const behind = Number(await git(dir, ['rev-list', '--count', 'HEAD..origin/main'])) || 0;
        set({ status: 'behind', head, remote, behind });
        // Announce each new remote head once, not on every 6-hour check.
        if (db.getSetting('gitUpdateNotifiedSha') !== remote) {
          db.setSetting('gitUpdateNotifiedSha', remote);
          db.logActivity(
            null,
            'update_available',
            `This checkout is ${behind} commit${behind === 1 ? '' : 's'} behind GitHub. Settings → Maintenance can pull the update.`,
          );
        }
      }
    } catch (e) {
      // Offline, no remote, git missing: record it for Settings, tell no one.
      set({ status: 'error', error: String(e?.message || e).split('\n')[0] });
    }
    return state;
  }

  // Pull (fast-forward only — a diverged checkout is a human's problem) and
  // relaunch. Errors propagate so the click that asked for it can show them.
  async function apply() {
    if (!isCheckout()) return state;
    await git(dir, ['pull', '--ff-only']);
    relaunch();
    return state;
  }

  function start() {
    setTimeout(() => check().catch(() => {}), 20_000);
    setInterval(() => check().catch(() => {}), 6 * 3600_000);
  }

  return { start, check, apply, state: () => ({ ...state }) };
}

module.exports = { createGitUpdate };
