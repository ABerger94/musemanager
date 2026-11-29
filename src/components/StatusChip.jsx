import { statusOf } from '../lib/ui.js';

export default function StatusChip({ slot, className = '' }) {
  const st = statusOf(slot);
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ${st.cls} ${className}`}
      title={slot.status?.error || st.label}
      data-status={slot.status?.state}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${st.dot}`} />
      {st.label}
    </span>
  );
}
