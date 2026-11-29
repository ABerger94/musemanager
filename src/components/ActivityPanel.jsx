import { ACTIVITY_LABEL, DOT, timeAgo } from '../lib/ui.js';

export default function ActivityPanel({ items, slots, slotsById, now, filter, onFilter }) {
  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/40">
      <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-2">
        <h2 className="text-sm font-semibold text-zinc-300">Activity</h2>
        <select
          value={filter ?? ''}
          onChange={(e) => onFilter(e.target.value || null)}
          className="ml-auto rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-300 focus:outline-none"
        >
          <option value="">All accounts</option>
          {slots.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </div>
      {items.length === 0 ? (
        <p className="px-4 py-3 text-sm text-zinc-500">Nothing yet.</p>
      ) : (
        <ul className="max-h-80 divide-y divide-zinc-800/60 overflow-y-auto">
          {items.map((a) => {
            const s = slotsById[a.slotId];
            return (
              <li key={a.id} className="flex items-center gap-3 px-4 py-2 text-sm">
                <span className={`h-2 w-2 shrink-0 rounded-full ${s ? DOT[s.color] : 'bg-zinc-600'}`} />
                <span className="w-24 shrink-0 truncate font-medium">{s?.name ?? '—'}</span>
                <span className={`shrink-0 ${a.kind === 'prompt_failed' ? 'text-rose-300' : 'text-zinc-300'}`}>
                  {ACTIVITY_LABEL[a.kind] ?? a.kind}
                </span>
                {a.detail && (a.kind === 'prompt_sent' || a.kind === 'prompt_failed') && (
                  <span className="min-w-0 truncate text-zinc-500" title={a.detail}>
                    {a.detail}
                  </span>
                )}
                <span className="ml-auto shrink-0 text-xs text-zinc-500">{timeAgo(a.at, now)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
