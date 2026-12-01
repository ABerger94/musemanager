import { useMemo, useState } from 'react';
import { DOT, errMsg, timeAgo } from '../lib/ui.js';
import { btn, inputCls } from './Modal.jsx';
import MemoryMap from './MemoryMap.jsx';

// Shared project memory: app-local working memory agents read/write via the muse-memory CLI (pull
// model). Trusted agents write directly; untrusted callers (and MEM+ lines, when enabled) propose
// and are approved here. Tier 3 is blocked on every path. The team's second brain stays canonical.
const KINDS = ['fact', 'decision', 'open'];
export const KIND_LABEL = { fact: 'fact', decision: 'decision', open: 'open' };
export const KIND_CLS = {
  fact: 'bg-sky-500/15 text-sky-300',
  decision: 'bg-emerald-500/15 text-emerald-300',
  open: 'bg-amber-500/15 text-amber-300',
};

export default function MemoryView({ api, slots, settings, memory, memoryProposals }) {
  const byId = useMemo(() => Object.fromEntries(slots.map((s) => [s.id, s])), [slots]);
  const [draft, setDraft] = useState({ kind: 'fact', text: '' });
  const [editing, setEditing] = useState(null); // { id, text }
  const [dups, setDups] = useState({}); // proposalId -> matching active entry (collision to resolve)
  const [msg, setMsg] = useState('');
  const [history, setHistory] = useState(null); // { id, chain } — the supersede chain, expanded
  const [view, setView] = useState('list'); // 'list' | 'map' — the constellation view of the same entries

  const author = (slotId) => (slotId ? (byId[slotId]?.name ?? 'an agent') : 'you');
  const authorOf = (e) => e.authorLabel || author(e.slotId);

  const showHistory = async (id) => {
    if (history?.id === id) return setHistory(null);
    setHistory({ id, chain: await api.memory.history(id) });
  };
  const hardDelete = async (e) => {
    if (!confirm('Permanently delete this entry? Use this only to remove sensitive data that slipped in — it cannot be undone.')) return;
    setMsg('');
    await api.memory.hardDelete(e.id);
    setHistory(null);
  };

  const blockMsg = (r) => (r?.status === 'blocked' ? `Blocked — that looks like sensitive (${r.category}) data and can't go in shared memory.` : '');

  const add = async () => {
    const text = draft.text.trim();
    if (!text) return;
    setMsg('');
    try {
      await api.memory.add({ kind: draft.kind, text });
      setDraft({ kind: draft.kind, text: '' });
    } catch (e) {
      setMsg(errMsg(e));
    }
  };

  const decide = async (id, accept) => {
    setMsg('');
    const r = await api.memory.decide(id, accept);
    if (r?.status === 'duplicate') setDups((d) => ({ ...d, [id]: r.match }));
    else if (r?.status === 'blocked') setMsg(blockMsg(r));
  };
  const resolve = async (id, action, matchId) => {
    setMsg('');
    const r = await api.memory.resolveDuplicate(id, action, matchId);
    if (r?.status === 'blocked') setMsg(blockMsg(r));
    setDups((d) => {
      const n = { ...d };
      delete n[id];
      return n;
    });
  };

  const saveEdit = async () => {
    setMsg('');
    try {
      if (editing?.text.trim()) await api.memory.edit(editing.id, editing.text.trim());
      setEditing(null);
    } catch (e) {
      setMsg(errMsg(e));
    }
  };

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4" data-testid="memory">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-semibold">Shared memory {memory.length > 0 && <span className="text-violet-300">({memory.length})</span>}</h2>
        <span className="text-xs text-zinc-500">Working facts, decisions and open questions. Agents read it with {'{{memory}}'}.</span>
        <span className="ml-auto flex gap-1">
          <button
            className={`rounded px-2 py-1 text-xs ${view === 'list' ? 'bg-zinc-700 text-zinc-100' : 'bg-zinc-800/60 text-zinc-400 hover:text-zinc-200'}`}
            onClick={() => setView('list')}
          >
            List
          </button>
          <button
            className={`rounded px-2 py-1 text-xs ${view === 'map' ? 'bg-zinc-700 text-zinc-100' : 'bg-zinc-800/60 text-zinc-400 hover:text-zinc-200'}`}
            onClick={() => setView('map')}
          >
            Map
          </button>
        </span>
      </div>
      {settings && (
        <div className="mt-2 flex flex-col gap-2">
          <label className="flex items-center gap-2 text-sm text-zinc-300">
            <input
              type="checkbox"
              checked={settings.memoryInvite === true}
              onChange={(e) => api.settings.update({ memoryInvite: e.target.checked })}
              className="accent-violet-500"
            />
            Invite agents to record findings (MEM+: lines)
          </label>
          <label className="flex items-center gap-2 text-sm text-zinc-300">
            <input
              type="checkbox"
              checked={settings.memoryPointer !== false}
              onChange={(e) => api.settings.update({ memoryPointer: e.target.checked })}
              className="accent-violet-500"
            />
            Point agents at the memory (one line; they pull with the muse-memory tool)
          </label>
          <label className="flex items-center gap-2 text-sm text-zinc-300">
            <span>Also inject the digest:</span>
            <select
              className={`${inputCls} w-auto`}
              value={settings.memoryMode ?? 'off'}
              onChange={(e) => api.settings.update({ memoryMode: e.target.value })}
              aria-label="When to inject the memory digest"
            >
              <option value="off">Never (pull model — recommended)</option>
              <option value="new-chat">At the start of each new chat</option>
              <option value="always">With every message</option>
            </select>
          </label>
        </div>
      )}

      {/* Agent suggestions waiting for approval */}
      {memoryProposals.length > 0 && (
        <ul className="mt-3 space-y-1.5" data-testid="memory-proposals">
          {memoryProposals.map((p) => {
            const dup = dups[p.id];
            return (
              <li key={p.id} className="rounded-md border border-violet-500/30 bg-violet-500/5 px-3 py-2 text-sm">
                <div className="flex items-start gap-2">
                  <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${KIND_CLS[p.kind] ?? KIND_CLS.fact}`}>{KIND_LABEL[p.kind] ?? p.kind}</span>
                  <span className="min-w-0 flex-1">
                    {p.text}
                    <span className="block text-xs text-zinc-500">
                      suggested by {author(p.slotId)} · {timeAgo(p.at)}
                    </span>
                  </span>
                  {!dup && (
                    <>
                      <button className={btn.outline} onClick={() => decide(p.id, true)}>
                        Add
                      </button>
                      <button className={btn.ghost} onClick={() => decide(p.id, false)}>
                        Dismiss
                      </button>
                    </>
                  )}
                </div>
                {dup && (
                  <div className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-2 text-xs" data-testid="memory-duplicate">
                    <div className="text-amber-300">Looks close to an existing entry:</div>
                    <div className="mt-1 text-zinc-300">
                      “{dup.text}” — {author(dup.slotId)}
                    </div>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button className={btn.outline} onClick={() => resolve(p.id, 'replace', dup.id)}>
                        Replace old
                      </button>
                      <button className={btn.outline} onClick={() => resolve(p.id, 'keepBoth')}>
                        Keep both
                      </button>
                      <button className={btn.ghost} onClick={() => resolve(p.id, 'discard')}>
                        Discard new
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {/* Active entries */}
      {view === 'map' ? (
        <MemoryMap api={api} slots={slots} />
      ) : (
        <ul className="mt-3 space-y-1.5">
          {memory.map((e) => {
            const s = byId[e.slotId];
            const isEditing = editing?.id === e.id;
            return (
              <li key={e.id} className="flex items-start gap-2 rounded-md border border-zinc-800 px-3 py-2 text-sm">
                <span className={`mt-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium ${KIND_CLS[e.kind] ?? KIND_CLS.fact}`}>
                  {KIND_LABEL[e.kind] ?? e.kind}
                </span>
                <span className="min-w-0 flex-1">
                  {isEditing ? (
                    <input
                      className={inputCls}
                      value={editing.text}
                      autoFocus
                      maxLength={2000}
                      onChange={(ev) => setEditing({ id: e.id, text: ev.target.value })}
                      onKeyDown={(ev) => ev.key === 'Enter' && saveEdit()}
                      aria-label="Edit entry"
                    />
                  ) : (
                    <>
                      {e.pinned && (
                        <span className="mr-1 text-violet-300" title="Pinned">
                          📌
                        </span>
                      )}
                      {e.text}
                      <span className="block text-xs text-zinc-500">
                        <span className="inline-flex items-center gap-1">
                          <span className={`h-1.5 w-1.5 rounded-full ${s ? DOT[s.color] : 'bg-zinc-600'}`} />
                          {authorOf(e)}
                        </span>{' '}
                        · {timeAgo(e.at)}
                      </span>
                      {history?.id === e.id && (
                        <ul className="mt-1 space-y-0.5 border-l border-zinc-800 pl-2 text-xs text-zinc-500" data-testid="memory-history">
                          {history.chain.map((h) => (
                            <li key={h.id} className={h.status === 'active' ? 'text-zinc-300' : ''}>
                              {h.status === 'active' ? '• now: ' : h.status === 'superseded' ? '↳ was: ' : `(${h.status}) `}
                              {h.text} — {authorOf(h)}
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}
                </span>
                {isEditing ? (
                  <>
                    <button className={btn.outline} onClick={saveEdit}>
                      Save
                    </button>
                    <button className={btn.ghost} onClick={() => setEditing(null)}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <span className="flex gap-1">
                    <button
                      className="rounded px-1.5 py-0.5 text-xs hover:bg-zinc-800 hover:text-zinc-200"
                      onClick={() => api.memory.pin(e.id, !e.pinned)}
                      title={e.pinned ? 'Unpin' : 'Pin'}
                    >
                      {e.pinned ? 'Unpin' : 'Pin'}
                    </button>
                    <button
                      className="rounded px-1.5 py-0.5 text-xs hover:bg-zinc-800 hover:text-zinc-200"
                      onClick={() => setEditing({ id: e.id, text: e.text })}
                    >
                      Edit
                    </button>
                    <button
                      className="rounded px-1.5 py-0.5 text-xs hover:bg-zinc-800 hover:text-zinc-200"
                      onClick={() => showHistory(e.id)}
                      title="Show the supersede history"
                    >
                      History
                    </button>
                    <button
                      className="rounded px-1.5 py-0.5 text-xs hover:bg-zinc-800 hover:text-rose-300"
                      onClick={() => api.memory.archive(e.id)}
                      aria-label="Archive entry"
                    >
                      Archive
                    </button>
                    <button
                      className="rounded px-1.5 py-0.5 text-xs hover:bg-zinc-800 hover:text-rose-400"
                      onClick={() => hardDelete(e)}
                      aria-label="Delete entry"
                      title="Permanently delete (for removing sensitive data that slipped in)"
                    >
                      🗑
                    </button>
                  </span>
                )}
              </li>
            );
          })}
          {!memory.length && <li className="text-xs text-zinc-500">Nothing yet. Agents add with a MEM+: line, or add one below.</li>}
        </ul>
      )}

      {/* Add your own entry */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <select className={`${inputCls} w-auto`} value={draft.kind} onChange={(e) => setDraft((d) => ({ ...d, kind: e.target.value }))} aria-label="Entry kind">
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </select>
        <input
          className={`${inputCls} min-w-0 flex-1`}
          value={draft.text}
          maxLength={2000}
          placeholder="Add a fact, decision or open question…"
          onChange={(e) => setDraft((d) => ({ ...d, text: e.target.value }))}
          onKeyDown={(e) => e.key === 'Enter' && add()}
          aria-label="New memory entry"
        />
        <button className={btn.primary} onClick={add} disabled={!draft.text.trim()}>
          Add
        </button>
      </div>
      <p className="mt-2 text-xs text-zinc-500">
        App-local working memory for flows and panes. The team’s second brain stays canonical — where they disagree, FACTS wins.
      </p>
      {msg && <p className="mt-2 text-xs text-rose-300">{msg}</p>}
    </div>
  );
}
