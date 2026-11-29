import { DOT } from '../lib/ui.js';

// Pick one agent (single) or several, as chips.
export default function AgentPicker({ slots, value, onChange, single = false, allowNone = false, label }) {
  const selected = single ? (value ? [value] : []) : (value ?? []);
  const toggle = (id) => {
    if (single) onChange(selected[0] === id && allowNone ? null : id);
    else onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={label}>
      {slots.map((s) => {
        const on = selected.includes(s.id);
        const order = single ? '' : selected.indexOf(s.id) + 1;
        return (
          <button
            key={s.id}
            type="button"
            onClick={() => toggle(s.id)}
            aria-pressed={on}
            className={`flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs ${
              on ? 'border-violet-500/60 bg-violet-500/10 text-zinc-100' : 'border-zinc-800 text-zinc-500 hover:text-zinc-300'
            }`}
          >
            <span className={`h-2 w-2 rounded-full ${DOT[s.color]}`} />
            {s.name}
            {on && !single && selected.length > 1 && <span className="text-[10px] text-violet-300">{order}</span>}
          </button>
        );
      })}
    </div>
  );
}
