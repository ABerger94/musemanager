// Static class maps so Tailwind can see every class it needs.
export const COLORS = ['violet', 'sky', 'emerald', 'amber', 'rose', 'fuchsia', 'teal', 'orange', 'lime', 'indigo'];

export const DOT = {
  violet: 'bg-violet-400',
  sky: 'bg-sky-400',
  emerald: 'bg-emerald-400',
  amber: 'bg-amber-400',
  rose: 'bg-rose-400',
  fuchsia: 'bg-fuchsia-400',
  teal: 'bg-teal-400',
  orange: 'bg-orange-400',
  lime: 'bg-lime-400',
  indigo: 'bg-indigo-400',
};

export const RING = {
  violet: 'border-t-violet-400',
  sky: 'border-t-sky-400',
  emerald: 'border-t-emerald-400',
  amber: 'border-t-amber-400',
  rose: 'border-t-rose-400',
  fuchsia: 'border-t-fuchsia-400',
  teal: 'border-t-teal-400',
  orange: 'border-t-orange-400',
  lime: 'border-t-lime-400',
  indigo: 'border-t-indigo-400',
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
  vpn_on: 'VPN on',
  pane_crashed: 'Page crashed (reloaded)',
  mic_allowed: 'Microphone allowed',
  reply_received: 'Replied',
  mention_blocked: 'Hand-off limit reached',
  trigger_failed: 'Trigger failed',
  phone_action: 'Phone',
  pane_slept: 'Pane put to sleep',
  signed_out_alert: 'Signed out unexpectedly',
  vpn_off: 'VPN off',
};

export const CHIP = {
  violet: 'bg-violet-500/15 text-violet-300',
  sky: 'bg-sky-500/15 text-sky-300',
  emerald: 'bg-emerald-500/15 text-emerald-300',
  amber: 'bg-amber-500/15 text-amber-300',
  rose: 'bg-rose-500/15 text-rose-300',
  fuchsia: 'bg-fuchsia-500/15 text-fuchsia-300',
  teal: 'bg-teal-500/15 text-teal-300',
  orange: 'bg-orange-500/15 text-orange-300',
  lime: 'bg-lime-500/15 text-lime-300',
  indigo: 'bg-indigo-500/15 text-indigo-300',
};

export const proxyHost = (url) => {
  try {
    const u = new URL(url);
    return u.port ? `${u.hostname}:${u.port}` : u.hostname;
  } catch {
    return url;
  }
};

// What each agent is doing right now (from the main-process monitor).
export const STATUS = {
  working: { label: 'Working', cls: 'bg-sky-500/15 text-sky-300', dot: 'bg-sky-400 animate-pulse' },
  ready: { label: 'Waiting for you', cls: 'bg-violet-500/20 text-violet-200', dot: 'bg-violet-400' },
  idle: { label: 'Signed in', cls: 'bg-emerald-500/15 text-emerald-300', dot: 'bg-emerald-400' },
  signed_out: { label: 'Not signed in', cls: 'bg-zinc-800 text-zinc-400', dot: 'bg-zinc-500' },
  error: { label: 'Send failed', cls: 'bg-rose-500/15 text-rose-300', dot: 'bg-rose-400' },
  asleep: { label: 'Asleep', cls: 'bg-zinc-800 text-zinc-400', dot: 'bg-zinc-600' },
};

export const statusOf = (slot) => STATUS[slot?.status?.state] ?? STATUS.idle;
