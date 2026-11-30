import { useEffect, useState } from 'react';
import { ACTIVITY_LABEL, DOT, errMsg, timeAgo } from '../lib/ui.js';

const RANGES = { today: 'Today', '7d': 'Last 7 days', '30d': 'Last 30 days', all: 'All time' };
const sinceFor = (range) => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  if (range === 'today') return d.getTime();
  if (range === '7d') return d.getTime() - 6 * 86_400_000;
  if (range === '30d') return d.getTime() - 29 * 86_400_000;
  return 0;
};
const ctl = 'rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-300 focus:border-violet-500 focus:outline-none';

export default function ActivityPanel({ api, slots, slotsById, now, version, filter, onFilter }) {
  const [search, setSearch] = useState('');
  const [range, setRange] = useState('7d');
  const [items, setItems] = useState([]);
  const [note, setNote] = useState('');

  useEffect(() => {
    let alive = true;
    const t = setTimeout(
      () => api.activity.list({ slotId: filter, search, since: sinceFor(range), limit: 300 }).then((a) => alive && setItems(a)),
      search ? 200 : 0,
    );
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [api, filter, search, range, version]);

  async function exportCsv() {
    try {
      const path = await api.activity.exportCsv({ slotId: filter, search, since: sinceFor(range) });
      setNote(path ? `Saved to ${path}` : '');
    } catch (e) {
      setNote(errMsg(e));
    }
  }

  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/40">
      <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800 px-4 py-2">
        <h2 className="text-sm font-semibold text-zinc-300">Activity</h2>
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search…"
          className={`${ctl} ml-auto w-44`}
          aria-label="Search activity"
        />
        <select value={range} onChange={(e) => setRange(e.target.value)} className={ctl} aria-label="Time range">
          {Object.entries(RANGES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <select value={filter ?? ''} onChange={(e) => onFilter(e.target.value || null)} className={ctl} aria-label="Account">
          <option value="">All accounts</option>
          {slots.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <button className="rounded px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-800" onClick={exportCsv}>
          Export CSV
        </button>
      </div>
      {note && <p className="px-4 pt-2 text-xs text-zinc-500">{note}</p>}
      {items.length === 0 ? (
        <p className="px-4 py-3 text-sm text-zinc-500">Nothing {search ? 'matches' : 'in this period'}.</p>
      ) : (
        <ul className="max-h-80 divide-y divide-zinc-800/60 overflow-y-auto" data-testid="activity">
          {items.map((a) => {
            const s = slotsById[a.slotId];
            const showDetail =
              a.detail &&
              ['prompt_sent', 'prompt_failed', 'reply_received', 'pane_crashed', 'phone_action', 'trigger_failed', 'mention_blocked'].includes(a.kind);
            return (
              <li key={a.id} className="flex items-center gap-3 px-4 py-2 text-sm">
                <span className={`h-2 w-2 shrink-0 rounded-full ${s ? DOT[s.color] : 'bg-zinc-600'}`} />
                <span className="w-24 shrink-0 truncate font-medium">{s?.name ?? a.slotName ?? '—'}</span>
                <span className={`shrink-0 ${a.kind.includes('fail') || a.kind.includes('alert') ? 'text-rose-300' : 'text-zinc-300'}`}>
                  {ACTIVITY_LABEL[a.kind] ?? a.kind}
                </span>
                {showDetail && (
                  <span className="min-w-0 truncate text-zinc-500" title={a.detail}>
                    {a.detail}
                  </span>
                )}
                <span className="ml-auto shrink-0 text-xs text-zinc-500" title={new Date(a.at).toLocaleString()}>
                  {timeAgo(a.at, now)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
