import { useEffect, useMemo, useState } from 'react';
import { DOT, errMsg, timeAgo } from '../lib/ui.js';
import Clip from './Clip.jsx';
import { btn } from './Modal.jsx';
import { similarity, labelled } from '../lib/text.js';

const TARGET = {
  pending: ['Queued', 'bg-zinc-800 text-zinc-400'],
  sent: ['Waiting for reply', 'bg-sky-500/15 text-sky-300'],
  unconfirmed: ['Maybe sent', 'bg-amber-500/15 text-amber-300'],
  replying: ['Replying…', 'bg-sky-500/15 text-sky-300'],
  replied: ['Replied', 'bg-emerald-500/15 text-emerald-300'],
  no_reply: ['No reply found', 'bg-amber-500/15 text-amber-300'],
  failed: ['Failed', 'bg-rose-500/15 text-rose-300'],
};

export default function RepliesView({ api, slots, version, selectedId, onSelect, onUsePrompt, onOpenPane, onResend, onOpenRun, now }) {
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
  const [judge, setJudge] = useState('');

  // How much each reply agrees with the others (shared wording), to spot the odd one out.
  const agreement = useMemo(() => {
    const done = (current?.targets ?? []).filter((t) => t.reply);
    if (done.length < 2) return null;
    const per = Object.fromEntries(
      done.map((t) => [t.slotId, done.filter((o) => o !== t).reduce((n, o) => n + similarity(t.reply, o.reply), 0) / (done.length - 1)]),
    );
    const avg = Object.values(per).reduce((a, b) => a + b, 0) / done.length;
    const odd = done.length >= 3 ? Object.entries(per).sort((a, b) => a[1] - b[1])[0] : null;
    return { per, avg, odd: odd && odd[1] < avg * 0.7 ? odd[0] : null };
  }, [current?.id, current?.targets.map((t) => t.reply?.length ?? 0).join()]); // eslint-disable-line react-hooks/exhaustive-deps

  async function askJudge() {
    const replies = current.targets.filter((t) => t.reply).map((t) => ({ name: slotsById[t.slotId]?.name ?? '?', text: t.reply }));
    const runId = await api.runs.start({
      flow: {
        name: `Judge: ${current.prompt.slice(0, 40)}`,
        steps: [
          {
            type: 'ask',
            agents: [judge],
            prompt: `Here are several answers to: "{{input}}"\n\n${labelled(replies)}\n\nSay which is best and why, note where they disagree, then write one improved answer that combines their strongest parts.`,
          },
        ],
        options: { approval: 'auto', maxMessages: 1 },
      },
      input: current.prompt,
    });
    onOpenRun(runId);
  }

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
                  <button
                    className={btn.outline}
                    onClick={run(() =>
                      onResend(
                        current.prompt,
                        current.targets.map((t) => t.slotId),
                      ),
                    )}
                  >
                    Resend
                  </button>
                  <button className={btn.danger} onClick={run(() => api.broadcasts.remove(current.id).then(() => onSelect(null)))}>
                    Delete
                  </button>
                </div>
              </div>
              {agreement && (
                <div className="mt-3 flex flex-wrap items-center gap-2 text-xs" data-testid="agreement">
                  <span className="text-zinc-400">
                    Agreement: <b className="text-zinc-200">{agreement.avg >= 0.45 ? 'high' : agreement.avg >= 0.2 ? 'mixed' : 'low'}</b> (
                    {Math.round(agreement.avg * 100)}% shared wording)
                  </span>
                  {agreement.odd && <span className="text-amber-300">· {slotsById[agreement.odd]?.name} stands out</span>}
                  <span className="ml-auto flex items-center gap-1">
                    <select
                      value={judge}
                      onChange={(e) => setJudge(e.target.value)}
                      className="rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-zinc-300"
                      aria-label="Judge"
                    >
                      <option value="">Judge…</option>
                      {slots.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                    <button className={btn.outline} disabled={!judge} onClick={run(askJudge)}>
                      Ask a judge
                    </button>
                  </span>
                </div>
              )}
              {current.runId && (
                <button className="mt-2 text-xs text-violet-300 hover:underline" onClick={() => onOpenRun(current.runId)}>
                  Part of a flow run →
                </button>
              )}
              {current.attachments?.length > 0 && (
                <ul className="mt-2 flex flex-wrap gap-1.5" title="Files aren't kept after sending; attach them again to resend">
                  {current.attachments.map((f, i) => (
                    <li key={i} className="rounded-md border border-zinc-700 bg-zinc-950 px-2 py-0.5 text-xs text-zinc-300">
                      <Clip /> {f.name}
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
                      {agreement?.per[t.slotId] != null && (
                        <span
                          className={`ml-auto text-[11px] ${agreement.odd === t.slotId ? 'text-amber-300' : 'text-zinc-500'}`}
                          title="How much this reply shares wording with the others"
                        >
                          {Math.round(agreement.per[t.slotId] * 100)}% alike
                        </span>
                      )}
                      <span className={`${agreement?.per[t.slotId] != null ? '' : 'ml-auto'} rounded-full px-2 py-0.5 text-xs ${cls}`} title={t.error}>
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
                          <button
                            className={btn.ghost}
                            onClick={run(() =>
                              api.shared
                                .saveText({ name: `${s?.name ?? 'reply'}-reply`, text: t.reply, source: s?.name ?? '' })
                                .then(() => setCopied(`shelf-${t.slotId}`)),
                            )}
                            title="Save as a file on the shared shelf (Brief tab), to send to other agents"
                          >
                            {copied === `shelf-${t.slotId}` ? 'On the shelf' : 'Save to shelf'}
                          </button>
                        </>
                      )}
                      {s && (
                        <button className={btn.ghost} onClick={() => onOpenPane(s.id)}>
                          Open pane
                        </button>
                      )}
                      {s && t.status !== 'failed' && t.status !== 'pending' && (
                        <button
                          className={btn.ghost}
                          title="Read this reply again from what the pane shows now (if it was captured wrong)"
                          onClick={run(() => api.broadcasts.reread(current.id, t.slotId))}
                        >
                          Re-read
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
