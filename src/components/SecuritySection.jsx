import { useEffect, useState } from 'react';
import { Field, inputCls, btn } from './Modal.jsx';
import { errMsg } from '../lib/ui.js';

const AUTO = [0, 5, 10, 15, 30, 60];

// Set / change / remove the app PIN, and choose when it locks itself.
export default function SecuritySection({ api }) {
  const [st, setSt] = useState(null);
  const [current, setCurrent] = useState('');
  const [pin, setPin] = useState('');
  const [autoLockMin, setAuto] = useState(10);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    api.lock.state().then((s) => {
      setSt(s);
      if (s.enabled) setAuto(s.autoLockMin);
    });
  }, [api]);

  const act = (fn, done) => async () => {
    try {
      const s = await fn();
      if (s) setSt(s);
      setMsg(done);
      setCurrent('');
      setPin('');
    } catch (e) {
      setMsg(errMsg(e));
    }
  };
  const digits = (set) => (e) => set(e.target.value.replace(/\D/g, '').slice(0, 12));
  if (!st) return null;

  return (
    <details className="rounded-md border border-zinc-800 px-3 py-2" open={false}>
      <summary className="cursor-pointer text-sm text-zinc-300">
        App lock {st.enabled ? <span className="text-emerald-300">· on</span> : <span className="text-zinc-500">· off</span>}
      </summary>
      <div className="mt-3 space-y-3">
        <p className="text-xs text-zinc-500">
          A PIN hides every account until it's entered: at start-up, when you press Ctrl+Shift+L, when your computer locks or sleeps, and after the idle time
          below. It protects the app's screens, not the files on disk; your Windows sign-in protects those. If you forget it, you'll have to delete the app's
          data folder and sign in to each account again.
        </p>
        {st.enabled && (
          <Field label="Current PIN">
            <input className={inputCls} type="password" inputMode="numeric" value={current} onChange={digits(setCurrent)} aria-label="Current PIN" />
          </Field>
        )}
        <Field label={st.enabled ? 'New PIN (leave blank to keep it)' : 'New PIN'} hint="4–12 digits">
          <input className={inputCls} type="password" inputMode="numeric" value={pin} onChange={digits(setPin)} aria-label="New PIN" />
        </Field>
        <Field label="Lock after I've been away for">
          <select className={inputCls} value={autoLockMin} onChange={(e) => setAuto(Number(e.target.value))} aria-label="Auto-lock">
            {AUTO.map((m) => (
              <option key={m} value={m}>
                {m ? `${m} minutes` : 'Only when the computer locks or sleeps'}
              </option>
            ))}
          </select>
        </Field>
        <div className="flex flex-wrap gap-2">
          {pin ? (
            <button type="button" className={btn.outline} onClick={act(() => api.lock.setPin({ current, pin, autoLockMin }), 'PIN saved.')}>
              {st.enabled ? 'Change PIN' : 'Turn on app lock'}
            </button>
          ) : (
            st.enabled && (
              <button type="button" className={btn.outline} onClick={act(() => api.lock.setAutoLock(current, autoLockMin), 'Saved.')}>
                Save auto-lock
              </button>
            )
          )}
          {st.enabled && (
            <>
              <button type="button" className={btn.ghost} onClick={act(() => api.lock.now(), '')}>
                Lock now
              </button>
              <button type="button" className={`${btn.danger} ml-auto`} onClick={act(() => api.lock.remove(current), 'App lock is off.')}>
                Turn off
              </button>
            </>
          )}
        </div>
        {msg && <p className="text-xs text-zinc-400">{msg}</p>}
      </div>
    </details>
  );
}
