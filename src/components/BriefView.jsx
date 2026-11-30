import { useEffect, useMemo, useState } from 'react';
import { DOT, errMsg, timeAgo } from '../lib/ui.js';
import { btn, inputCls } from './Modal.jsx';

// The shared context every agent can work from: a project brief, suggestions agents made for it,
// and a shelf of files (saved replies) you can send to any agent.
export default function BriefView({ api, slots, settings, proposals, sharedFiles, onAttach, children }) {
  const [brief, setBrief] = useState(settings.brief);
  const [saved, setSaved] = useState(true);
  const [msg, setMsg] = useState('');
  const byId = useMemo(() => Object.fromEntries(slots.map((s) => [s.id, s])), [slots]);
  useEffect(() => {
    if (saved) setBrief(settings.brief);
  }, [settings.brief]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    await api.settings.update({ brief });
    setSaved(true);
    setMsg('Brief saved.');
  };

  return (
    <div className="flex min-h-0 flex-1 gap-3 overflow-y-auto p-3">
      <section className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold">Project brief</h2>
            <span className="text-xs text-zinc-500">Goals, decisions, names, facts every agent should work from.</span>
          </div>
          <textarea
            className={`${inputCls} mt-3 min-h-64 resize-y font-mono text-xs`}
            value={brief}
            onChange={(e) => {
              setBrief(e.target.value);
              setSaved(false);
            }}
            placeholder={'Product: …\nAudience: …\nTone: friendly, no jargon\nDecided: launch on March 3'}
            aria-label="Project brief"
          />
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <button className={btn.primary} onClick={save} disabled={saved}>
              {saved ? 'Saved' : 'Save brief'}
            </button>
            <label className="flex items-center gap-2 text-sm text-zinc-300">
              <input
                type="checkbox"
                checked={settings.briefInvite}
                onChange={(e) => api.settings.update({ briefInvite: e.target.checked })}
                className="accent-violet-500"
              />
              Invite agents to suggest additions
            </label>
            <button
              className={btn.ghost}
              disabled={!brief.trim()}
              onClick={() =>
                api.shared
                  .saveText({ name: 'project-brief', text: brief, source: 'Brief' })
                  .then((f) => onAttach([f]))
                  .catch((e) => setMsg(errMsg(e)))
              }
              title="Attach the brief as a file in the broadcast box"
            >
              Send as a file…
            </button>
            {msg && <span className="text-xs text-zinc-500">{msg}</span>}
          </div>
          <p className="mt-2 text-xs text-zinc-500">
            Put <code className="text-zinc-300">{'{{brief}}'}</code> in any broadcast, template or flow prompt to include it. Agents suggest additions with a
            line starting <code className="text-zinc-300">BRIEF+:</code>; they wait below for your OK.
          </p>
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4" data-testid="proposals">
          <h2 className="text-sm font-semibold">Suggested additions {proposals.length > 0 && <span className="text-violet-300">({proposals.length})</span>}</h2>
          <ul className="mt-2 space-y-1.5">
            {proposals.map((p) => {
              const s = byId[p.slotId];
              return (
                <li key={p.id} className="flex items-start gap-2 rounded-md border border-zinc-800 px-3 py-2 text-sm">
                  <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${s ? DOT[s.color] : 'bg-zinc-600'}`} />
                  <span className="min-w-0 flex-1">
                    {p.text}
                    <span className="block text-xs text-zinc-500">
                      from {s?.name ?? 'an agent'} · {timeAgo(p.at)}
                    </span>
                  </span>
                  <button className={btn.outline} onClick={() => api.proposals.decide(p.id, true).then((b) => setBrief(b))}>
                    Add
                  </button>
                  <button className={btn.ghost} onClick={() => api.proposals.decide(p.id, false)}>
                    Dismiss
                  </button>
                </li>
              );
            })}
            {!proposals.length && <li className="text-xs text-zinc-500">Nothing waiting.</li>}
          </ul>
        </div>

        {children}
      </section>

      <section className="w-96 shrink-0 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4" data-testid="shelf">
        <h2 className="text-sm font-semibold">Shared shelf</h2>
        <p className="mt-1 text-xs text-zinc-500">Replies and results you saved (“Save to shelf”). Send any of them to other agents.</p>
        <ul className="mt-3 space-y-1.5">
          {sharedFiles.map((f) => (
            <li key={f.id} className="rounded-md border border-zinc-800 px-3 py-2 text-sm">
              <div className="truncate text-zinc-200" title={f.name}>
                📄 {f.name}
              </div>
              <div className="mt-1 flex items-center gap-1 text-xs text-zinc-500">
                {f.source && <span>from {f.source} ·</span>}
                {timeAgo(f.at)}
                <span className="ml-auto flex gap-1">
                  <button className="rounded px-1.5 py-0.5 hover:bg-zinc-800 hover:text-zinc-200" onClick={() => api.shared.files([f.id]).then(onAttach)}>
                    Attach
                  </button>
                  <button className="rounded px-1.5 py-0.5 hover:bg-zinc-800 hover:text-zinc-200" onClick={() => api.shared.open(f.id)}>
                    Open
                  </button>
                  <button
                    className="rounded px-1.5 py-0.5 hover:bg-zinc-800 hover:text-rose-300"
                    onClick={() => api.shared.remove(f.id)}
                    aria-label={`Delete ${f.name}`}
                  >
                    ✕
                  </button>
                </span>
              </div>
            </li>
          ))}
          {!sharedFiles.length && <li className="text-xs text-zinc-500">Empty. Use “Save to shelf” on a reply or a flow result.</li>}
        </ul>
      </section>
    </div>
  );
}
