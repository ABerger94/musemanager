import { useState } from 'react';
import Modal, { Field, inputCls, btn } from './Modal.jsx';
import { COLORS, DOT, errMsg } from '../lib/ui.js';

export default function SlotEditor({ slot, onSave, onDelete, onClose }) {
  const isNew = !slot;
  const [form, setForm] = useState({
    name: slot?.name ?? '',
    login: slot?.login ?? '',
    color: slot?.color ?? COLORS[0],
    museUrl: slot?.museUrl ?? '',
    isBackup: slot?.isBackup ?? false,
    notes: slot?.notes ?? '',
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e?.target ? (e.target.type === 'checkbox' ? e.target.checked : e.target.value) : e }));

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
        <Field label="Muse URL override" hint="Leave blank to use the URL from Settings.">
          <input className={inputCls} value={form.museUrl} onChange={set('museUrl')} placeholder="(uses default)" />
        </Field>
        <label className="flex items-center gap-2 text-sm text-zinc-300">
          <input type="checkbox" checked={form.isBackup} onChange={set('isBackup')} className="accent-violet-500" />
          Backup slot — kept signed in and idle as a fallback
        </label>
        <Field label="Notes">
          <textarea className={`${inputCls} resize-none`} rows={2} value={form.notes} onChange={set('notes')} />
        </Field>
        {error && <p className="text-sm text-rose-400">{error}</p>}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
