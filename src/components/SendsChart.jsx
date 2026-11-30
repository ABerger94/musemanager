import { useEffect, useRef, useState } from 'react';

// Prompts sent per day, last 14 days. One series, so one hue and no legend (the title names it).
// Bars sit on the baseline with 4px rounded tops; hover any day for its exact count.
const BAR = '#8b5cf6'; // validated: lightness band + ≥3:1 against the dark surface

export default function SendsChart({ counts }) {
  const [hover, setHover] = useState(null);
  const box = useRef(null);
  const [W, setW] = useState(560);
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.round(e.contentRect.width))));
    if (box.current) ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  const days = counts.map((n, i) => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - (counts.length - 1 - i));
    return { n, date: d };
  });
  const max = Math.max(1, ...counts);
  const top = Math.max(4, Math.ceil(max / 4) * 4); // round axis top so gridlines land on whole numbers
  const H = 128;
  const padL = 28;
  const padT = 10; // room for the top axis label
  const padB = 18;
  const plotW = W - padL;
  const plotH = H - padB;
  const plotTop = padT;
  const slot = plotW / days.length;
  const barW = Math.min(28, slot - 6);
  const y = (v) => plotH - (v / top) * (plotH - plotTop);
  const total = counts.reduce((a, b) => a + b, 0);
  const fmt = (d) => d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

  return (
    <figure className="relative rounded-xl border border-zinc-800 bg-zinc-900/50 px-4 pb-3 pt-3">
      <figcaption className="mb-2 flex items-baseline gap-2 text-xs">
        <span className="font-medium uppercase tracking-wide text-zinc-500">Prompts sent per day</span>
        <span className="text-zinc-500">last 14 days · {total} total</span>
      </figcaption>
      <div ref={box} className="w-full" />
      <svg
        width={W}
        height={H}
        viewBox={`0 0 ${W} ${H}`}
        className="block"
        role="img"
        aria-label={`Prompts sent per day: ${days.map((d) => `${fmt(d.date)} ${d.n}`).join(', ')}`}
      >
        {[0, top / 2, top].map((v) => (
          <g key={v}>
            <line x1={padL} x2={W} y1={y(v)} y2={y(v)} stroke="#27272a" strokeWidth="1" />
            <text x={padL - 6} y={y(v) + 3} textAnchor="end" fontSize="9" fill="#71717a">
              {v}
            </text>
          </g>
        ))}
        {days.map((d, i) => {
          const x = padL + i * slot + (slot - barW) / 2;
          const h = plotH - y(d.n);
          const r = Math.min(4, h / 2, barW / 2);
          return (
            <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              {/* hit target: the whole column, bigger than the bar */}
              <rect x={padL + i * slot} y={0} width={slot} height={plotH} fill="transparent" />
              {d.n > 0 && (
                <path
                  d={`M${x},${plotH} V${plotH - h + r} Q${x},${plotH - h} ${x + r},${plotH - h} H${x + barW - r} Q${x + barW},${plotH - h} ${x + barW},${plotH - h + r} V${plotH} Z`}
                  fill={BAR}
                  opacity={hover === null || hover === i ? 1 : 0.55}
                />
              )}
              {(i === 0 || i === days.length - 1 || i === Math.floor(days.length / 2)) && (
                <text x={padL + i * slot + slot / 2} y={H - 4} textAnchor="middle" fontSize="9" fill="#71717a">
                  {i === days.length - 1 ? 'Today' : d.date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {hover !== null && (
        <div
          className="pointer-events-none absolute top-10 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-200 shadow"
          style={
            hover > days.length / 2
              ? { right: W + 16 - (padL + hover * slot + (slot - barW) / 2) + 6 } // left of the bar near the right edge
              : { left: 16 + padL + hover * slot + (slot + barW) / 2 + 6 } // otherwise to its right
          }
        >
          <div className="text-zinc-400">{fmt(days[hover].date)}</div>
          <div>
            <b>{days[hover].n}</b> sent
          </div>
        </div>
      )}
    </figure>
  );
}
