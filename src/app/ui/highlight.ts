// Finds what matters most in a sentence: amounts of money, and customer names,
// which Mihak always writes in capitals as in the passport. Pure.
const MAIN = /AED \d[\d,]*(?:\.\d+)?|[A-Z][A-Z'-]+(?: [A-Z][A-Z'-]+)+/g;

export function cutHighlights(text: string): { text: string; main: boolean }[] {
  const parts: { text: string; main: boolean }[] = [];
  let end = 0;
  for (const m of text.matchAll(MAIN)) {
    if (m.index > end) parts.push({ text: text.slice(end, m.index), main: false });
    parts.push({ text: m[0], main: true });
    end = m.index + m[0].length;
  }
  if (end < text.length) parts.push({ text: text.slice(end), main: false });
  return parts;
}
