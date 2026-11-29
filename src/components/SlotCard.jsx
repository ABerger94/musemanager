import { useEffect, useState } from 'react';
import { CHIP, DOT, RING, proxyHost, timeAgo } from '../lib/ui.js';
import { btn } from './Modal.jsx';
import StatusChip from './StatusChip.jsx';

export default function SlotCard({ slot, teams = [], now, canOpen, onOpen, onPopOut, onSendRole, onStop, onEdit, onClear, onNotes, dragProps }) {
  const [notes, setNotes] = useState(slot.notes);
  useEffect(() => setNotes(slot.notes), [slot.notes]);

  return (
    <div
      {...dragProps}
      className={`group flex flex-col rounded-xl border border-zinc-800 border-t-4 bg-zinc-900/70 p-4 ${RING[slot.color]} ${
        dragProps?.['data-dragging'] ? 'opacity-40' : ''
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${DOT[slot.color]}`} />
            <h3 className="truncate text-lg font-semibold">{slot.name}</h3>
            {slot.isBackup && (
              <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-zinc-400">
                Backup
              </span>
            )}
          </div>
          <p className="mt-0.5 truncate text-sm text-zinc-400" title={slot.login}>
            {slot.login || <span className="italic text-zinc-600">no login set</span>}
          </p>
        </div>
        <span className="cursor-grab select-none text-zinc-700 opacity-0 group-hover:opacity-100" title="Drag to reorder">
          ⋮⋮
        </span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
        <StatusChip slot={slot} />
        {slot.profileOpen && <span className="rounded-full bg-violet-500/15 px-2 py-0.5 font-medium text-violet-300">Window open</span>}
        {slot.paneLive && (
          <span className="flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 font-medium text-sky-300">
            Running
            <button className="text-sky-400/70 hover:text-sky-200" title="Stop this account's pane to free memory" onClick={onStop}>
              ✕
            </button>
          </span>
        )}
        {slot.vpnEnabled && (
          <span className="rounded-full bg-teal-500/15 px-2 py-0.5 font-medium text-teal-300" title={`Routed through ${slot.vpnProxy}`}>
            VPN · {proxyHost(slot.vpnProxy)}
          </span>
        )}
        <span className="text-zinc-500">Active {timeAgo(slot.lastActiveAt, now)}</span>
        {slot.avatar ? (
          <img src={slot.avatar} alt="" title={slot.name} className="ml-auto h-11 w-11 shrink-0 rounded-full object-cover ring-1 ring-zinc-700" />
        ) : (
          <span
            title={slot.name}
            className={`ml-auto flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-base font-semibold text-zinc-950 ${DOT[slot.color]}`}
          >
            {(slot.name || '?').trim().charAt(0).toUpperCase()}
          </span>
        )}
      </div>
      {slot.role && (
        <div className="mt-2 flex items-center gap-1.5 text-xs text-zinc-400">
          <span className="min-w-0 flex-1 truncate" title={slot.role}>
            🎭 {slot.role}
          </span>
          <button className="shrink-0 rounded px-1.5 py-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200" onClick={onSendRole} disabled={!canOpen} title="Send this role to the agent now">
            Send role
          </button>
        </div>
      )}
      {teams.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {teams.map((t) => (
            <span key={t.id} className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${CHIP[t.color]}`}>
              {t.name}
            </span>
          ))}
        </div>
      )}

      <textarea
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        onBlur={() => notes !== slot.notes && onNotes(notes)}
        placeholder={slot.lastPrompt ? `Last prompt: ${slot.lastPrompt}` : 'What is this agent working on?'}
        rows={2}
        className="mt-3 w-full resize-none rounded-md border border-transparent bg-zinc-950/50 px-2 py-1.5 text-sm text-zinc-200 placeholder:text-zinc-600 hover:border-zinc-800 focus:border-violet-500 focus:outline-none"
      />

      {slot.status?.state === 'ready' && slot.status.lastReply && (
        <p className="mt-2 line-clamp-2 text-xs text-violet-200/80" title={slot.status.lastReply}>
          ↳ {slot.status.lastReply}
        </p>
      )}

      <div className="mt-3 flex items-center gap-1">
        <button
          className={btn.primary}
          onClick={onOpen}
          disabled={!canOpen}
          title={canOpen ? '' : 'Set the Muse URL in Settings first'}
        >
          {slot.signedIn ? 'Open' : 'Sign in'}
        </button>
        <button className={btn.ghost} onClick={onPopOut} disabled={!canOpen} title="Open in its own window">
          {slot.profileOpen ? 'Focus window' : 'Window'}
        </button>
        <button className={btn.ghost} onClick={onEdit}>
          Edit
        </button>
        <button className={`${btn.danger} ml-auto opacity-0 group-hover:opacity-100`} onClick={onClear} title="Wipe this profile's cookies and storage">
          Clear session
        </button>
      </div>
    </div>
  );
}
