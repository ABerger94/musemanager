import { useRef, useState } from 'react';
import Modal, { Field, inputCls, btn } from './Modal.jsx';
import { COLORS, DOT, errMsg } from '../lib/ui.js';

export default function SlotEditor({ slot, teams, api, onSave, onDelete, onClose }) {
  const isNew = !slot;
  const [form, setForm] = useState({
    name: slot?.name ?? '',
    login: slot?.login ?? '',
    color: slot?.color ?? COLORS[0],
    museUrl: slot?.museUrl ?? '',
    isBackup: slot?.isBackup ?? false,
    notes: slot?.notes ?? '',
    role: slot?.role ?? '',
    identity: slot?.identity ?? 'auto',
    avatar: slot?.avatar ?? '',
    selectors: { ...(slot?.selectors ?? {}) },
    teamIds: teams.filter((t) => slot && t.slotIds.includes(slot.id)).map((t) => t.id),
    vpnEnabled: slot?.vpnEnabled ?? false,
    vpnProxy: slot?.vpnProxy ?? '',
  });
  const [probe, setProbe] = useState(null); // { busy } | test result
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e?.target ? (e.target.type === 'checkbox' ? e.target.checked : e.target.value) : e }));

  const fileRef = useRef(null);
  const [avatarMsg, setAvatarMsg] = useState('');

  // Reads the chosen image as a data URL (never a blob: URL - the app's CSP does not allow those),
  // downscales it to at most 256px, and stores it on the slot.
  function pickAvatar(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setAvatarMsg('Reading image...');
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, 256 / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        setForm((f) => ({ ...f, avatar: canvas.toDataURL(file.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.85) }));
        setAvatarMsg('Image ready - hit Save to keep it.');
      };
      img.onerror = () => setAvatarMsg('That image could not be decoded.');
      img.src = String(reader.result);
    };
    reader.onerror = () => setAvatarMsg('That file could not be read.');
    reader.readAsDataURL(file);
  }

  const toggleTeam = (id) => setForm((f) => ({ ...f, teamIds: f.teamIds.includes(id) ? f.teamIds.filter((t) => t !== id) : [...f.teamIds, id] }));

  // Applies the network settings as typed, then checks which IP this account appears from.
  async function testNetwork() {
    setProbe({ busy: true });
    setError('');
    try {
      await api.slots.setNetwork(slot.id, { enabled: form.vpnEnabled, proxy: form.vpnProxy });
      setProbe(await api.network.test(slot.id));
    } catch (err) {
      setProbe(null);
      setError(errMsg(err));
    }
  }

  async function save(e) {
    e?.preventDefault();
    setBusy(true);
    setError('');
    try {
      await onSave(form);
      onClose();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={isNew ? 'Add account slot' : `Edit ${slot.name}`}
      onClose={onClose}
      footer={
        <>
          {!isNew && (
            <button
              className={btn.danger}
              onClick={() => {
                if (confirm(`Delete ${slot.name}? This also wipes its browser profile (you'd need to sign in again).`)) onDelete();
              }}
            >
              Delete slot
            </button>
          )}
          <div className="ml-auto flex gap-2">
            <button className={btn.ghost} onClick={onClose}>
              Cancel
            </button>
            <button className={btn.primary} onClick={save} disabled={busy}>
              {isNew ? 'Add slot' : 'Save'}
            </button>
          </div>
        </>
      }
    >
      <form onSubmit={save} className="space-y-4">
        <Field label="Name">
          <input className={inputCls} value={form.name} onChange={set('name')} autoFocus placeholder="e.g. Milk" />
        </Field>
        <Field label="Login" hint="Just a label so you know which account this is. Passwords are never stored here.">
          <input className={inputCls} value={form.login} onChange={set('login')} placeholder="milk@example.com" />
        </Field>
        <Field label="Color">
          <div className="flex flex-wrap gap-2">
            {COLORS.map((c) => (
              <button
                type="button"
                key={c}
                onClick={() => set('color')(c)}
                className={`h-6 w-6 rounded-full ${DOT[c]} ${form.color === c ? 'ring-2 ring-white ring-offset-2 ring-offset-zinc-900' : ''}`}
                aria-label={c}
              />
            ))}
          </div>
        </Field>
        <Field
          label="Profile picture"
          hint="Shown on this account's dashboard card, at the right of the status row. Stored in the app and downscaled to 256px."
        >
          <div className="flex items-center gap-3">
            {form.avatar ? (
              <img src={form.avatar} alt="" className="h-11 w-11 rounded-full object-cover ring-1 ring-zinc-700" />
            ) : (
              <span className={`flex h-11 w-11 items-center justify-center rounded-full text-base font-semibold text-zinc-950 ${DOT[form.color]}`}>
                {(form.name || '?').trim().charAt(0).toUpperCase()}
              </span>
            )}
            <button type="button" className={btn.outline} onClick={() => fileRef.current?.click()}>
              Choose image...
            </button>
            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={pickAvatar} />
            {form.avatar && (
              <button type="button" className={btn.ghost} onClick={() => setForm((f) => ({ ...f, avatar: '' }))}>
                Remove
              </button>
            )}
          </div>
          {avatarMsg && <p className="mt-2 text-xs text-zinc-400">{avatarMsg}</p>}
        </Field>
        <Field label="Muse URL override" hint="Leave blank to use the URL from Settings.">
          <input className={inputCls} value={form.museUrl} onChange={set('museUrl')} placeholder="(uses default)" />
        </Field>
        <label className="flex items-center gap-2 text-sm text-zinc-300">
          <input type="checkbox" checked={form.isBackup} onChange={set('isBackup')} className="accent-violet-500" />
          Backup slot — kept signed in and idle as a fallback
        </label>
        {teams.length > 0 && (
          <Field label="Teams">
            <div className="flex flex-wrap gap-1.5">
              {teams.map((t) => {
                const on = form.teamIds.includes(t.id);
                return (
                  <button
                    type="button"
                    key={t.id}
                    onClick={() => toggleTeam(t.id)}
                    className={`flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs ${
                      on ? 'border-violet-500/60 bg-violet-500/10 text-zinc-100' : 'border-zinc-800 text-zinc-500 hover:text-zinc-300'
                    }`}
                  >
                    <span className={`h-2 w-2 rounded-full ${DOT[t.color]}`} />
                    {t.name}
                  </button>
                );
              })}
            </div>
          </Field>
        )}
        <div className="rounded-md border border-zinc-800 p-3">
          <label className="flex items-center gap-2 text-sm text-zinc-200">
            <input type="checkbox" checked={form.vpnEnabled} onChange={set('vpnEnabled')} className="accent-violet-500" />
            VPN — route this account through its own proxy
          </label>
          <div className="mt-2 flex gap-2">
            <input
              className={inputCls}
              value={form.vpnProxy}
              onChange={set('vpnProxy')}
              placeholder="socks5://10.64.0.1:1080  or  http://user:pass@host:8080"
            />
            <button type="button" className={btn.outline} onClick={testNetwork} disabled={isNew || probe?.busy} title={isNew ? 'Save the slot first' : ''}>
              {probe?.busy ? 'Testing…' : 'Test'}
            </button>
          </div>
          <p className="mt-1 text-xs text-zinc-500">
            Only this account's profile uses it. If the proxy is down, this account goes offline rather than using your normal connection.
            {slot?.vpnHasPassword && ' A password is saved (encrypted); retype the full address with the password to change it.'}
          </p>
          {probe && !probe.busy && (
            <p className={`mt-1 text-xs ${probe.ok ? 'text-emerald-300' : 'text-rose-300'}`}>
              {probe.ok ? `Appears as ${probe.ip} ${probe.viaProxy ? '(through the proxy)' : '(direct — VPN is off)'}` : probe.error}
            </p>
          )}
        </div>
        <Field
          label="Sign-in browser"
          hint="Google (and Gemini / YouTube sign-in) refuse browsers they think are embedded. “Auto” looks like Firefox only on Google’s sign-in pages, which gets past that, and stays normal everywhere else. If Firefox still gets refused, “real Chrome” presents the browser as genuine Chrome instead."
        >
          <select className={inputCls} value={form.identity} onChange={set('identity')} aria-label="Sign-in browser">
            <option value="auto">Auto — normal, but Firefox on Google sign-in (recommended)</option>
            <option value="firefox">Always look like Firefox</option>
            <option value="chrome">Always normal (Chrome)</option>
            <option value="google-chrome">Look like real Chrome (for Gemini / Google accounts)</option>
          </select>
        </Field>
        <Field
          label="Role"
          hint="A standing briefing for this agent, e.g. “You are the editor: tighten, never add facts.” Sent at the start of each new chat (Settings), or with Send role; also {{role}}."
        >
          <textarea className={`${inputCls} resize-y`} rows={2} value={form.role} onChange={set('role')} aria-label="Role" />
        </Field>
        <details className="rounded-md border border-zinc-800 px-3 py-2">
          <summary className="cursor-pointer text-sm text-zinc-300">This account’s page (advanced)</summary>
          <div className="mt-3 space-y-3">
            <p className="text-xs text-zinc-500">
              For an account on a different chat site than your other accounts (for example claude.ai). Leave blank to use Settings, and the built-in defaults
              for claude.ai and ChatGPT. Each is a CSS selector.
            </p>
            {[
              ['reply', 'Reply bubbles', 'e.g. .font-claude-response'],
              ['busy', '“Working” indicator', 'e.g. [data-is-streaming="true"]'],
              ['composer', 'Chat box', 'auto'],
              ['send', 'Send button', 'press Enter'],
              ['fileInput', 'File input', 'auto'],
            ].map(([k, label, ph]) => (
              <Field key={k} label={label}>
                <input
                  className={inputCls}
                  value={form.selectors[k] ?? ''}
                  placeholder={ph}
                  aria-label={`${label} selector`}
                  onChange={(e) => setForm((f) => ({ ...f, selectors: { ...f.selectors, [k]: e.target.value } }))}
                />
              </Field>
            ))}
          </div>
        </details>
        <Field label="Notes">
          <textarea className={`${inputCls} resize-none`} rows={2} value={form.notes} onChange={set('notes')} />
        </Field>
        {error && <p className="text-sm text-rose-400">{error}</p>}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
