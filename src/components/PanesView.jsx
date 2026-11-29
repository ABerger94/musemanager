import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { DOT } from '../lib/ui.js';
import StatusChip from './StatusChip.jsx';

const GRID = {
  1: 'grid-cols-1',
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-2 grid-rows-2',
  6: 'grid-cols-3 grid-rows-2',
  9: 'grid-cols-3 grid-rows-3',
};

const iconBtn = 'rounded px-1.5 py-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100';

export default function PanesView({ panes, slots, onChange, api, active, onCheck }) {
  const bodies = useRef([]);
  const container = useRef(null);
  const slotsById = Object.fromEntries(slots.map((s) => [s.id, s]));
  // Full-size focus on one pane (index into the grid), without changing the saved layout.
  const [focused, setFocused] = useState(null);
  const grid = panes.slotIds.slice(0, panes.count);
  const focusValid = focused !== null && grid[focused];
  const visible = focusValid ? grid.map((id, i) => (i === focused ? id : null)) : grid;
  const shown = focusValid ? [focused] : grid.map((_, i) => i);
  useEffect(() => setFocused(null), [panes.count]);

  // Tell main where each pane's rectangle is, so it can dock that account's view on top.
  const report = useCallback(() => {
    if (!active) return api.panes.layout([]).catch(() => {});
    const layout = shown.map((i) => {
      const slotId = visible[i];
      const el = bodies.current[i];
      if (!slotId || !el) return null;
      const r = el.getBoundingClientRect();
      return { slotId, bounds: { x: r.left, y: r.top, width: r.width, height: r.height } };
    });
    api.panes.layout(layout.filter(Boolean)).catch(() => {});
  }, [active, visible.join('|'), shown.join('|'), api]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    report();
  }, [report]);

  useEffect(() => {
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(report);
    };
    const ro = new ResizeObserver(schedule);
    if (container.current) ro.observe(container.current);
    window.addEventListener('resize', schedule);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', schedule);
      cancelAnimationFrame(frame);
    };
  }, [report]);

  useEffect(() => () => api.panes.layout([]).catch(() => {}), [api]);

  const setPane = (i, slotId) => {
    const slotIds = [...panes.slotIds];
    // An account can only sit in one pane: swap if it's already shown elsewhere.
    const existing = slotIds.indexOf(slotId);
    if (slotId && existing !== -1 && existing !== i) slotIds[existing] = slotIds[i] ?? null;
    slotIds[i] = slotId || null;
    onChange({ ...panes, slotIds });
  };

  return (
    <div ref={container} className={`grid min-h-0 flex-1 gap-2 ${focusValid ? GRID[1] : GRID[panes.count]}`}>
      {shown.map((i) => {
        const slotId = visible[i];
        const slot = slotsById[slotId];
        return (
          <div key={i} className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/50">
            <div className="flex items-center gap-1 border-b border-zinc-800 px-2 py-1 text-sm">
              {slot && <span className={`h-2 w-2 shrink-0 rounded-full ${DOT[slot.color]}`} />}
              <select
                value={slotId ?? ''}
                onChange={(e) => setPane(i, e.target.value)}
                className="min-w-0 max-w-40 truncate rounded bg-transparent px-1 py-0.5 font-medium text-zinc-100 hover:bg-zinc-800 focus:outline-none"
              >
                <option value="">Choose account…</option>
                {slots.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                    {s.isBackup ? ' (backup)' : ''}
                  </option>
                ))}
              </select>
              {slot && <StatusChip slot={slot} className="shrink-0" />}
              {slot?.audible && !slot.muted && (
                <span className="flex items-center gap-1 text-xs text-emerald-300" title="Playing audio">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                  playing
                </span>
              )}
              {slot && (
                <div className="ml-auto flex shrink-0 items-center text-xs">
                  <button
                    className={`${iconBtn} ${slot.muted ? 'text-rose-300' : ''}`}
                    title={slot.muted ? 'Unmute this account' : 'Mute this account'}
                    aria-label={slot.muted ? 'Unmute' : 'Mute'}
                    aria-pressed={slot.muted}
                    onClick={() => api.panes.mute(slot.id, !slot.muted)}
                  >
                    {slot.muted ? '🔇' : '🔊'}
                  </button>
                  <button className={iconBtn} title="Check capture: what the app sees on this page" aria-label="Check capture" onClick={() => onCheck(slot)}>
                    🔍
                  </button>
                  <button className={iconBtn} title="Back" aria-label="Back" onClick={() => api.panes.back(slot.id)}>
                    ←
                  </button>
                  <button className={iconBtn} title="Reload" aria-label="Reload" onClick={() => api.panes.reload(slot.id)}>
                    ↻
                  </button>
                  <button className={iconBtn} title="Go to Muse home" aria-label="Go to Muse home" onClick={() => api.panes.home(slot.id)}>
                    ⌂
                  </button>
                  {panes.count > 1 && (
                    <button
                      className={`${iconBtn} ${focusValid ? 'text-violet-300' : ''}`}
                      title={focusValid ? 'Back to the grid' : 'Full size'}
                      aria-label={focusValid ? 'Back to the grid' : 'Full size'}
                      onClick={() => setFocused(focusValid ? null : i)}
                    >
                      {focusValid ? '⤡' : '⤢'}
                    </button>
                  )}
                  <button
                    className={iconBtn}
                    title="Pop out into its own window"
                    aria-label="Pop out into its own window"
                    onClick={() => api.profile.open(slot.id)}
                  >
                    ⧉
                  </button>
                  <button
                    className={iconBtn}
                    title="Remove from this pane (keeps running)"
                    aria-label="Remove from this pane (keeps running)"
                    onClick={() => setPane(i, null)}
                  >
                    ✕
                  </button>
                </div>
              )}
            </div>
            <div ref={(el) => (bodies.current[i] = el)} className="relative min-h-0 flex-1">
              <div className="absolute inset-0 flex items-center justify-center text-sm text-zinc-600">
                {slot ? (slot.status?.state === 'asleep' ? 'Waking up…' : 'Loading…') : 'Pick an account above'}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
