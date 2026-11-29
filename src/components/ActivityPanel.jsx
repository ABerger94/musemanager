import { ACTIVITY_LABEL, DOT, timeAgo } from '../lib/ui.js';

export default function ActivityPanel({ items, slotsById, now }) {
  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/40">
      <h2 className="border-b border-zinc-800 px-4 py-2 text-sm font-semibold text-zinc-300">Recent activity</h2>
      {items.length === 0 ? (
        <p className="px-4 py-3 text-sm text-zinc-500">Nothing yet.</p>
      ) : (
        <ul className="max-h-64 divide-y divide-zinc-800/60 overflow-y-auto">
          {items.map((a) => {
            const s = slotsById[a.slotId];
            return (
              <li key={a.id} className="flex items-center gap-3 px-4 py-2 text-sm">
                <span className={`h-2 w-2 shrink-0 rounded-full ${s ? DOT[s.color] : 'bg-zinc-600'}`} />
                <span className="w-24 shrink-0 truncate font-medium">{s?.name ?? '—'}</span>
                <span className="text-zinc-300">{ACTIVITY_LABEL[a.kind] ?? a.kind}</span>
                <span className="ml-auto shrink-0 text-xs text-zinc-500">{timeAgo(a.at, now)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
