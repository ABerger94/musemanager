// Same rules as electron/text.cjs, for the Replies view.
const words = (t) =>
  new Set(
    String(t ?? '')
      .toLowerCase()
      .match(/[\p{L}\p{N}']{3,}/gu) ?? [],
  );
export function similarity(a, b) {
  const A = words(a);
  const B = words(b);
  if (!A.size && !B.size) return 1;
  let both = 0;
  for (const w of A) if (B.has(w)) both++;
  return both / (A.size + B.size - both);
}
export const labelled = (entries) => entries.map(({ name, text }) => `### ${name}\n${String(text ?? '').trim() || '(no reply)'}`).join('\n\n');
