// Shared glue for the markdown-aware textareas: undo-safe edits, the key handling, and the highlight layer.
import { useLayoutEffect, useRef, type ChangeEvent, type KeyboardEvent, type RefObject } from "react";
import { indent, inFence, mdLines, newline, renumber, type Edit } from "../lib/mdEdit";

/** Never assigns el.value: that would drop the undo history. */
function applyEdit(el: HTMLTextAreaElement, next: Edit) {
  const old = el.value, text = next.text;
  if (old !== text) {
    let p = 0, s = 0;
    const max = Math.min(old.length, text.length);
    while (p < max && old[p] === text[p]) p++;
    while (s < max - p && old[old.length - 1 - s] === text[text.length - 1 - s]) s++;
    const mid = text.slice(p, text.length - s);
    el.setSelectionRange(p, old.length - s);
    // execCommand acts on the focused element only
    const ok = document.activeElement === el && (mid ? document.execCommand("insertText", false, mid) : document.execCommand("delete"));
    if (!ok) {
      el.setRangeText(mid, p, old.length - s, "end");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
  el.setSelectionRange(next.start, next.end);
}

/** Enter / Tab handling; true when the key was consumed. */
export function mdKey(e: KeyboardEvent<HTMLTextAreaElement>, enterSends: boolean): boolean {
  if (e.nativeEvent.isComposing || e.keyCode === 229 || e.ctrlKey || e.altKey || e.metaKey) return false;
  const el = e.currentTarget, { value, selectionStart: a, selectionEnd: b } = el;
  let next: Edit | null = null;
  if (e.key === "Tab") next = indent(value, a, b, e.shiftKey);
  else if (e.key === "Enter" && !(enterSends && !e.shiftKey && !inFence(value, a))) next = newline(value, a, b);
  if (!next) return false;
  e.preventDefault();
  applyEdit(el, next);
  return true;
}

/** Call from onChange with the previous value: deleting lines renumbers the list around the caret. */
export function renumberAfterDelete(e: ChangeEvent<HTMLTextAreaElement>, prev: string) {
  const input = e.nativeEvent as InputEvent, el = e.target;
  if (!input.inputType?.startsWith("delete") || input.isComposing) return;
  if (el.value.split("\n").length >= prev.split("\n").length) return;
  queueMicrotask(() => applyEdit(el, renumber(el.value, el.selectionStart, el.selectionEnd)));
}

/** Tint-only copy of the text behind the textarea, which still draws the glyphs (IME, caret, selection stay native).
    Render it after the textarea (its ref must be set first), inside a position:relative box. */
export default function MdBackdrop({ text, target }: { text: string; target: RefObject<HTMLTextAreaElement | null> }) {
  const ref = useRef<HTMLDivElement>(null);
  const lines = mdLines(text);
  const marked = lines.some((l) => l.kind !== "plain" || l.segs.some((s) => s.cls));
  const sync = () => {
    const el = target.current, layer = ref.current;
    if (!el || !layer) return;
    // client box, so a scrollbar narrows the layer too
    Object.assign(layer.style, { left: `${el.offsetLeft + el.clientLeft}px`, top: `${el.offsetTop + el.clientTop}px`, width: `${el.clientWidth}px`, height: `${el.clientHeight}px` });
    layer.scrollTop = el.scrollTop;
  };
  useLayoutEffect(sync);
  useLayoutEffect(() => {
    const el = target.current;
    if (!el) return;
    el.addEventListener("scroll", sync);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    ro?.observe(el);
    return () => { el.removeEventListener("scroll", sync); ro?.disconnect(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="md-backdrop" aria-hidden="true" ref={ref}>
      {marked && lines.map((l, i) => (
        <div key={i} className={l.kind === "plain" ? undefined : "md-bd-fence"}>
          {l.segs.map((s, j) => (s.cls ? <span key={j} className={"md-bd-" + s.cls}>{s.text}</span> : s.text))}
          {!l.segs.some((s) => s.text) && "\u200b"}
        </div>
      ))}
    </div>
  );
}
