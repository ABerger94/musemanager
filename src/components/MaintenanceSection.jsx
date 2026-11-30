import { useEffect, useState } from 'react';
import { btn } from './Modal.jsx';
import { errMsg } from '../lib/ui.js';

const STATUS_TEXT = {
  idle: '',
  checking: 'Checking…',
  none: "You're up to date.",
  available: 'Version {v} is out. Download it from the releases page.',
  downloading: 'Downloading version {v}… {p}',
  ready: 'Version {v} is ready. Restart to install.',
  error: "Couldn't check: {e}",
  unsupported: '{e}',
};

// Updates + backup/restore, inside Settings.
export default function MaintenanceSection({ api, autoUpdate, onAutoUpdate }) {
  const [up, setUp] = useState(null);
  const [gu, setGu] = useState(null);
  const [msg, setMsg] = useState('');
  const [guMsg, setGuMsg] = useState('');

  useEffect(() => {
    api.updates.state().then(setUp);
    return api.updates.onChange(setUp);
  }, [api]);

  useEffect(() => {
    api.gitupdate.state().then(setGu);
    return api.gitupdate.onChange(setGu);
  }, [api]);

  const text = up
    ? (STATUS_TEXT[up.status] ?? '')
        .replace('{v}', up.version ?? '')
        .replace('{p}', up.percent != null ? `${up.percent}%` : '')
        .replace('{e}', up.error ?? '')
    : '';

  const run = (fn) => async () => {
    try {
      setMsg('');
      const r = await fn();
      if (r?.restored != null) setMsg(`Restored ${r.restored} accounts${r.removed ? `, removed ${r.removed}` : ''}.`);
      else if (typeof r === 'string') setMsg(`Saved to ${r}`);
    } catch (e) {
      setMsg(errMsg(e));
    }
  };

  return (
    <>
      <details className="rounded-md border border-zinc-800 px-3 py-2">
        <summary className="cursor-pointer text-sm text-zinc-300">Updates {up && <span className="text-zinc-500">· version {up.version}</span>}</summary>
        <div className="mt-3 space-y-2 text-sm">
          <label className="flex items-center gap-2 text-zinc-200">
            <input type="checkbox" checked={autoUpdate} onChange={(e) => onAutoUpdate(e.target.checked)} className="accent-violet-500" />
            Check for updates automatically
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={btn.outline} onClick={() => api.updates.check().then(setUp)}>
              Check now
            </button>
            {up?.status === 'ready' && (
              <button type="button" className={btn.primary} onClick={() => api.updates.install()}>
                Restart &amp; update
              </button>
            )}
            {up?.status === 'available' && (
              <button type="button" className={btn.ghost} onClick={() => api.updates.openReleases()}>
                Open releases page
              </button>
            )}
          </div>
          {text && <p className="text-xs text-zinc-400">{text}</p>}
          {up && !up.canInstall && up.status !== 'unsupported' && (
            <p className="text-xs text-zinc-500">This copy can't update itself (portable or macOS build), so it only tells you when a new version is out.</p>
          )}
          {gu && gu.status !== 'not-a-checkout' && gu.status !== 'error' && (
            <div className="border-t border-zinc-800 pt-2">
              <p className="text-zinc-200">Source checkout</p>
              {gu.status === 'behind' ? (
                <>
                  <p className="text-xs text-zinc-400">
                    This checkout is {gu.behind} commit{gu.behind === 1 ? '' : 's'} behind GitHub.
                  </p>
                  <button
                    type="button"
                    className={btn.primary}
                    onClick={async () => {
                      try {
                        setGuMsg('');
                        await api.gitupdate.apply();
                      } catch (e) {
                        setGuMsg(errMsg(e));
                      }
                    }}
                  >
                    Pull &amp; restart
                  </button>
                </>
              ) : (
                <p className="text-xs text-zinc-400">{gu.status === 'checking' ? 'Checking GitHub…' : "You're up to date."}</p>
              )}
              {guMsg && <p className="text-xs text-zinc-400">{guMsg}</p>}
            </div>
          )}
        </div>
      </details>
      <details className="rounded-md border border-zinc-800 px-3 py-2">
        <summary className="cursor-pointer text-sm text-zinc-300">Backup &amp; restore</summary>
        <div className="mt-3 space-y-2">
          <p className="text-xs text-zinc-500">
            Saves your accounts, teams, notes, templates, settings and broadcast history to a file. Sign-ins, the app PIN and proxy passwords are never
            included, so on a new computer you sign in to each account once.
          </p>
          <div className="flex gap-2">
            <button type="button" className={btn.outline} onClick={run(() => api.backup.exportFile())}>
              Save a backup…
            </button>
            <button type="button" className={btn.ghost} onClick={run(() => api.backup.importFile())}>
              Restore from backup…
            </button>
          </div>
          {msg && <p className="text-xs text-zinc-400">{msg}</p>}
        </div>
      </details>
    </>
  );
}
