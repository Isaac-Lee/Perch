// Markdown-aware editing for the prompt textareas. Pure: text + selection in, the new text + selection out;
// null means "let the browser do its default".

export type Edit = { text: string; start: number; end: number };
export type Seg = { text: string; cls: "" | "marker" | "code" | "bold" };
export type MdLine = { kind: "fence" | "code" | "plain"; segs: Seg[] };

const FENCE = /^(\s*)(`{3,}|~{3,})(.*)$/;
// indent, marker, spacing, optional checkbox
const LIST = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(\[[ xX]\](?:[ \t]+|$))?/;

type Line = { s: string; at: number; kind: "open" | "code" | "close" | "plain"; closed?: boolean };

function scan(text: string): Line[] {
  let at = 0, fence = "", open: Line | null = null;
  return text.split("\n").map((s) => {
    const line: Line = { s, at, kind: "plain" };
    at += s.length + 1;
    const m = FENCE.exec(s);
    if (open) {
      if (m && m[2][0] === fence[0] && m[2].length >= fence.length && !m[3].trim()) {
        line.kind = "close"; open.closed = true; open = null;
      } else line.kind = "code";
    } else if (m && !(m[2][0] === "`" && m[3].includes("`"))) { // ```x``` on one line is inline code
      line.kind = "open"; fence = m[2]; open = line;
    }
    return line;
  });
}

const lineAt = (lines: Line[], pos: number) => {
  let i = lines.length - 1;
  while (i > 0 && lines[i].at > pos) i--;
  return i;
};

export function inFence(text: string, pos: number): boolean {
  const lines = scan(text), l = lines[lineAt(lines, pos)];
  if (l.kind === "code") return true;
  if (l.kind !== "open") return false;
  const m = FENCE.exec(l.s)!;
  return pos - l.at >= m[1].length + m[2].length;
}

export function newline(text: string, start: number, end: number): Edit | null {
  const t = text.slice(0, start) + text.slice(end); // a selection is replaced
  const lines = scan(t), l = lines[lineAt(lines, start)], col = start - l.at;
  const put = (ins: string, caret = ins.length, rest = t.slice(start)): Edit =>
    ({ text: t.slice(0, start) + ins + rest, start: start + caret, end: start + caret });
  if (l.kind === "open" && !l.closed && col === l.s.length) {
    const m = FENCE.exec(l.s)!;
    return put(`\n${m[1]}\n${m[1]}${m[2]}`, 1 + m[1].length);
  }
  if (inFence(t, start)) return put("\n" + /^[ \t]*/.exec(l.s.slice(0, col))![0]);
  const m = l.kind === "plain" ? LIST.exec(l.s) : null;
  if (!m || col < m[0].length) return null;
  if (!l.s.slice(m[0].length).trim()) // empty item: drop the marker, ending the list
    return { text: t.slice(0, l.at) + t.slice(l.at + l.s.length), start: l.at, end: l.at };
  const num = parseInt(m[2], 10);
  const marker = Number.isNaN(num) ? m[2] : `${num + 1}${m[2].slice(-1)}`;
  const ins = `\n${m[1]}${marker}${m[3]}${m[4] ? "[ ] " : ""}`;
  const r = put(ins, ins.length, t.slice(start).replace(/^[ \t]+/, ""));
  return renumber(r.text, r.start);
}

/** Tab / Shift+Tab (`out`). */
export function indent(text: string, start: number, end: number, out: boolean): Edit | null {
  const lines = scan(text);
  const first = lineAt(lines, start);
  let last = lineAt(lines, end);
  if (end > start && lines[last].at === end) last--; // ends at column 0: that line is not selected
  const sel = lines.slice(first, last + 1);
  const code = inFence(text, start);
  if (!code && !sel.some((l) => l.kind === "plain" && LIST.test(l.s))) return null;
  if (code && !out && start === end) return { text: text.slice(0, start) + "  " + text.slice(start), start: start + 2, end: start + 2 };
  const width = code ? 2 : 4;
  let res = text, a = start, b = end;
  for (const l of [...sel].reverse()) { // bottom up, so earlier offsets stay valid
    if (!l.s) continue;
    if (out) {
      const n = (code ? /^(\t| {1,2}|)/ : /^(\t| {1,4}|)/).exec(l.s)![0].length;
      res = res.slice(0, l.at) + res.slice(l.at + n);
      const back = (p: number) => (p > l.at ? p - Math.min(n, p - l.at) : p);
      a = back(a); b = back(b);
    } else {
      res = res.slice(0, l.at) + " ".repeat(width) + res.slice(l.at);
      if (a >= l.at) a += width;
      if (b >= l.at) b += width;
    }
  }
  if (code) return { text: res, start: a, end: b };
  const r = renumber(res, a, b);
  return renumber(r.text, r.end, r.start); // the other end may sit in another run (renumber returns them in order)
}

/** Renumber the ordered items of the non-blank run around `pos`; `pos` and `other` stay on their characters. */
export function renumber(text: string, pos: number, other = pos): Edit {
  const lines = scan(text), i = lineAt(lines, pos);
  // an unindented fence ends a list; an indented one belongs to its item
  const inRun = (l?: Line) => !!l && !!l.s.trim() && (l.kind === "plain" || /^[ \t]/.test(l.s));
  let a = pos, b = other, res = text;
  if (inRun(lines[i]) && lines[i].kind === "plain") {
    let from = i, to = i;
    while (inRun(lines[from - 1])) from--;
    while (inRun(lines[to + 1])) to++;
    const stack: { indent: number; num: number | null }[] = [];
    let shift = 0;
    for (const l of lines.slice(from, to + 1)) {
      const m = l.kind === "plain" ? LIST.exec(l.s) : null;
      if (!m) continue;
      const depth = m[1].replace(/\t/g, "    ").length;
      while (stack.length && stack[stack.length - 1].indent > depth) stack.pop();
      if (stack[stack.length - 1]?.indent !== depth) stack.push({ indent: depth, num: null });
      const level = stack[stack.length - 1];
      const old = /^\d+/.exec(m[2])?.[0];
      if (!old) { level.num = null; continue; }
      level.num = level.num !== null ? level.num + 1 : stack.length === 1 ? Number(old) : 1;
      const next = String(level.num);
      if (next === old) continue;
      const at = l.at + shift + m[1].length;
      res = res.slice(0, at) + next + res.slice(at + old.length);
      const move = (p: number) => (p >= at + old.length ? p + next.length - old.length : p > at ? at + Math.min(p - at, next.length) : p);
      a = move(a); b = move(b);
      shift += next.length - old.length;
    }
  }
  return { text: res, start: Math.min(a, b), end: Math.max(a, b) };
}

const INLINE = /(`[^`]+`)|(\*\*(?=[^\s*]).*?[^\s*]\*\*)/g;

/** Per line: its kind and the parts to tint. The parts join back to the line exactly. */
export function mdLines(text: string): MdLine[] {
  return scan(text).map(({ s, kind }) => {
    if (kind !== "plain") return { kind: kind === "code" ? "code" : "fence", segs: [{ text: s, cls: "" }] };
    const segs: Seg[] = [];
    const add = (t: string, cls: Seg["cls"] = "") => { if (t) segs.push({ text: t, cls }); };
    const m = LIST.exec(s);
    let done = 0;
    if (m) {
      const marker = (m[2] + m[3] + (m[4] ?? "")).trimEnd();
      add(m[1]); add(marker, "marker");
      done = m[1].length + marker.length;
    }
    const rest = s.slice(done);
    let at = 0;
    for (const x of rest.matchAll(INLINE)) {
      add(rest.slice(at, x.index)); add(x[0], x[1] ? "code" : "bold");
      at = x.index + x[0].length;
    }
    add(rest.slice(at));
    return { kind, segs };
  });
}
