/** Trims trailing sentence punctuation and unbalanced closers from a detected URL; returns "" unless it is http(s). */
export function cleanUrl(raw: string): string {
  let u = raw;
  for (;;) {
    const t = u.replace(/[.,;:!?'"\]}>]+$/, "");
    if (t.endsWith(")") && (t.match(/\(/g)?.length ?? 0) < (t.match(/\)/g)?.length ?? 0)) u = t.slice(0, -1);
    else if (t === u) break;
    else u = t;
  }
  return /^https?:\/\/[^\s/?#]/i.test(u) ? u : "";
}

/** The http(s) URL in `text` covering character index `i` (after trimming), or "". */
export function urlAt(text: string, i: number): string {
  for (const m of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    const u = cleanUrl(m[0]);
    if (u && m.index <= i && i < m.index + u.length) return u;
  }
  return "";
}
