import { useEffect, useRef, useState } from 'react';
import { DOT, errMsg } from '../lib/ui.js';
import { btn } from './Modal.jsx';

const isMac = navigator.platform.toLowerCase().includes('mac');

const RESULT_STYLE = {
  sent: 'bg-emerald-500/15 text-emerald-300',
  unconfirmed: 'bg-amber-500/15 text-amber-300',
  failed: 'bg-rose-500/15 text-rose-300',
  pending: 'bg-zinc-800 text-zinc-400',
};

export default function BroadcastBar({ slots, teams = [], visibleIds, api }) {
  const [prompt, setPrompt] = useState('');
  const [targets, setTargets] = useState(() => new Set(visibleIds));
  const [results, setResults] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Follow the visible panes until the user picks targets by hand.
  const touched = useRef(false);
  const visibleKey = visibleIds.join('|');
  useEffect(() => {
    if (!touched.current) setTargets(new Set(visibleIds));
  }, [visibleKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (next) => {
    touched.current = true;
    setTargets(next);
  };

  const toggle = (id) =>
    pick((t) => {
      const n = new Set(t);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });

  const chosen = slots.filter((s) => targets.has(s.id));

  async function send() {
    if (!prompt.trim() || !chosen.length || busy) return;
    setBusy(true);
    setError('');
    setResults(Object.fromEntries(chosen.map((s) => [s.id, { status: 'pending' }])));
    try {
      const res = await api.broadcast(
        prompt,
        chosen.map((s) => s.id),
      );
      setResults(Object.fromEntries(res.map((r) => [r.slotId, r])));
      if (res.every((r) => r.status === 'sent')) setPrompt('');
    } catch (e) {
      setError(errMsg(e));
      setResults(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shrink-0 rounded-lg border border-zinc-800 bg-zinc-900/70 p-3">
      <div data-testid="targets" className="mb-2 flex flex-wrap items-center gap-1.5 text-xs">
        <span className="mr-1 font-semibold uppercase tracking-wide text-zinc-500">Send to</span>
        {slots.map((s) => {
          const on = targets.has(s.id);
          const r = results?.[s.id];
          return (
            <button
              key={s.id}
              onClick={() => toggle(s.id)}
              title={r?.error || ''}
              className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 ${
                on ? 'border-violet-500/60 bg-violet-500/10 text-zinc-100' : 'border-zinc-800 text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <span className={`h-2 w-2 rounded-full ${DOT[s.color]}`} />
              {s.name}
              {r && <span className={`rounded px-1 ${RESULT_STYLE[r.status]}`}>{r.status === 'pending' ? '…' : r.status}</span>}
            </button>
          );
        })}
        <span className="ml-auto flex flex-wrap gap-1">
          {teams.map((t) => (
            <button
              key={t.id}
              className="flex items-center gap-1.5 rounded px-2 py-1 text-zinc-400 hover:bg-zinc-800"
              title={`Select everyone on ${t.name}`}
              onClick={() => pick(new Set(t.slotIds))}
            >
              <span className={`h-2 w-2 rounded-sm ${DOT[t.color]}`} />
              {t.name}
            </button>
          ))}
          {teams.length > 0 && <span className="mx-1 w-px self-stretch bg-zinc-800" />}
          <button className="rounded px-2 py-1 text-zinc-400 hover:bg-zinc-800" onClick={() => { touched.current = false; setTargets(new Set(visibleIds)); }}>
            Visible panes
          </button>
          <button
            className="rounded px-2 py-1 text-zinc-400 hover:bg-zinc-800"
            onClick={() => pick(new Set(slots.filter((s) => s.signedIn && !s.isBackup).map((s) => s.id)))}
          >
            All signed in
          </button>
          <button className="rounded px-2 py-1 text-zinc-400 hover:bg-zinc-800" onClick={() => pick(new Set())}>
            None
          </button>
        </span>
      </div>
      <div className="flex items-end gap-2">
        <textarea
          id="broadcast-input"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              send();
            }
          }}
          rows={2}
          placeholder={`Type one prompt for every selected account… (${isMac ? '⌘' : 'Ctrl'}+Enter to send)`}
          className="min-h-12 flex-1 resize-y rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-violet-500 focus:outline-none"
        />
        <button className={`${btn.primary} h-12 px-5`} onClick={send} disabled={busy || !prompt.trim() || !chosen.length}>
          {busy ? 'Sending…' : `Send to ${chosen.length}`}
        </button>
      </div>
      {error && <p className="mt-2 text-sm text-rose-400">{error}</p>}
      {results &&
        Object.entries(results)
          .filter(([, r]) => r.error)
          .map(([id, r]) => (
            <p key={id} className="mt-1 text-xs text-zinc-400">
              <b className="text-zinc-200">{slots.find((s) => s.id === id)?.name}:</b> {r.error}
            </p>
          ))}
    </div>
  );
}
