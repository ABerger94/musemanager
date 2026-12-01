import { useCallback, useEffect, useMemo, useState } from 'react';
import SlotCard from './components/SlotCard.jsx';
import SlotEditor from './components/SlotEditor.jsx';
import SettingsDialog from './components/SettingsDialog.jsx';
import ActivityPanel from './components/ActivityPanel.jsx';
import PanesView from './components/PanesView.jsx';
import BroadcastBar from './components/BroadcastBar.jsx';
import TeamsDialog from './components/TeamsDialog.jsx';
import StatsStrip from './components/StatsStrip.jsx';
import RepliesView from './components/RepliesView.jsx';
import SendsChart from './components/SendsChart.jsx';
import LockScreen from './components/LockScreen.jsx';
import FlowsView from './components/FlowsView.jsx';
import BriefView from './components/BriefView.jsx';
import MemoryView from './components/MemoryView.jsx';
import BoardView from './components/BoardView.jsx';
import CaptureCheck from './components/CaptureCheck.jsx';
import { btn } from './components/Modal.jsx';
import { DOT, errMsg } from './lib/ui.js';

const api = window.muse;

const tabCls = (on) => `rounded-md px-3 py-1.5 text-sm font-medium ${on ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'}`;

export default function App() {
  const [state, setState] = useState(null);
  const [tab, setTab] = useState('dashboard');
  const [editing, setEditing] = useState(null); // slot | 'new' | null
  const [showSettings, setShowSettings] = useState(false);
  const [showTeams, setShowTeams] = useState(false);
  const [teamFilter, setTeamFilter] = useState(null);
  const [activityFilter, setActivityFilter] = useState(null);
  const [selectedBroadcast, setSelectedBroadcast] = useState(null);
  // The broadcast box's message and attachments (kept here so they survive switching tabs)
  const [composer, setComposer] = useState({ prompt: '', files: [], focus: 0 });
  const applyPrompt = (text) => setComposer((c) => ({ ...c, prompt: text, focus: c.focus + 1 }));
  const attachToComposer = (files) =>
    setComposer((c) => {
      const have = new Set(c.files.map((f) => f.path));
      return { ...c, files: [...c.files, ...files.filter((f) => !have.has(f.path))].slice(0, 20), focus: c.focus + 1 };
    });
  const [focusRun, setFocusRun] = useState(null); // run to show in the Flows tab
  const [checking, setChecking] = useState(null); // account whose capture is being checked
  const [version, setVersion] = useState(0); // bumps on every change so lists refetch
  const [toast, setToast] = useState('');
  const [now, setNow] = useState(Date.now());
  const [dragId, setDragId] = useState(null);

  const [lockState, setLockState] = useState(null);
  const [update, setUpdate] = useState(null);
  useEffect(() => api.updates.onChange(setUpdate), []);

  const load = useCallback(async () => {
    try {
      setState(await api.getState());
      setVersion((v) => v + 1);
    } catch (e) {
      if (!/Locked/.test(String(e?.message))) throw e;
    }
  }, []);

  useEffect(() => {
    api.lock.state().then(setLockState);
    return api.lock.onChange((st) => {
      setLockState(st);
      if (st.locked) {
        setEditing(null);
        setShowSettings(false);
        setShowTeams(false);
      }
    });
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

  // Menu shortcuts (Ctrl/⌘+Shift+D, P, B, N, R and Ctrl/⌘+,)
  useEffect(
    () =>
      api.onMenu((action) => {
        if (action === 'add-slot') setEditing('new');
        else if (action === 'settings') setShowSettings(true);
        else if (action === 'tab:dashboard') setTab('dashboard');
        else if (action === 'tab:panes') setTab('panes');
        else if (action === 'refresh') api.profile.refresh();
        else if (action === 'lock') api.lock.state().then((st) => (st.enabled ? api.lock.now() : setShowSettings(true)));
        else if (action === 'tab:replies') setTab('replies');
        else if (action === 'tab:flows') setTab('flows');
        else if (action.startsWith('broadcast:')) {
          setSelectedBroadcast(Number(action.slice(10)));
          setTab('replies');
        } else if (action === 'broadcast') {
          setTab('panes');
          setTimeout(() => document.getElementById('broadcast-input')?.focus(), 50);
        }
      }),
    [],
  );

  // Docked panes draw above the page, so hide them while a dialog is open.
  const overlay = !!editing || showSettings || showTeams || !!checking;
  useEffect(() => {
    api.panes.hidden(overlay).catch(() => {}); // refused while locked, which is fine
  }, [overlay]);

  const run =
    (fn) =>
    async (...args) => {
      try {
        await fn(...args);
      } catch (e) {
        setToast(errMsg(e));
      }
    };

  const slots = state?.slots ?? [];
  const teams = state?.teams ?? [];
  const teamsBySlot = useMemo(() => {
    const m = {};
    for (const t of teams) for (const id of t.slotIds) (m[id] ??= []).push(t);
    return m;
  }, [teams]);
  const shownTeam = teams.find((t) => t.id === teamFilter);
  const inFilter = (s) => !shownTeam || shownTeam.slotIds.includes(s.id);
  const slotsById = useMemo(() => Object.fromEntries(slots.map((s) => [s.id, s])), [slots]);
  const panes = state?.settings.panes ?? { count: 2, slotIds: [] };
  const visibleIds = panes.slotIds.slice(0, panes.count).filter((id) => id && slotsById[id]);
  const active = slots.filter((s) => !s.isBackup && inFilter(s));
  const backups = slots.filter((s) => s.isBackup && inFilter(s));
  const signedIn = slots.filter((s) => s.signedIn).length;
  const defaultUrl = state?.settings.museUrl;

  const savePanes = run(async (next) => {
    setState((s) => ({ ...s, settings: { ...s.settings, panes: next } })); // instant, then persist
    await api.settings.update({ panes: next });
  });

  // "Open" on a card: show that account in a pane (reusing an empty pane, or growing the grid).
  function openInPane(slotId) {
    const ids = Array.from({ length: 9 }, (_, i) => panes.slotIds[i] ?? null);
    let count = panes.count;
    if (!ids.slice(0, count).includes(slotId)) {
      const existing = ids.indexOf(slotId);
      if (existing !== -1) ids[existing] = null;
      let at = ids.slice(0, count).indexOf(null);
      if (at === -1 && count < 9) {
        // Grow to the next layout size
        at = count;
        count = [1, 2, 3, 4, 6, 9].find((n) => n > count);
      }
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
      teams={teamsBySlot[slot.id]}
      now={now}
      canOpen={!!(slot.museUrl || defaultUrl)}
      onOpen={() => openInPane(slot.id)}
      onPopOut={run(() => api.profile.open(slot.id))}
      onSendRole={run(() => api.slots.sendRole(slot.id))}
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

  if (lockState?.locked) return <LockScreen api={api} lockState={lockState} onUnlocked={() => api.lock.state().then(setLockState).then(load)} />;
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
          <button className={tabCls(tab === 'flows')} onClick={() => setTab('flows')}>
            Flows
            {state.activeRuns.some((r) => r.pending) && (
              <span className="ml-1.5 inline-block h-2 w-2 rounded-full bg-amber-400" title="A flow is waiting for your OK" />
            )}
          </button>
          <button className={tabCls(tab === 'brief')} onClick={() => setTab('brief')}>
            Brief
            {state.proposals.length > 0 && (
              <span className="ml-1.5 rounded-full bg-violet-500/30 px-1.5 text-[10px] text-violet-200">{state.proposals.length}</span>
            )}
          </button>
          <button className={tabCls(tab === 'memory')} onClick={() => setTab('memory')}>
            Memory
            {state.memoryProposals.length > 0 && (
              <span className="ml-1.5 rounded-full bg-violet-500/30 px-1.5 text-[10px] text-violet-200">{state.memoryProposals.length}</span>
            )}
          </button>
          <button className={tabCls(tab === 'board')} onClick={() => setTab('board')}>
            Board
          </button>
          <button className={tabCls(tab === 'replies')} onClick={() => setTab('replies')}>
            Replies
            {slots.some((s) => s.status?.state === 'ready') && (
              <span className="ml-1.5 inline-block h-2 w-2 rounded-full bg-violet-400" title="New replies waiting" />
            )}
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
          {update?.status === 'ready' && (
            <button className={btn.primary} onClick={() => api.updates.install()} title={`Version ${update.version} is downloaded`}>
              Restart to update
            </button>
          )}
          {tab === 'panes' ? (
            <div className="flex items-center gap-1 text-xs text-zinc-400">
              Layout
              {[1, 2, 3, 4, 6, 9].map((n) => (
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

      {tab === 'flows' ? (
        <main className="flex min-h-0 flex-1 flex-col">
          <FlowsView
            api={api}
            slots={slots}
            flows={state.flows}
            triggers={state.triggers}
            activeRuns={state.activeRuns}
            version={version}
            initialRun={focusRun}
            onUseText={(text) => {
              applyPrompt(text);
              setTab('panes');
            }}
          />
        </main>
      ) : tab === 'brief' ? (
        <main className="flex min-h-0 flex-1 flex-col">
          <BriefView
            api={api}
            slots={slots}
            settings={state.settings}
            proposals={state.proposals}
            sharedFiles={state.sharedFiles}
            onAttach={(files) => {
              attachToComposer(files);
              setTab('panes');
            }}
          />
        </main>
      ) : tab === 'memory' ? (
        <main className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            <MemoryView api={api} slots={slots} settings={state.settings} memory={state.memory} memoryProposals={state.memoryProposals} />
          </div>
        </main>
      ) : tab === 'board' ? (
        <main className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            <BoardView api={api} slots={slots} />
          </div>
        </main>
      ) : tab === 'replies' ? (
        <main className="flex min-h-0 flex-1 flex-col">
          <RepliesView
            api={api}
            slots={slots}
            version={version}
            now={now}
            selectedId={selectedBroadcast}
            onSelect={setSelectedBroadcast}
            onUsePrompt={(text) => {
              applyPrompt(text);
              setTab('panes');
            }}
            onOpenPane={openInPane}
            onOpenRun={(id) => {
              setFocusRun(id);
              setTab('flows');
            }}
            onResend={async (text, ids) => {
              const { broadcastId } = await api.broadcast(text, ids);
              setSelectedBroadcast(broadcastId);
            }}
          />
        </main>
      ) : tab === 'panes' ? (
        <main className="flex min-h-0 flex-1 flex-col gap-2 p-2">
          <PanesView panes={panes} slots={slots} onChange={savePanes} api={api} active={tab === 'panes'} onCheck={setChecking} />
          <BroadcastBar
            slots={slots}
            teams={teams}
            templates={state.templates}
            composer={composer}
            setComposer={setComposer}
            onCompare={(id) => {
              setSelectedBroadcast(id);
              setTab('replies');
            }}
            visibleIds={visibleIds}
            api={api}
          />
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

            <StatsStrip slots={slots} stats={state.stats} now={now} selected={activityFilter} onSelect={setActivityFilter} />
            <SendsChart counts={state.stats.dailySends} />

            <div className="flex flex-wrap items-center gap-1.5 text-sm">
              <button
                className={`rounded-full px-3 py-1 ${!shownTeam ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'}`}
                onClick={() => setTeamFilter(null)}
              >
                All accounts
              </button>
              {teams.map((t) => (
                <button
                  key={t.id}
                  onClick={() => setTeamFilter(t.id === teamFilter ? null : t.id)}
                  className={`flex items-center gap-1.5 rounded-full px-3 py-1 ${
                    t.id === teamFilter ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <span className={`h-2 w-2 rounded-sm ${DOT[t.color]}`} />
                  {t.name}
                  <span className="text-xs text-zinc-500">{t.slotIds.length}</span>
                </button>
              ))}
              <button className={`${btn.ghost} ml-auto`} onClick={() => setShowTeams(true)}>
                {teams.length ? 'Manage teams' : '+ Create a team'}
              </button>
            </div>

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

            <ActivityPanel api={api} version={version} slots={slots} slotsById={slotsById} now={now} filter={activityFilter} onFilter={setActivityFilter} />
          </div>
        </main>
      )}

      {editing && (
        <SlotEditor
          slot={editing === 'new' ? null : editing}
          teams={teams}
          api={api}
          onClose={() => setEditing(null)}
          onSave={async ({ teamIds, vpnEnabled, vpnProxy, ...fields }) => {
            // fields includes role
            const slotBefore = editing === 'new' ? null : editing;
            const saved = slotBefore ? await api.slots.update(slotBefore.id, fields) : await api.slots.create(fields);
            // From here on it exists: a later error leaves the dialog editing it, so saving again won't duplicate it.
            if (!slotBefore) setEditing(saved);
            await api.slots.setTeams(saved.id, teamIds);
            if (vpnEnabled || vpnProxy || slotBefore?.vpnEnabled || slotBefore?.vpnProxy) {
              await api.slots.setNetwork(saved.id, { enabled: vpnEnabled, proxy: vpnProxy });
            }
          }}
          onDelete={run(async () => {
            await api.slots.remove(editing.id);
            setEditing(null);
          })}
        />
      )}
      {checking && <CaptureCheck api={api} slot={slotsById[checking.id] ?? checking} onClose={() => setChecking(null)} />}
      {showTeams && <TeamsDialog teams={teams} slots={slots} api={api} onClose={() => setShowTeams(false)} />}
      {showSettings && <SettingsDialog settings={state.settings} onSave={api.settings.update} onClose={() => setShowSettings(false)} />}

      {toast && <div className="fixed left-1/2 top-3 z-50 -translate-x-1/2 rounded-lg bg-rose-600 px-4 py-2 text-sm text-white shadow-lg">{toast}</div>}
    </div>
  );
}
