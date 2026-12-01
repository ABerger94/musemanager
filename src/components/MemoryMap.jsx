import { useEffect, useMemo, useRef, useState } from 'react';
import { timeAgo } from '../lib/ui.js';
import { btn, inputCls } from './Modal.jsx';
import { KIND_CLS, KIND_LABEL } from './MemoryView.jsx';

// Memory Map — a constellation view of shared memory (ARIA-style, Alek's pick Nov 30).
// Nodes are entries: fill = kind, ring = author color. Edges are stored relationships only:
// supersede chains (supersedesId) and keyword-overlap topic links between live entries.
// Layout is a small in-house force simulation (no new deps), settled synchronously and
// deterministic per entry set so the map does not reshuffle between opens.

const KIND_HEX = { fact: '#38bdf8', decision: '#34d399', open: '#fbbf24' };
// Tailwind -400 hexes, mirroring DOT in lib/ui.js (SVG needs values, not classes).
const SLOT_HEX = {
  violet: '#a78bfa',
  sky: '#38bdf8',
  emerald: '#34d399',
  amber: '#fbbf24',
  rose: '#fb7185',
  fuchsia: '#e879f9',
  teal: '#2dd4bf',
  orange: '#fb923c',
  lime: '#a3e635',
  indigo: '#818cf8',
};
const HUMAN_HEX = '#a1a1aa';
const W = 980;
const H = 620;

const STOP = new Set(
  'the a an and or of to in on for with is are was were be been it its this that from by at as at per via not no yes do does did have has had will would can could should into about over under more most other others than then them they their our your his her him she you we i me my mine ours yours'.split(
    ' ',
  ),
);
const termsOf = (text) => {
  const out = new Set();
  for (const w of String(text)
    .toLowerCase()
    .split(/[^a-z0-9]+/)) {
    if (w.length >= 4 && !STOP.has(w)) out.add(w);
  }
  return out;
};

// Build the graph: base list (active + archived) plus full supersede chains pulled per chain head.
async function loadGraph(api) {
  const base = await api.memory.list({ includeArchived: true });
  const nodes = new Map(base.map((e) => [e.id, e]));
  const chained = new Set();
  for (const e of base) {
    if (e.supersedesId == null || chained.has(e.id)) continue;
    const chain = await api.memory.history(e.id);
    for (const h of chain) {
      nodes.set(h.id, h);
      chained.add(h.id);
    }
  }
  const edges = [];
  for (const e of nodes.values()) {
    if (e.supersedesId != null && nodes.has(e.supersedesId)) edges.push({ a: e.supersedesId, b: e.id, type: 'chain' });
  }
  // Topic links: live entries only (superseded nodes hang off their chains), top 3 per node.
  const live = [...nodes.values()].filter((e) => e.status !== 'superseded');
  const termSets = new Map(live.map((e) => [e.id, termsOf(e.text)]));
  const cand = [];
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      const A = termSets.get(live[i].id);
      const B = termSets.get(live[j].id);
      let shared = 0;
      for (const t of A) if (B.has(t)) shared++;
      const need = Math.min(A.size, B.size) <= 4 ? 2 : 3;
      if (shared >= need) cand.push({ a: live[i].id, b: live[j].id, type: 'topic', w: shared });
    }
  }
  cand.sort((x, y) => y.w - x.w);
  const degree = new Map();
  for (const c of cand) {
    if ((degree.get(c.a) ?? 0) >= 3 || (degree.get(c.b) ?? 0) >= 3) continue;
    degree.set(c.a, (degree.get(c.a) ?? 0) + 1);
    degree.set(c.b, (degree.get(c.b) ?? 0) + 1);
    edges.push(c);
  }
  return { nodes: [...nodes.values()], edges };
}

// Deterministic force layout: seeded ring start, repulsion + springs + centering, fixed steps.
function layout(nodes, edges) {
  const pos = new Map();
  const n = nodes.length;
  nodes.forEach((e, i) => {
    const ang = (i / Math.max(1, n)) * Math.PI * 2 + (e.id % 7) * 0.13;
    const rad = 120 + ((e.id * 53) % 160);
    pos.set(e.id, { x: W / 2 + Math.cos(ang) * rad, y: H / 2 + Math.sin(ang) * rad * 0.72, vx: 0, vy: 0 });
  });
  const byId = new Map(nodes.map((e) => [e.id, pos.get(e.id)]));
  const links = edges.filter((l) => byId.has(l.a) && byId.has(l.b));
  for (let step = 0; step < 280; step++) {
    const cool = 1 - step / 280;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const p = pos.get(nodes[i].id);
        const q = pos.get(nodes[j].id);
        let dx = p.x - q.x;
        let dy = p.y - q.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) {
          dx = (i - j) * 0.7 + 0.3;
          dy = 0.4;
          d2 = 1;
        }
        const f = 2600 / d2;
        const d = Math.sqrt(d2);
        p.vx += (dx / d) * f;
        p.vy += (dy / d) * f;
        q.vx -= (dx / d) * f;
        q.vy -= (dy / d) * f;
      }
    }
    for (const l of links) {
      const p = byId.get(l.a);
      const q = byId.get(l.b);
      const rest = l.type === 'chain' ? 74 : 128;
      const k = l.type === 'chain' ? 0.045 : 0.016;
      const dx = q.x - p.x;
      const dy = q.y - p.y;
      const d = Math.max(1, Math.hypot(dx, dy));
      const f = (d - rest) * k;
      p.vx += (dx / d) * f * d * 0.01 * 10;
      p.vy += (dy / d) * f * d * 0.01 * 10;
      q.vx -= (dx / d) * f * d * 0.01 * 10;
      q.vy -= (dy / d) * f * d * 0.01 * 10;
    }
    for (const e of nodes) {
      const p = pos.get(e.id);
      p.vx += (W / 2 - p.x) * 0.0022;
      p.vy += (H / 2 - p.y) * 0.0022;
      p.x += Math.max(-14, Math.min(14, p.vx)) * (0.35 + cool * 0.65);
      p.y += Math.max(-14, Math.min(14, p.vy)) * (0.35 + cool * 0.65);
      p.vx *= 0.82;
      p.vy *= 0.82;
      p.x = Math.max(24, Math.min(W - 24, p.x));
      p.y = Math.max(24, Math.min(H - 24, p.y));
    }
  }
  return pos;
}

export default function MemoryMap({ api, slots }) {
  const bySlot = useMemo(() => Object.fromEntries(slots.map((s) => [s.id, s])), [slots]);
  const [graph, setGraph] = useState(null);
  const [positions, setPositions] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState(null);
  const [showArchived, setShowArchived] = useState(true);
  const [showSuperseded, setShowSuperseded] = useState(true);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const drag = useRef(null);
  const svgRef = useRef(null);

  const reload = async () => {
    const g = await loadGraph(api);
    setGraph(g);
    setPositions(layout(g.nodes, g.edges));
  };
  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  const authorOf = (e) => e.authorLabel || (e.slotId ? (bySlot[e.slotId]?.name ?? 'an agent') : 'you');
  const ringOf = (e) => (e.slotId ? (SLOT_HEX[bySlot[e.slotId]?.color] ?? HUMAN_HEX) : HUMAN_HEX);

  const chainOf = useMemo(() => {
    if (!graph || selectedId == null) return [];
    const byId = new Map(graph.nodes.map((e) => [e.id, e]));
    let head = byId.get(selectedId);
    if (!head) return [];
    while (head.supersedesId != null && byId.has(head.supersedesId)) head = byId.get(head.supersedesId);
    const chain = [head];
    for (;;) {
      const next = graph.nodes.find((e) => e.supersedesId === chain[chain.length - 1].id);
      if (!next) break;
      chain.push(next);
    }
    return chain;
  }, [graph, selectedId]);

  if (!graph || !positions) return <p className="mt-3 text-xs text-zinc-500">Drawing the map…</p>;

  const q = query.trim().toLowerCase();
  const matches = (e) => !q || q.split(/\s+/).every((t) => e.text.toLowerCase().includes(t));
  const visible = graph.nodes.filter(
    (e) => (!kindFilter || e.kind === kindFilter) && (e.status !== 'archived' || showArchived) && (e.status !== 'superseded' || showSuperseded),
  );
  const visIds = new Set(visible.map((e) => e.id));
  const visEdges = graph.edges.filter((l) => visIds.has(l.a) && visIds.has(l.b));
  const selected = graph.nodes.find((e) => e.id === selectedId) ?? null;
  const now = Date.now();

  const toSvg = (ev) => {
    const pt = svgRef.current.createSVGPoint();
    pt.x = ev.clientX;
    pt.y = ev.clientY;
    return pt.matrixTransform(svgRef.current.getScreenCTM().inverse());
  };
  const onWheel = (ev) => {
    ev.preventDefault();
    const p = toSvg(ev);
    setView((v) => {
      const k = Math.max(0.35, Math.min(3.2, v.k * (ev.deltaY < 0 ? 1.12 : 0.89)));
      return { k, x: p.x - ((p.x - v.x) / v.k) * k, y: p.y - ((p.y - v.y) / v.k) * k };
    });
  };
  const onDown = (ev, nodeId) => {
    const p = toSvg(ev);
    drag.current =
      nodeId != null
        ? { mode: 'node', id: nodeId, dx: p.x - positions.get(nodeId).x, dy: p.y - positions.get(nodeId).y, moved: false }
        : { mode: 'pan', sx: p.x, sy: p.y, vx: view.x, vy: view.y, moved: false };
  };
  const onMove = (ev) => {
    if (!drag.current) return;
    const p = toSvg(ev);
    const d = drag.current;
    if (Math.abs(p.x - (d.sx ?? p.x)) + Math.abs(p.y - (d.sy ?? p.y)) > 2) d.moved = true;
    if (d.mode === 'pan') setView((v) => ({ ...v, x: d.vx + (p.x - d.sx), y: d.vy + (p.y - d.sy) }));
    else
      setPositions((prev) => {
        const next = new Map(prev);
        next.set(d.id, { ...next.get(d.id), x: p.x - d.dx, y: p.y - d.dy });
        return next;
      });
  };
  const onUp = (nodeId) => {
    if (drag.current && !drag.current.moved && nodeId != null) setSelectedId(nodeId === selectedId ? null : nodeId);
    drag.current = null;
  };

  return (
    <div className="mt-3" data-testid="memory-map">
      <style>{`@keyframes mmPulse { 0% { opacity: .65; } 100% { opacity: 0; } } .mm-pulse { animation: mmPulse 2.2s ease-out infinite; }`}</style>
      <div className="flex flex-wrap items-center gap-2">
        <input
          className={`${inputCls} w-52`}
          placeholder="Highlight entries…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Highlight entries on the map"
        />
        {Object.keys(KIND_LABEL).map((k) => (
          <button
            key={k}
            className={`rounded px-2 py-1 text-xs ${kindFilter === k ? 'bg-zinc-700 text-zinc-100' : 'bg-zinc-800/60 text-zinc-400 hover:text-zinc-200'}`}
            onClick={() => setKindFilter(kindFilter === k ? null : k)}
          >
            {KIND_LABEL[k]}
          </button>
        ))}
        <label className="flex items-center gap-1 text-xs text-zinc-400">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} className="accent-violet-500" /> archived
        </label>
        <label className="flex items-center gap-1 text-xs text-zinc-400">
          <input type="checkbox" checked={showSuperseded} onChange={(e) => setShowSuperseded(e.target.checked)} className="accent-violet-500" /> superseded
        </label>
        <button
          className={btn.ghost}
          onClick={() => {
            setPositions(layout(graph.nodes, graph.edges));
            setView({ x: 0, y: 0, k: 1 });
          }}
        >
          Reset layout
        </button>
        <span className="text-xs text-zinc-500">fill = kind · ring = author · line = replaced-by · faint line = shared topic</span>
      </div>

      <div className="relative mt-2 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/60">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          className="block h-[540px] w-full cursor-grab touch-none select-none"
          onWheel={onWheel}
          onPointerMove={onMove}
          onPointerUp={() => onUp(null)}
          onPointerDown={(ev) => onDown(ev, null)}
        >
          <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            {visEdges.map((l, i) => {
              const p = positions.get(l.a);
              const r = positions.get(l.b);
              if (!p || !r) return null;
              return l.type === 'chain' ? (
                <line key={i} x1={p.x} y1={p.y} x2={r.x} y2={r.y} stroke="#a78bfa" strokeOpacity={0.55} strokeWidth={1.4} />
              ) : (
                <line key={i} x1={p.x} y1={p.y} x2={r.x} y2={r.y} stroke="#52525b" strokeOpacity={0.35} strokeWidth={1} />
              );
            })}
            {visible.map((e) => {
              const p = positions.get(e.id);
              if (!p) return null;
              const r = 7 + Math.min(9, e.text.length / 90);
              const dim = q && !matches(e) ? 0.13 : e.status === 'active' ? 1 : e.status === 'archived' ? 0.55 : 0.38;
              const isNew = now - e.at < 24 * 3600 * 1000;
              return (
                <g
                  key={e.id}
                  opacity={dim}
                  transform={`translate(${p.x} ${p.y})`}
                  className="cursor-pointer"
                  onPointerDown={(ev) => {
                    ev.stopPropagation();
                    onDown(ev, e.id);
                  }}
                  onPointerUp={(ev) => {
                    ev.stopPropagation();
                    onUp(e.id);
                  }}
                >
                  {isNew && e.status === 'active' && <circle r={r + 7} fill="none" stroke={KIND_HEX[e.kind]} strokeWidth={1.4} className="mm-pulse" />}
                  {selectedId === e.id && <circle r={r + 4.5} fill="none" stroke="#fafafa" strokeWidth={1.4} />}
                  <circle
                    r={r}
                    fill={KIND_HEX[e.kind] ?? KIND_HEX.fact}
                    fillOpacity={e.status === 'active' ? 0.88 : 0.5}
                    stroke={ringOf(e)}
                    strokeWidth={2.4}
                    strokeDasharray={e.status === 'archived' ? '3 2' : undefined}
                  />
                  {e.pinned && <circle r={r * 0.36} fill="#fafafa" fillOpacity={0.92} />}
                  <text y={r + 11} textAnchor="middle" fontSize={8.5} fill="#a1a1aa" className="pointer-events-none">
                    {e.text.length > 44 ? `${e.text.slice(0, 44)}…` : e.text}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>

        {selected && (
          <div
            className="absolute top-2 right-2 w-80 max-w-[85%] rounded-lg border border-zinc-700 bg-zinc-900/95 p-3 text-sm shadow-xl"
            data-testid="memory-map-detail"
          >
            <div className="flex items-start gap-2">
              <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${KIND_CLS[selected.kind] ?? KIND_CLS.fact}`}>
                {KIND_LABEL[selected.kind] ?? selected.kind}
              </span>
              <span className="min-w-0 flex-1 text-zinc-200">{selected.text}</span>
              <button className="rounded px-1 text-zinc-500 hover:text-zinc-200" onClick={() => setSelectedId(null)} aria-label="Close details">
                ✕
              </button>
            </div>
            <p className="mt-1.5 text-xs text-zinc-500">
              <span className="inline-flex items-center gap-1">
                <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: ringOf(selected) }} />
                {authorOf(selected)}
              </span>{' '}
              · {timeAgo(selected.at)} · {selected.status}
              {selected.pinned ? ' · pinned' : ''}
            </p>
            {chainOf.length > 1 && (
              <div className="mt-2 border-t border-zinc-800 pt-2">
                <p className="text-[11px] tracking-wide text-zinc-500 uppercase">History</p>
                <ul className="mt-1 space-y-1 text-xs">
                  {chainOf.map((h) => (
                    <li key={h.id}>
                      <button
                        className={`text-left ${h.id === selected.id ? 'text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'}`}
                        onClick={() => setSelectedId(h.id)}
                      >
                        {h.status === 'active' ? '• now: ' : h.status === 'superseded' ? '↳ was: ' : `(${h.status}) `}
                        {h.text.length > 90 ? `${h.text.slice(0, 90)}…` : h.text}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {selected.status === 'active' && (
              <div className="mt-2 flex gap-2 border-t border-zinc-800 pt-2">
                <button
                  className={btn.outline}
                  onClick={async () => {
                    await api.memory.pin(selected.id, !selected.pinned);
                    reload();
                  }}
                >
                  {selected.pinned ? 'Unpin' : 'Pin'}
                </button>
                <button
                  className={btn.ghost}
                  onClick={async () => {
                    await api.memory.archive(selected.id);
                    setSelectedId(null);
                    reload();
                  }}
                >
                  Archive
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      <p className="mt-1.5 text-xs text-zinc-600">
        {visible.length} of {graph.nodes.length} entries · drag to pan, scroll to zoom, drag a node to move it, click for details.
      </p>
    </div>
  );
}
