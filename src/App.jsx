import { useCallback, useEffect, useMemo, useState } from 'react';
import SlotCard from './components/SlotCard.jsx';
import SlotEditor from './components/SlotEditor.jsx';
import SettingsDialog from './components/SettingsDialog.jsx';
import ActivityPanel from './components/ActivityPanel.jsx';
import PanesView from './components/PanesView.jsx';
import BroadcastBar from './components/BroadcastBar.jsx';
import { btn } from './components/Modal.jsx';
import { errMsg } from './lib/ui.js';

const api = window.muse;

const tabCls = (on) =>
  `rounded-md px-3 py-1.5 text-sm font-medium ${on ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'}`;

export default function App() {
  const [state, setState] = useState(null);
  const [activity, setActivity] = useState([]);
  const [tab, setTab] = useState('dashboard');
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

  // Docked panes draw above the page, so hide them while a dialog is open.
  const overlay = !!editing || showSettings;
  useEffect(() => {
    api.panes.hidden(overlay);
  }, [overlay]);

  const run = (fn) => async (...args) => {
    try {
      await fn(...args);
    } catch (e) {
      setToast(errMsg(e));
    }
  };

  const slots = state?.slots ?? [];
  const slotsById = useMemo(() => Object.fromEntries(slots.map((s) => [s.id, s])), [slots]);
  const panes = state?.settings.panes ?? { count: 2, slotIds: [] };
  const visibleIds = panes.slotIds.slice(0, panes.count).filter((id) => id && slotsById[id]);
  const active = slots.filter((s) => !s.isBackup);
  const backups = slots.filter((s) => s.isBackup);
  const signedIn = slots.filter((s) => s.signedIn).length;
  const defaultUrl = state?.settings.museUrl;

  const savePanes = run(async (next) => {
    setState((s) => ({ ...s, settings: { ...s.settings, panes: next } })); // instant, then persist
    await api.settings.update({ panes: next });
  });

  // "Open" on a card: show that account in a pane (reusing an empty pane, or growing the grid).
  function openInPane(slotId) {
    const ids = Array.from({ length: 4 }, (_, i) => panes.slotIds[i] ?? null);
    let count = panes.count;
    if (!ids.slice(0, count).includes(slotId)) {
      const existing = ids.indexOf(slotId);
      if (existing !== -1) ids[existing] = null;
      let at = ids.slice(0, count).indexOf(null);
      if (at === -1 && count < 4) at = count++;
      if (at === -1) at = count - 1;
      ids[at] = slotId;
    }
    savePanes({ count, slotIds: ids });
    setTab('panes');
  }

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
      onOpen={() => openInPane(slot.id)}
      onPopOut={run(() => api.profile.open(slot.id))}
      onStop={run(() => api.panes.unload(slot.id))}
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
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-zinc-900 px-6 py-3">
        <h1 className="text-lg font-bold tracking-tight">Muse Manager</h1>
        <nav className="flex gap-1">
          <button className={tabCls(tab === 'dashboard')} onClick={() => setTab('dashboard')}>
            Dashboard
          </button>
          <button className={tabCls(tab === 'panes')} onClick={() => setTab('panes')}>
            Panes
          </button>
        </nav>
        <div className="flex gap-2 text-xs">
          <span className="rounded-full bg-zinc-800 px-2.5 py-1 text-zinc-300">
            <b className="text-emerald-300">{signedIn}</b>/{slots.length} signed in
          </span>
          <span className="rounded-full bg-zinc-800 px-2.5 py-1 text-zinc-300">
            <b className="text-violet-300">{state.stats.sentToday}</b> sent today
          </span>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {tab === 'panes' ? (
            <div className="flex items-center gap-1 text-xs text-zinc-400">
              Layout
              {[1, 2, 3, 4].map((n) => (
                <button
                  key={n}
                  className={`h-7 w-7 rounded-md ${panes.count === n ? 'bg-violet-600 text-white' : 'hover:bg-zinc-800'}`}
                  onClick={() => savePanes({ ...panes, count: n })}
                >
                  {n}
                </button>
              ))}
            </div>
          ) : (
            <>
              <button className={btn.ghost} onClick={run(api.profile.refresh)} title="Re-check sign-in status for every slot">
                Refresh status
              </button>
              <button className={btn.primary} onClick={() => setEditing('new')}>
                + Add slot
              </button>
            </>
          )}
          <button className={btn.outline} onClick={() => setShowSettings(true)}>
            Settings
          </button>
        </div>
      </header>

      {tab === 'panes' ? (
        <main className="flex min-h-0 flex-1 flex-col gap-2 p-2">
          <PanesView panes={panes} slots={slots} onChange={savePanes} api={api} active={tab === 'panes'} />
          <BroadcastBar slots={slots} visibleIds={visibleIds} api={api} />
        </main>
      ) : (
        <main className="flex-1 overflow-y-auto">
          <div className="mx-auto flex max-w-7xl flex-col gap-6 p-6">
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
          </div>
        </main>
      )}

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
        <div className="fixed left-1/2 top-3 z-50 -translate-x-1/2 rounded-lg bg-rose-600 px-4 py-2 text-sm text-white shadow-lg">{toast}</div>
      )}
    </div>
  );
}
