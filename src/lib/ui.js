// Static class maps so Tailwind can see every class it needs.
export const COLORS = ['violet', 'sky', 'emerald', 'amber', 'rose', 'fuchsia', 'teal', 'orange', 'lime', 'indigo'];

export const DOT = {
  violet: 'bg-violet-400', sky: 'bg-sky-400', emerald: 'bg-emerald-400', amber: 'bg-amber-400', rose: 'bg-rose-400',
  fuchsia: 'bg-fuchsia-400', teal: 'bg-teal-400', orange: 'bg-orange-400', lime: 'bg-lime-400', indigo: 'bg-indigo-400',
};

export const RING = {
  violet: 'border-t-violet-400', sky: 'border-t-sky-400', emerald: 'border-t-emerald-400', amber: 'border-t-amber-400',
  rose: 'border-t-rose-400', fuchsia: 'border-t-fuchsia-400', teal: 'border-t-teal-400', orange: 'border-t-orange-400',
  lime: 'border-t-lime-400', indigo: 'border-t-indigo-400',
};

export function timeAgo(ts, now = Date.now()) {
  if (!ts) return 'never';
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(ts).toLocaleDateString();
}

// Electron wraps errors as "Error invoking remote method 'x': Error: msg"
export const errMsg = (e) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export const ACTIVITY_LABEL = {
  slot_created: 'Slot created',
  profile_opened: 'Opened Muse',
  profile_cleared: 'Profile cleared',
  signed_in: 'Signed in',
  signed_out: 'Signed out',
  pane_opened: 'Opened in pane',
  prompt_sent: 'Prompt sent',
  prompt_failed: 'Broadcast failed',
};
