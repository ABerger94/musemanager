import { useEffect, useRef, useState } from 'react';
import { DOT, errMsg } from '../lib/ui.js';
import { renderPrompt, usesVariables } from '../lib/template.js';
import { btn } from './Modal.jsx';
import Clip from './Clip.jsx';

const isMac = navigator.platform.toLowerCase().includes('mac');

const RESULT_STYLE = {
  sent: 'bg-emerald-500/15 text-emerald-300',
  unconfirmed: 'bg-amber-500/15 text-amber-300',
  failed: 'bg-rose-500/15 text-rose-300',
  pending: 'bg-zinc-800 text-zinc-400',
};

const linkBtn = 'rounded px-2 py-1 text-zinc-400 hover:bg-zinc-800';

const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`);
const fileIcon = (t = '') =>
  t.startsWith('image/') ? '🖼' : t.startsWith('audio/') ? '🎵' : t.startsWith('video/') ? '🎬' : t === 'application/pdf' ? '📕' : '📄';

// composer / setComposer: the message and attachments live in the app (not here), so they survive
// switching tabs, and "Attach" / "Use as prompt" elsewhere add to them exactly once.
export default function BroadcastBar({ slots, teams = [], templates = [], visibleIds, api, composer, setComposer, onCompare }) {
  const prompt = composer.prompt;
  const setPrompt = (v) => setComposer((c) => ({ ...c, prompt: typeof v === 'function' ? v(c.prompt) : v }));
  const [targets, setTargets] = useState(() => new Set(visibleIds));
  const [results, setResults] = useState(null);
  const [lastId, setLastId] = useState(null);
  const [lastText, setLastText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [naming, setNaming] = useState(null); // template name being typed, or null
  const [showPreview, setShowPreview] = useState(false);
  const files = composer.files; // [{ path, name, size, type }]
  const setFiles = (v) => setComposer((c) => ({ ...c, files: typeof v === 'function' ? v(c.files) : v }));
  const [lastFiles, setLastFiles] = useState([]);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);

  async function addFiles(list) {
    try {
      setError('');
      let added;
      if (!list) added = await api.files.pick();
      else {
        // File lists don't cross into the app's bridge, so handle each file here
        added = [];
        for (const f of Array.from(list)) {
          const p = api.files.pathFor(f);
          if (p) added.push(...(await api.files.grant([p])));
          else added.push(await api.files.stage(f.name || 'pasted-file', new Uint8Array(await f.arrayBuffer())));
        }
      }
      setFiles((cur) => {
        const have = new Set(cur.map((f) => f.path));
        return [...cur, ...added.filter((f) => !have.has(f.path))].slice(0, 20);
      });
    } catch (e) {
      setError(errMsg(e));
    }
  }

  // Drag files anywhere onto the broadcast box
  const dropProps = {
    onDragEnter: (e) => {
      if (![...e.dataTransfer.types].includes('Files')) return;
      dragDepth.current++;
      setDragging(true);
    },
    onDragOver: (e) => {
      if ([...e.dataTransfer.types].includes('Files')) e.preventDefault();
    },
    onDragLeave: () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (!dragDepth.current) setDragging(false);
    },
    onDrop: (e) => {
      e.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
    },
  };
  const inputRef = useRef(null);

  // Something was handed over (Use as prompt / Attach): put the cursor in the box
  useEffect(() => {
    if (composer.focus) inputRef.current?.focus();
  }, [composer.focus]);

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
  const teamNames = (id) => teams.filter((t) => t.slotIds.includes(id)).map((t) => t.name);
  const hasVars = usesVariables(prompt);
  const backups = slots.filter((s) => s.isBackup);
  const failed = results ? Object.entries(results).filter(([, r]) => r.status === 'failed') : [];

  async function send(text = prompt, ids = chosen.map((s) => s.id), withFiles = files) {
    if ((!text.trim() && !withFiles.length) || !ids.length || busy) return;
    setBusy(true);
    setError('');
    setResults(Object.fromEntries(ids.map((id) => [id, { status: 'pending' }])));
    try {
      const { broadcastId, results: res } = await api.broadcast(
        text,
        ids,
        withFiles.map((f) => f.path),
      );
      setLastId(broadcastId);
      setLastText(text);
      setLastFiles(withFiles);
      setResults(Object.fromEntries(res.map((r) => [r.slotId, r])));
      // Sent: clear the box (attachments too). Only when it reached nobody is it kept, to try again.
      // ("Send to backup" remembers what was sent either way.)
      if (res.some((r) => r.status !== 'failed')) {
        setPrompt('');
        setFiles([]);
      }
    } catch (e) {
      setError(errMsg(e));
      setResults(null);
    } finally {
      setBusy(false);
    }
  }

  async function saveTemplate(e) {
    e.preventDefault();
    try {
      await api.templates.save({ name: naming, body: prompt });
      setNaming(null);
    } catch (err) {
      setError(errMsg(err));
    }
  }

  return (
    <div
      {...dropProps}
      data-testid="broadcast-box"
      className={`relative shrink-0 rounded-lg border bg-zinc-900/70 p-3 ${dragging ? 'border-violet-500 ring-2 ring-violet-500/40' : 'border-zinc-800'}`}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg bg-violet-950/80 text-sm font-medium text-violet-100">
          Drop files to send them to {chosen.length === 1 ? chosen[0].name : `all ${chosen.length} selected accounts`}
        </div>
      )}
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
              className={`flex items-center gap-1.5 ${linkBtn}`}
              title={`Select everyone on ${t.name}`}
              onClick={() => pick(new Set(t.slotIds))}
            >
              <span className={`h-2 w-2 rounded-sm ${DOT[t.color]}`} />
              {t.name}
            </button>
          ))}
          {teams.length > 0 && <span className="mx-1 w-px self-stretch bg-zinc-800" />}
          <button
            className={linkBtn}
            onClick={() => {
              touched.current = false;
              setTargets(new Set(visibleIds));
            }}
          >
            Visible panes
          </button>
          <button className={linkBtn} onClick={() => pick(new Set(slots.filter((s) => s.signedIn && !s.isBackup).map((s) => s.id)))}>
            All signed in
          </button>
          <button className={linkBtn} onClick={() => pick(new Set())}>
            None
          </button>
        </span>
      </div>

      <div className="flex items-end gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <textarea
            id="broadcast-input"
            ref={inputRef}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onPaste={(e) => {
              // Pasted screenshots and files become attachments; pasted text stays text
              if (e.clipboardData.files.length) {
                e.preventDefault();
                addFiles(e.clipboardData.files);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                send();
              }
            }}
            rows={2}
            placeholder={`One prompt for every selected account. Drop or paste files to send them too. {{name}}, {{notes}}, {{team}} fill in per account. (${isMac ? '⌘' : 'Ctrl'}+Enter sends)`}
            className="min-h-12 w-full resize-y rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-violet-500 focus:outline-none"
          />
          {files.length > 0 && (
            <ul className="flex flex-wrap gap-1.5" data-testid="attachments">
              {files.map((f) => (
                <li key={f.path} className="flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-950 py-0.5 pl-2 pr-1 text-xs" title={f.path}>
                  <span aria-hidden>{fileIcon(f.type)}</span>
                  <span className="max-w-48 truncate text-zinc-200">{f.name}</span>
                  <span className="text-zinc-500">{fmtSize(f.size)}</span>
                  <button
                    className="rounded px-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                    aria-label={`Remove ${f.name}`}
                    onClick={() => setFiles((cur) => cur.filter((x) => x.path !== f.path))}
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-1 text-xs">
            <button className={linkBtn} onClick={() => addFiles(null)} title="Attach files (or drop / paste them)">
              <Clip /> Attach
            </button>
            <select
              value=""
              onChange={(e) => {
                const t = templates.find((x) => x.id === e.target.value);
                if (t) setPrompt(t.body);
              }}
              className="rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-zinc-300 focus:outline-none"
              aria-label="Insert a template"
            >
              <option value="">Templates…</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            {naming === null ? (
              <button className={linkBtn} onClick={() => setNaming('')} disabled={!prompt.trim()}>
                Save as template
              </button>
            ) : (
              <form onSubmit={saveTemplate} className="flex items-center gap-1">
                <input
                  autoFocus
                  value={naming}
                  onChange={(e) => setNaming(e.target.value)}
                  onKeyDown={(e) => e.key === 'Escape' && setNaming(null)}
                  placeholder="Template name"
                  className="w-40 rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-zinc-100 focus:border-violet-500 focus:outline-none"
                />
                <button className={linkBtn} type="submit">
                  Save
                </button>
              </form>
            )}
            {templates.length > 0 && (
              <button
                className={linkBtn}
                title="Delete a template"
                onClick={() => {
                  const t = templates.find((x) => x.body === prompt);
                  if (t && confirm(`Delete the "${t.name}" template?`)) api.templates.remove(t.id);
                }}
                hidden={!templates.some((x) => x.body === prompt)}
              >
                Delete template
              </button>
            )}
            {hasVars && chosen.length > 0 && (
              <button className={linkBtn} onClick={() => setShowPreview((v) => !v)}>
                {showPreview ? 'Hide' : 'Preview'} per-account versions
              </button>
            )}
            {lastId && !busy && (
              <button className={`${linkBtn} ml-auto text-violet-300`} onClick={() => onCompare(lastId)}>
                Compare replies →
              </button>
            )}
          </div>
        </div>
        <button className={`${btn.primary} mb-7 h-12 px-5`} onClick={() => send()} disabled={busy || (!prompt.trim() && !files.length) || !chosen.length}>
          {busy ? 'Sending…' : `Send to ${chosen.length}`}
          {!busy && files.length > 0 && (
            <span className="ml-1 inline-flex items-center gap-0.5 opacity-80">
              · <Clip />
              {files.length}
            </span>
          )}
        </button>
      </div>

      {showPreview && hasVars && (
        <ul className="mt-2 max-h-32 space-y-1 overflow-y-auto text-xs text-zinc-400" data-testid="preview">
          {chosen.map((s) => (
            <li key={s.id}>
              <b className="text-zinc-200">{s.name}:</b> {renderPrompt(prompt, s, teamNames(s.id))}
            </li>
          ))}
        </ul>
      )}
      {error && <p className="mt-2 text-sm text-rose-400">{error}</p>}
      {failed.map(([id, r]) => (
        <p key={id} className="mt-1 text-xs text-zinc-400">
          <b className="text-zinc-200">{slots.find((s) => s.id === id)?.name}:</b> {r.error}
        </p>
      ))}
      {failed.length > 0 && backups.length > 0 && !busy && (
        <button
          className={`${btn.outline} mt-2 text-xs`}
          onClick={() => {
            const backup = backups.find((b) => b.signedIn) ?? backups[0];
            const failedSlot = slots.find((s) => s.id === failed[0][0]);
            // The failed account's own version of the prompt, so {{name}} etc. still refer to it
            send(renderPrompt(lastText, failedSlot, teamNames(failedSlot?.id)), [backup.id], lastFiles);
          }}
          title="Send the same prompt to your backup slot"
        >
          Send to backup ({(backups.find((b) => b.signedIn) ?? backups[0]).name})
        </button>
      )}
    </div>
  );
}
