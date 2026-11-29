import { useCallback, useEffect, useMemo, useState } from 'react';
import SlotCard from './components/SlotCard.jsx';
import SlotEditor from './components/SlotEditor.jsx';
import SettingsDialog from './components/SettingsDialog.jsx';
import ActivityPanel from './components/ActivityPanel.jsx';
import { btn } from './components/Modal.jsx';
import { errMsg } from './lib/ui.js';

const api = window.muse;

export default function App() {
  const [state, setState] = useState(null);
  const [activity, setActivity] = useState([]);
  const [editing, setEditing] = useState(null); // slot | 'new' | null
  const [showSettings, setShowSettings] = useState(false);
  const [toast, setToast] = useState('');
  const [now, setNow] = useState(Date.now());
  const [dragId, setDragId] = useState(null);

  const load = useCallback(async () => {
    const [s, a] = await Promise.all([api.getState(), api.activity.list({ limit: 40 })]);
    setState(s);
    setActivity(a);
  }, []);

  useEffect(() => {
    load();
    const off = api.onChanged(load);
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      off();
      clearInterval(t);
    };
  }, [load]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const run = (fn) => async (...args) => {
    try {
      await fn(...args);
    } catch (e) {
      setToast(errMsg(e));
    }
  };

  const slots = state?.slots ?? [];
  const slotsById = useMemo(() => Object.fromEntries(slots.map((s) => [s.id, s])), [slots]);
  const active = slots.filter((s) => !s.isBackup);
  const backups = slots.filter((s) => s.isBackup);
  const signedIn = slots.filter((s) => s.signedIn).length;
  const open = slots.filter((s) => s.profileOpen).length;
  const defaultUrl = state?.settings.museUrl;

  function dropOn(targetId) {
    if (!dragId || dragId === targetId) return;
    const ids = slots.map((s) => s.id).filter((id) => id !== dragId);
    ids.splice(ids.indexOf(targetId), 0, dragId);
    setDragId(null);
    run(api.slots.reorder)(ids);
  }

  const renderCard = (slot) => (
    <SlotCard
      key={slot.id}
      slot={slot}
      now={now}
      canOpen={!!(slot.museUrl || defaultUrl)}
      onOpen={run(() => api.profile.open(slot.id))}
      onEdit={() => setEditing(slot)}
      onNotes={run((notes) => api.slots.update(slot.id, { notes }))}
      onClear={run(async () => {
        if (confirm(`Clear ${slot.name}'s session? You'll need to sign in to that account again.`)) await api.profile.clear(slot.id);
      })}
      dragProps={{
        draggable: true,
        'data-dragging': dragId === slot.id || undefined,
        onDragStart: () => setDragId(slot.id),
        onDragEnd: () => setDragId(null),
        onDragOver: (e) => e.preventDefault(),
        onDrop: () => dropOn(slot.id),
      }}
    />
  );

  if (!state) return <div className="p-8 text-zinc-500">Loading…</div>;

  return (
    <div className="mx-auto flex min-h-full max-w-7xl flex-col gap-6 p-6">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-bold tracking-tight">Muse Manager</h1>
        <div className="flex gap-2 text-xs">
          <span className="rounded-full bg-zinc-800 px-2.5 py-1 text-zinc-300">
            <b className="text-emerald-300">{signedIn}</b>/{slots.length} signed in
          </span>
          <span className="rounded-full bg-zinc-800 px-2.5 py-1 text-zinc-300">
            <b className="text-violet-300">{open}</b> open
          </span>
        </div>
        <div className="ml-auto flex gap-2">
          <button className={btn.ghost} onClick={run(api.profile.refresh)} title="Re-check sign-in status for every slot">
            Refresh status
          </button>
          <button className={btn.outline} onClick={() => setShowSettings(true)}>
            Settings
          </button>
          <button className={btn.primary} onClick={() => setEditing('new')}>
            + Add slot
          </button>
        </div>
      </header>

      {!defaultUrl && (
        <div className="flex items-center gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
          Set your Muse URL so each slot knows where to open.
          <button className={`${btn.outline} ml-auto border-amber-500/40`} onClick={() => setShowSettings(true)}>
            Open Settings
          </button>
        </div>
      )}

      <section className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
        {active.map(renderCard)}
        <button
          onClick={() => setEditing('new')}
          className="flex min-h-40 items-center justify-center rounded-xl border-2 border-dashed border-zinc-800 text-sm text-zinc-500 hover:border-zinc-700 hover:text-zinc-300"
        >
          + Add slot
        </button>
      </section>

      {backups.length > 0 && (
        <section>
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-zinc-500">Backup</h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">{backups.map(renderCard)}</div>
        </section>
      )}

      <ActivityPanel items={activity} slotsById={slotsById} now={now} />

      {editing && (
        <SlotEditor
          slot={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSave={(form) => (editing === 'new' ? api.slots.create(form) : api.slots.update(editing.id, form))}
          onDelete={run(async () => {
            await api.slots.remove(editing.id);
            setEditing(null);
          })}
        />
      )}
      {showSettings && <SettingsDialog settings={state.settings} onSave={api.settings.update} onClose={() => setShowSettings(false)} />}

      {toast && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 rounded-lg bg-rose-600 px-4 py-2 text-sm text-white shadow-lg">{toast}</div>
      )}
    </div>
  );
}
