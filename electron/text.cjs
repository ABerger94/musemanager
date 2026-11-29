// Small pure helpers for multi-agent features (no Electron, unit-tested).

const words = (t) =>
  new Set(
    String(t ?? '')
      .toLowerCase()
      .match(/[\p{L}\p{N}']{3,}/gu) ?? [],
  );

// How alike two texts are, 0..1 (shared words over all words). Good enough to spot an
// agent repeating itself, or answers that broadly agree.
function similarity(a, b) {
  const A = words(a);
  const B = words(b);
  if (!A.size && !B.size) return 1;
  let both = 0;
  for (const w of A) if (B.has(w)) both++;
  return both / (A.size + B.size - both);
}

const wordCount = (t) => words(t).size;

// "@Boo: check these numbers" lines in a reply -> [{ to: slot, text }]
function findMentions(reply, slots, fromId) {
  const out = [];
  for (const line of String(reply ?? '').split('\n')) {
    const m = line.match(/^\s*@([^:\n]{1,60}):\s*(.+)$/);
    if (!m) continue;
    const target = slots.find((s) => s.name.toLowerCase() === m[1].trim().toLowerCase());
    if (target && target.id !== fromId) out.push({ to: target, text: m[2].trim().replace(/["”]+$/, '') });
  }
  return out;
}

// "BRIEF+: something everyone should know" lines -> ['something everyone should know']
const findProposals = (reply) => [...String(reply ?? '').matchAll(/^\s*BRIEF\+:\s*(.+)$/gim)].map((m) => m[1].trim().replace(/["”]+$/, '')).filter(Boolean);

// Replies labelled by agent, for {{replies}} and the judge
const labelled = (entries) => entries.map(({ name, text }) => `### ${name}\n${String(text ?? '').trim() || '(no reply)'}`).join('\n\n');

// Flow-level variables: {{input}} {{previous}} {{replies}} {{brief}} {{round}} {{draft}} {{critique}}
// {{part}} {{parts}} {{discussion}} {{from}} {{message}}. Per-account ones ({{name}} etc.) are filled later.
function fillFlowVars(text, vars) {
  return String(text ?? '').replace(/\{\{\s*(\w+)\s*\}\}/g, (m, key) => {
    const k = key.toLowerCase();
    return Object.prototype.hasOwnProperty.call(vars, k) && vars[k] != null ? String(vars[k]) : m;
  });
}

// Split a lead's plan into parts: numbered or bulleted lines, else paragraphs.
function splitParts(text, max = 8) {
  const lines = String(text ?? '').split('\n');
  const items = [];
  for (const l of lines) {
    const m = l.match(/^\s*(?:\d+[.)]|[-*•])\s+(.+)$/);
    if (m) items.push(m[1].trim());
    else if (items.length && l.trim() && /^\s{2,}/.test(l)) items[items.length - 1] += ` ${l.trim()}`;
  }
  const parts = items.length
    ? items
    : String(text ?? '')
        .split(/\n\s*\n/)
        .map((p) => p.trim())
        .filter(Boolean);
  return parts.slice(0, max);
}

module.exports = { wordCount, similarity, findMentions, findProposals, labelled, fillFlowVars, splitParts };
