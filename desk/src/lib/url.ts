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
