import { useState } from 'react';

export default function LockScreen({ api, lockState, onUnlocked }) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');

  async function submit(e) {
    e.preventDefault();
    const r = await api.lock.unlock(pin);
    if (r.ok) onUnlocked();
    else {
      setError(r.error);
      setPin('');
    }
  }

  async function touchId() {
    const r = await api.lock.touchId();
    if (r.ok) onUnlocked();
    else setError(r.error);
  }

  return (
    <div className="flex h-full items-center justify-center bg-zinc-950">
      <form onSubmit={submit} className="w-72 space-y-4 text-center" aria-label="Unlock">
        <div className="mx-auto grid h-14 w-14 grid-cols-2 gap-1 rounded-2xl bg-violet-600 p-2.5">
          <span className="rounded bg-sky-400" />
          <span className="rounded bg-violet-300" />
          <span className="rounded bg-emerald-400" />
          <span className="rounded bg-amber-400" />
        </div>
        <h1 className="text-lg font-semibold">Muse Manager is locked</h1>
        <input
          autoFocus
          type="password"
          inputMode="numeric"
          autoComplete="off"
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
          placeholder="PIN"
          aria-label="PIN"
          className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-center text-lg tracking-[0.4em] focus:border-violet-500 focus:outline-none"
        />
        {error && <p className="text-sm text-rose-400">{error}</p>}
        <button type="submit" className="w-full rounded-md bg-violet-600 py-2 text-sm font-medium text-white hover:bg-violet-500" disabled={!pin}>
          Unlock
        </button>
        {lockState.touchId && (
          <button type="button" onClick={touchId} className="w-full rounded-md border border-zinc-700 py-2 text-sm text-zinc-200 hover:bg-zinc-800">
            Use Touch ID
          </button>
        )}
      </form>
    </div>
  );
}
