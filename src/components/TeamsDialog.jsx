import { useState } from 'react';
import Modal, { inputCls, btn } from './Modal.jsx';
import { COLORS, DOT, errMsg } from '../lib/ui.js';

function TeamRow({ team, slots, api, onError }) {
  const [name, setName] = useState(team.name);
  const members = new Set(team.slotIds);
  const save = (patch) => api.teams.update(team.id, patch).catch((e) => onError(errMsg(e)));
  const nextColor = COLORS[(COLORS.indexOf(team.color) + 1) % COLORS.length];

  return (
    <div className="rounded-lg border border-zinc-800 p-3">
      <div className="flex items-center gap-2">
        <button
          className={`h-4 w-4 shrink-0 rounded-full ${DOT[team.color]}`}
          title="Change color"
          onClick={() => save({ color: nextColor })}
        />
        <input
          className={`${inputCls} py-1`}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name.trim() && name !== team.name && save({ name })}
        />
        <button
          className={btn.danger}
          onClick={() => confirm(`Delete the ${team.name} team? The accounts stay.`) && api.teams.remove(team.id)}
        >
          Delete
        </button>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {slots.map((s) => {
          const on = members.has(s.id);
          return (
            <button
              key={s.id}
              onClick={() => save({ slotIds: on ? team.slotIds.filter((id) => id !== s.id) : [...team.slotIds, s.id] })}
              className={`flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs ${
                on ? 'border-violet-500/60 bg-violet-500/10 text-zinc-100' : 'border-zinc-800 text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <span className={`h-2 w-2 rounded-full ${DOT[s.color]}`} />
              {s.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function TeamsDialog({ teams, slots, api, onClose }) {
  const [newName, setNewName] = useState('');
  const [error, setError] = useState('');

  async function add(e) {
    e.preventDefault();
    if (!newName.trim()) return;
    try {
      await api.teams.create({ name: newName });
      setNewName('');
      setError('');
    } catch (err) {
      setError(errMsg(err));
    }
  }

  return (
    <Modal
      title="Teams"
      onClose={onClose}
      footer={
        <button className={`${btn.primary} ml-auto`} onClick={onClose}>
          Done
        </button>
      }
    >
      <p className="text-xs text-zinc-500">Group accounts so you can filter the dashboard and broadcast to a whole team. An account can be on several teams.</p>
      <div className="max-h-[55vh] space-y-2 overflow-y-auto">
        {teams.map((t) => (
          <TeamRow key={t.id} team={t} slots={slots} api={api} onError={setError} />
        ))}
        {teams.length === 0 && <p className="text-sm text-zinc-500">No teams yet — try "Builders" or "Writers".</p>}
      </div>
      <form onSubmit={add} className="flex gap-2">
        <input className={inputCls} value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New team name" />
        <button className={btn.outline} type="submit">
          Add
        </button>
      </form>
      {error && <p className="text-sm text-rose-400">{error}</p>}
    </Modal>
  );
}
