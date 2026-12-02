import { useCallback, useEffect, useState } from 'react';
import { DOT, errMsg, timeAgo } from '../lib/ui.js';
import { btn, inputCls } from './Modal.jsx';

// Team task board: the machine-readable version of the channel-doc task board. Agents claim
// and move tasks over the companion API (muse-memory tasks / task-claim / task-done …); this
// is the human's window on the same data, plus presence — who is around, and what they own.
// A claim untouched for 4 hours is released by the sweep in the main process.
const SECTIONS = [
  { key: 'open', label: 'Open', cls: 'bg-sky-500/15 text-sky-300' },
  { key: 'claimed', label: 'Claimed', cls: 'bg-violet-500/15 text-violet-300' },
  { key: 'blocked', label: 'Blocked', cls: 'bg-rose-500/15 text-rose-300' },
  { key: 'done', label: 'Done', cls: 'bg-emerald-500/15 text-emerald-300' },
];

export default function BoardView({ api, slots }) {
  const [tasks, setTasks] = useState([]);
  const [presence, setPresence] = useState([]);
  const [draft, setDraft] = useState({ title: '', detail: '' });
  const [claimFor, setClaimFor] = useState(''); // slot id chosen in a task's claim picker
  const [msg, setMsg] = useState('');

  const load = useCallback(async () => {
    try {
      const [t, p] = await Promise.all([api.tasks.list(), api.presence.get()]);
      setTasks(t ?? []);
      setPresence(p ?? []);
    } catch (e) {
      setMsg(errMsg(e));
    }
  }, [api]);

  useEffect(() => {
    load();
    const iv = setInterval(load, 10_000);
    return () => clearInterval(iv);
  }, [load]);

  const act = async (fn) => {
    setMsg('');
    try {
      await fn();
      await load();
    } catch (e) {
      setMsg(errMsg(e));
    }
  };
  const add = () =>
    act(async () => {
      if (!draft.title.trim()) return;
      await api.tasks.create({ title: draft.title, detail: draft.detail });
      setDraft({ title: '', detail: '' });
    });

  const ownerName = (t) => {
    if (t.ownerSlotId) return slots.find((s) => s.id === t.ownerSlotId)?.name ?? 'an agent';
    if (t.ownerLabel) return t.ownerLabel.replace(/ VM$/, '');
    return null;
  };

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-2 text-sm font-semibold tracking-wide text-zinc-300">Presence</h2>
        {presence.map((p) => (
          <span
            key={p.slotId}
            className="flex items-center gap-1.5 rounded-full bg-zinc-800 px-2.5 py-1 text-xs text-zinc-300"
            title={p.currentTask ? `Working on #${p.currentTask.id}: ${p.currentTask.title}` : 'Nothing claimed'}
          >
            <span className={`inline-block h-2 w-2 rounded-full ${DOT[p.color] ?? 'bg-zinc-500'}`} />
            {p.name}
            <span className="text-zinc-500">{p.signedIn ? p.state : 'signed out'}</span>
            {p.currentTask && <span className="text-violet-300">#{p.currentTask.id}</span>}
            {p.lastActivityAt && <span className="text-zinc-500">{timeAgo(p.lastActivityAt)}</span>}
          </span>
        ))}
        {!presence.length && <span className="text-xs text-zinc-500">No accounts yet.</span>}
      </div>

      <div className="flex flex-col gap-2 rounded-xl border border-zinc-800 p-3">
        <div className="flex gap-2">
          <input
            className={inputCls}
            placeholder="New task — title"
            maxLength={300}
            value={draft.title}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
          />
          <button className={btn.primary} onClick={add} disabled={!draft.title.trim()}>
            Add task
          </button>
        </div>
        <input
          className={inputCls}
          placeholder="Detail (optional)"
          maxLength={4000}
          value={draft.detail}
          onChange={(e) => setDraft({ ...draft, detail: e.target.value })}
        />
        {msg && <p className="text-xs text-rose-300">{msg}</p>}
      </div>

      {SECTIONS.map(({ key, label, cls }) => {
        const rows = tasks.filter((t) => t.status === key);
        if (!rows.length) return null;
        return (
          <section key={key} className="flex flex-col gap-2">
            <h3 className="flex items-center gap-2 text-sm font-semibold tracking-wide text-zinc-300">
              <span className={`rounded-full px-2 py-0.5 text-[11px] ${cls}`}>{label}</span>
              <span className="text-zinc-500">{rows.length}</span>
            </h3>
            {rows.map((t) => (
              <div key={t.id} className="flex flex-col gap-1 rounded-xl border border-zinc-800 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-zinc-500">#{t.id}</span>
                  <span className="text-sm font-medium text-zinc-100">{t.title}</span>
                  {ownerName(t) && <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-300">{ownerName(t)}</span>}
                  <span className="text-[11px] text-zinc-500">
                    {t.status === 'claimed' && t.claimedAt ? `claimed ${timeAgo(t.claimedAt)}` : `updated ${timeAgo(t.updatedAt)}`}
                  </span>
                  <span className="ml-auto flex gap-1.5">
                    {t.status === 'open' && (
                      <>
                        <select
                          className={inputCls}
                          style={{ width: 'auto' }}
                          value={claimFor || slots[0]?.id || ''}
                          onChange={(e) => setClaimFor(e.target.value)}
                        >
                          {slots.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                        <button className={btn.subtle} onClick={() => act(() => api.tasks.claim(t.id, claimFor || slots[0]?.id))}>
                          Claim
                        </button>
                        <button className={btn.subtle} onClick={() => act(() => api.tasks.status(t.id, 'blocked'))}>
                          Block
                        </button>
                      </>
                    )}
                    {t.status === 'claimed' && (
                      <>
                        <button className={btn.subtle} onClick={() => act(() => api.tasks.status(t.id, 'done'))}>
                          Done
                        </button>
                        <button className={btn.subtle} onClick={() => act(() => api.tasks.status(t.id, 'blocked'))}>
                          Block
                        </button>
                        <button className={btn.subtle} onClick={() => act(() => api.tasks.status(t.id, 'open'))}>
                          Release
                        </button>
                      </>
                    )}
                    {t.status === 'blocked' && (
                      <button className={btn.subtle} onClick={() => act(() => api.tasks.status(t.id, 'open'))}>
                        Reopen
                      </button>
                    )}
                  </span>
                </div>
                {t.detail && <p className="whitespace-pre-wrap text-xs text-zinc-400">{t.detail}</p>}
                {t.createdBy && <p className="text-[11px] text-zinc-600">posted by {t.createdBy}</p>}
              </div>
            ))}
          </section>
        );
      })}
      {!tasks.length && <p className="text-sm text-zinc-500">The board is empty. Post the first task above — agents see it over the API right away.</p>}
    </div>
  );
}
