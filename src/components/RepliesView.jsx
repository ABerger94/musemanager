import { useEffect, useMemo, useState } from 'react';
import { DOT, errMsg, timeAgo } from '../lib/ui.js';
import { btn } from './Modal.jsx';

const TARGET = {
  pending: ['Queued', 'bg-zinc-800 text-zinc-400'],
  sent: ['Waiting for reply', 'bg-sky-500/15 text-sky-300'],
  unconfirmed: ['Maybe sent', 'bg-amber-500/15 text-amber-300'],
  replying: ['Replying…', 'bg-sky-500/15 text-sky-300'],
  replied: ['Replied', 'bg-emerald-500/15 text-emerald-300'],
  no_reply: ['No reply found', 'bg-amber-500/15 text-amber-300'],
  failed: ['Failed', 'bg-rose-500/15 text-rose-300'],
};

export default function RepliesView({ api, slots, version, selectedId, onSelect, onUsePrompt, onOpenPane, onResend, now }) {
  const [search, setSearch] = useState('');
  const [list, setList] = useState([]);
  const [copied, setCopied] = useState(null);
  const [error, setError] = useState('');
  const slotsById = useMemo(() => Object.fromEntries(slots.map((s) => [s.id, s])), [slots]);
  const backups = slots.filter((s) => s.isBackup);

  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => api.broadcasts.list({ search, limit: 100 }).then((l) => alive && setList(l)), search ? 200 : 0);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [api, search, version]);

  const current = list.find((b) => b.id === selectedId) ?? (selectedId == null ? list[0] : null);

  // Looking at the replies clears "waiting for you" on those accounts.
  useEffect(() => {
    if (current) api.seen(current.targets.filter((t) => t.status === 'replied').map((t) => t.slotId));
  }, [api, current?.id, current?.targets.map((t) => t.status).join()]); // eslint-disable-line react-hooks/exhaustive-deps

  async function copy(text, key) {
    await navigator.clipboard.writeText(text);
    setCopied(key);
    setTimeout(() => setCopied(null), 1200);
  }

  const run = (fn) => async () => {
    try {
      setError('');
      await fn();
    } catch (e) {
      setError(errMsg(e));
    }
  };

  return (
    <div className="flex min-h-0 flex-1 gap-3 p-3">
      <aside className="flex w-72 shrink-0 flex-col rounded-xl border border-zinc-800 bg-zinc-900/40">
        <div className="flex items-center gap-1 px-2 pt-2">
          <span className="flex-1 text-xs font-medium uppercase tracking-wide text-zinc-500">Broadcasts</span>
          <button className="rounded px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-800" onClick={run(() => api.broadcasts.exportCsv({ search }))}>
            Export CSV
          </button>
        </div>
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search prompts and replies…"
          className="m-2 rounded-md border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-sm placeholder:text-zinc-600 focus:border-violet-500 focus:outline-none"
        />
        <ul className="min-h-0 flex-1 overflow-y-auto" data-testid="broadcast-list">
          {list.map((b) => {
            const replied = b.targets.filter((t) => t.status === 'replied').length;
            const on = current?.id === b.id;
            return (
              <li key={b.id}>
                <button
                  onClick={() => onSelect(b.id)}
                  className={`block w-full border-t border-zinc-800/60 px-3 py-2 text-left ${on ? 'bg-violet-500/10' : 'hover:bg-zinc-900'}`}
                >
                  <span className="line-clamp-2 text-sm text-zinc-200">{b.prompt}</span>
                  <span className="mt-1 flex items-center gap-2 text-xs text-zinc-500">
                    <span className="flex -space-x-0.5">
                      {b.targets.map((t) => (
                        <span key={t.slotId} className={`h-2 w-2 rounded-full ring-1 ring-zinc-900 ${DOT[slotsById[t.slotId]?.color] ?? 'bg-zinc-600'}`} />
                      ))}
                    </span>
                    {replied}/{b.targets.length} replied · {timeAgo(b.createdAt, now)}
                  </span>
                </button>
              </li>
            );
          })}
          {list.length === 0 && <li className="px-3 py-4 text-sm text-zinc-500">{search ? 'No matches.' : 'Broadcasts you send show up here.'}</li>}
        </ul>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto">
        {!current ? (
          <div className="flex flex-1 items-center justify-center text-sm text-zinc-500">Pick a broadcast to compare its replies.</div>
        ) : (
          <>
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
              <div className="flex items-start gap-3">
                <p className="min-w-0 flex-1 whitespace-pre-wrap text-sm text-zinc-100">{current.prompt}</p>
                <div className="flex shrink-0 gap-1">
                  <button className={btn.ghost} onClick={() => onUsePrompt(current.prompt)}>
                    Edit &amp; resend
                  </button>
                  <button className={btn.outline} onClick={run(() => onResend(current.prompt, current.targets.map((t) => t.slotId)))}>
                    Resend
                  </button>
                  <button className={btn.danger} onClick={run(() => api.broadcasts.remove(current.id).then(() => onSelect(null)))}>
                    Delete
                  </button>
                </div>
              </div>
              {current.attachments?.length > 0 && (
                <ul className="mt-2 flex flex-wrap gap-1.5" title="Files aren't kept after sending; attach them again to resend">
                  {current.attachments.map((f, i) => (
                    <li key={i} className="rounded-md border border-zinc-700 bg-zinc-950 px-2 py-0.5 text-xs text-zinc-300">
                      📎 {f.name}
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-2 text-xs text-zinc-500">{new Date(current.createdAt).toLocaleString()}</p>
              {error && <p className="mt-2 text-sm text-rose-400">{error}</p>}
            </div>

            <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-3" data-testid="compare">
              {current.targets.map((t) => {
                const s = slotsById[t.slotId];
                const [label, cls] = TARGET[t.status] ?? [t.status, 'bg-zinc-800 text-zinc-400'];
                return (
                  <article key={t.slotId} className="flex min-h-48 flex-col rounded-xl border border-zinc-800 bg-zinc-900/60" data-slot={s?.name}>
                    <header className="flex items-center gap-2 border-b border-zinc-800 px-3 py-2">
                      <span className={`h-2 w-2 rounded-full ${DOT[s?.color] ?? 'bg-zinc-600'}`} />
                      <span className="font-medium">{s?.name ?? 'Deleted account'}</span>
                      <span className={`ml-auto rounded-full px-2 py-0.5 text-xs ${cls}`} title={t.error}>
                        {label}
                      </span>
                    </header>
                    {t.error && t.status !== 'failed' && (
                      <p className="border-b border-zinc-800/60 bg-amber-500/5 px-3 py-1.5 text-xs text-amber-200/80">{t.error}</p>
                    )}
                    {t.sentPrompt && t.sentPrompt !== current.prompt && (
                      <p className="border-b border-zinc-800/60 px-3 py-1.5 text-xs text-zinc-500" title="This account's version of the prompt">
                        ↳ {t.sentPrompt}
                      </p>
                    )}
                    <div className="max-h-96 min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap px-3 py-2 text-sm text-zinc-200" data-testid="reply">
                      {t.reply || <span className="text-zinc-600">{t.error || (t.status === 'failed' ? 'Not sent.' : 'No reply yet.')}</span>}
                    </div>
                    <footer className="flex flex-wrap gap-1 border-t border-zinc-800 px-2 py-1.5">
                      {t.reply && (
                        <>
                          <button className={btn.ghost} onClick={() => copy(t.reply, t.slotId)}>
                            {copied === t.slotId ? 'Copied' : 'Copy'}
                          </button>
                          <button className={btn.ghost} onClick={() => onUsePrompt(t.reply)} title="Put this reply in the broadcast box">
                            Use as prompt
                          </button>
                        </>
                      )}
                      {s && (
                        <button className={btn.ghost} onClick={() => onOpenPane(s.id)}>
                          Open pane
                        </button>
                      )}
                      {t.status === 'failed' && backups.length > 0 && (
                        <button
                          className={`${btn.outline} ml-auto`}
                          onClick={run(() => onResend(t.sentPrompt || current.prompt, [backups.find((b) => b.signedIn)?.id ?? backups[0].id]))}
                          title="Send this account's prompt to your backup slot"
                        >
                          Send to backup
                        </button>
                      )}
                    </footer>
                  </article>
                );
              })}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
