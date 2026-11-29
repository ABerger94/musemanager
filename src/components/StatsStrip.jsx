import { DOT, timeAgo } from '../lib/ui.js';

function Tile({ label, value, of, tone }) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 px-4 py-3">
      <div className="text-xs font-medium uppercase tracking-wide text-zinc-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">
        <span className={tone}>{value}</span>
        {of !== undefined && <span className="text-base text-zinc-500">/{of}</span>}
      </div>
    </div>
  );
}

export default function StatsStrip({ slots, stats, now, selected, onSelect }) {
  const signedIn = slots.filter((s) => s.signedIn).length;
  const running = slots.filter((s) => s.paneLive || s.profileOpen).length;
  const vpn = slots.filter((s) => s.vpnEnabled).length;

  return (
    <section className="space-y-3">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Tile label="Online" value={signedIn} of={slots.length} tone="text-emerald-300" />
        <Tile label="Running" value={running} />
        <Tile label="Sent today" value={stats.sentToday} tone="text-violet-300" />
        <Tile label="Failed today" value={stats.failedToday} tone={stats.failedToday ? 'text-rose-300' : ''} />
        <Tile label="On VPN" value={vpn} of={slots.length} />
      </div>
      <div className="overflow-x-auto rounded-xl border border-zinc-800">
        <table className="w-full text-sm">
          <thead className="text-left text-xs uppercase tracking-wide text-zinc-500">
            <tr className="border-b border-zinc-800">
              <th className="px-4 py-2 font-medium">Account</th>
              <th className="px-4 py-2 text-right font-medium">Sent today</th>
              <th className="px-4 py-2 text-right font-medium">Failed</th>
              <th className="px-4 py-2 font-medium">Status</th>
              <th className="px-4 py-2 font-medium">Last active</th>
            </tr>
          </thead>
          <tbody>
            {slots.map((s) => {
              const c = stats.perSlotToday[s.id] ?? {};
              const on = selected === s.id;
              return (
                <tr
                  key={s.id}
                  onClick={() => onSelect(on ? null : s.id)}
                  className={`cursor-pointer border-b border-zinc-800/60 last:border-0 ${on ? 'bg-violet-500/10' : 'hover:bg-zinc-900'}`}
                  title="Show this account's activity log"
                >
                  <td className="px-4 py-2">
                    <span className="flex items-center gap-2 font-medium">
                      <span className={`h-2 w-2 rounded-full ${DOT[s.color]}`} />
                      {s.name}
                    </span>
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums">{c.prompt_sent ?? 0}</td>
                  <td className={`px-4 py-2 text-right tabular-nums ${c.prompt_failed ? 'text-rose-300' : 'text-zinc-500'}`}>
                    {c.prompt_failed ?? 0}
                  </td>
                  <td className="px-4 py-2 text-zinc-400">
                    {s.signedIn ? 'Signed in' : 'Signed out'}
                    {s.vpnEnabled && ' · VPN'}
                  </td>
                  <td className="px-4 py-2 text-zinc-400">{timeAgo(s.lastActiveAt, now)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
