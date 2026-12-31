import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, CornerDownLeft, Paperclip, Plus, Square } from "lucide-react";
import { applyCompletion, EFFORT_LEVELS, enterAction, historyStep, modelLabel, withFiles } from "../lib/composer";
import { isTauri, pickFiles } from "../lib/backend";
import { attachScrollReveal } from "../lib/useScrollReveal";
import { useAttachments } from "../lib/useAttachments";
import MdBackdrop, { mdKey, renumberAfterDelete } from "./MdBackdrop";

type Providers = { provider: string; providerName: string; models: string[] }[];
type SlashItem = { text: string; display?: string; meta?: string; kind?: string | null };
type SlashResult = { items: SlashItem[]; replaceFrom: number };

export default function ChatComposer({ running, disabled, focused, model, effort, draft, onDraftReplaced, history, onSend, onStop, onAttach, onListModels, onSetModel, onSetEffort, onCompleteSlash }: {
  model?: string;
  effort?: string;
  /** a returned message or prefill directive; applied whenever `n` changes */
  draft?: { text: string; n: number; attachments?: { path: string; mime: string; kept?: boolean }[] };
  /** a draft arrived over unsent text: the text it replaced */
  onDraftReplaced?: (old: string) => void;
  /** earlier prompts, newest first */
  history: string[];
  running: boolean;
  disabled: boolean;
  focused: boolean;
  onSend: (text: string, attachments: { path: string; mime: string; kept?: boolean }[]) => void;
  onStop: () => void;
  onAttach: (bytes: Uint8Array, mime: string) => Promise<{ path: string; mime: string }>;
  onListModels?: () => Promise<Providers>;
  onSetModel?: (provider: string, model: string) => Promise<void>;
  onSetEffort?: (effort: string) => Promise<void>;
  onCompleteSlash?: (text: string) => Promise<SlashResult>;
}) {
  const [text, setText] = useState("");
  const compRef = useRef<HTMLDivElement>(null);
  const { atts, files, setFiles, addPaths, uploading, err, setErr, remove, reset, append, onPaste, onPick, dropping } = useAttachments(onAttach, compRef, !disabled);
  const ref = useRef<HTMLTextAreaElement>(null);
  // one menu at a time: the model menu (loading / ready / error) or the effort menu
  const [menu, setMenu] = useState<"closed" | "loading" | "ready" | "error" | "effort">("closed");
  const [slash, setSlash] = useState<(SlashResult & { typed: string }) | null>(null);
  const [sel, setSel] = useState(0);
  const [histIdx, setHistIdx] = useState(-1); // mirror of hist.current.index for rendering
  const hist = useRef({ index: -1, saved: "" }); // Up/Down prompt browsing; index -1 = not browsing
  const caretEnd = useRef(false);
  const reqN = useRef(0);
  const completeRef = useRef(onCompleteSlash);
  completeRef.current = onCompleteSlash; // callers pass a new function every render; the debounce must not restart on it
  const slashRef = useRef<HTMLDivElement>(null);
  const effortRef = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState(12); // right offset of the open menu: its button's right edge
  const [composing, setComposing] = useState(false);
  const [providers, setProviders] = useState<Providers>([]);
  const [menuErr, setMenuErr] = useState("");
  const modelRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Grow with content up to 8 lines, then scroll.
  const fit = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    const cs = getComputedStyle(el);
    const line = parseFloat(cs.lineHeight) || 20;
    const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
    const max = line * 8 + pad;
    el.style.height = `${Math.min(el.scrollHeight, max)}px`;
    el.style.overflowY = el.scrollHeight > max ? "auto" : "hidden";
  }, []);
  useLayoutEffect(fit, [text, fit]);
  useLayoutEffect(() => { // after a history step, caret to the end
    const el = ref.current;
    if (caretEnd.current && el) { caretEnd.current = false; el.setSelectionRange(el.value.length, el.value.length); }
  }, [text]);
  // A width change re-wraps the text (also back to fewer lines); only width, so setting the height cannot loop the observer.
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let w = el.clientWidth;
    const ro = new ResizeObserver(() => { if (el.clientWidth !== w) { w = el.clientWidth; fit(); } });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit]);

  // Focus only on mount and on the false -> true transition, so a selection elsewhere in the pane is not stolen.
  useEffect(() => { if (focused) ref.current?.focus(); }, [focused]);

  useEffect(() => {
    if (menu === "closed") return;
    const away = (e: MouseEvent) => { const t = e.target as Node; if (!modelRef.current?.contains(t) && !effortRef.current?.contains(t) && !menuRef.current?.contains(t)) setMenu("closed"); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu("closed"); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [menu]);
  useEffect(() => { if ((running || disabled) && menu !== "closed") setMenu("closed"); }, [running, disabled, menu]);
  useEffect(() => {
    if (!draft?.n) return;
    if (draft.attachments) append(draft.attachments);
    if (draft.text || !draft.attachments) { // images alone leave the typed text as it is
      if (text.trim() && text !== draft.text) onDraftReplaced?.(text);
      hist.current = { index: -1, saved: "" }; setHistIdx(-1); setText(draft.text);
    }
    ref.current?.focus();
  }, [draft?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  // Slash popup: only for a single line starting with "/" and the caret at its end; debounced, stale answers dropped.
  useEffect(() => {
    const n = ++reqN.current;
    const el = ref.current;
    if (disabled || !completeRef.current || !text.startsWith("/") || hist.current.index !== -1 || text.includes("\n") || el?.selectionStart !== text.length) { setSlash(null); return; }
    const t = setTimeout(() => {
      completeRef.current?.(text).then((r) => {
        if (n !== reqN.current) return;
        setSlash(r.items.length ? { ...r, typed: text } : null);
        setSel(0);
      }, () => {});
    }, 120);
    return () => clearTimeout(t);
  }, [text, disabled]);
  const slashOpen = !!slash;
  useEffect(() => (slashRef.current ? attachScrollReveal(slashRef.current) : undefined), [slashOpen]);
  useEffect(() => { slashRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [sel, slash]);
  const accept = (it: SlashItem) => {
    if (!slash) return;
    setText(applyCompletion(text, it, slash.replaceFrom));
    setSlash(null); // a changed text re-queries (e.g. argument options); an unchanged one stays closed
    ref.current?.focus();
  };
  const msg = (x: unknown) => String((x as { message?: string })?.message ?? x).split(/\r?\n/)[0];
  const anchorTo = (btn: HTMLButtonElement | null) => { const c = compRef.current; if (c && btn) setAnchor(Math.max(12, c.getBoundingClientRect().right - btn.getBoundingClientRect().right)); };
  const toggleEffort = () => { anchorTo(effortRef.current); setMenu(menu === "effort" ? "closed" : "effort"); };
  const toggleMenu = () => {
    if (menu !== "closed" || !onListModels) { setMenu("closed"); return; }
    anchorTo(modelRef.current);
    setMenu("loading");
    onListModels().then((p) => { setProviders(p); setMenu("ready"); }, (x) => { setMenuErr(msg(x)); setMenu("error"); });
  };
  const pick = (provider: string, m: string) => {
    setMenu("closed");
    if (m === model) return;
    onSetModel?.(provider, m).then(() => setErr(null), (x) => setErr(`모델을 바꾸지 못했습니다: ${msg(x)}`));
  };

  const pickEffort = (lv: string) => {
    setMenu("closed");
    if (lv === effort) return;
    onSetEffort?.(lv).then(() => setErr(null), (x) => setErr(`추론 강도를 바꾸지 못했습니다: ${msg(x)}`));
  };

  const empty = !text.trim() && atts.length === 0 && files.length === 0;
  const send = () => {
    if (disabled || empty || uploading > 0) return;
    onSend(withFiles(text.trim(), files), atts.map(({ path, mime, kept }) => ({ path, mime, ...(kept ? { kept } : {}) })));
    hist.current = { index: -1, saved: "" }; setHistIdx(-1); setText(""); setFiles([]); reset(); setSlash(null);
  };

  const stopMode = running && empty;
  return (
    <div className={"chat-composer" + (dropping ? " dropping" : "")} ref={compRef}>
      {(uploading > 0 || err) && <div className="chat-composer-err">{uploading > 0 ? "이미지 올리는 중…" : err}</div>}
      {menu === "effort" && (
        <div className="menu chat-model-menu chat-effort-menu" role="menu" style={{ right: anchor }} ref={(el) => { menuRef.current = el; if (el) attachScrollReveal(el); }}>
          {EFFORT_LEVELS.map((lv) => (
            <button key={lv} className="menu-item" role="menuitemradio" aria-checked={lv === effort} onClick={() => pickEffort(lv)}>
              <span className="ellipsis">{lv}</span>{lv === effort && <Check className="check" size={16} strokeWidth={1.5} />}
            </button>
          ))}
        </div>
      )}
      {slash && (
        <div className="menu chat-slash-menu" role="listbox" ref={slashRef}>
          {slash.items.map((it, i) => (
            <button key={it.text + i} className={"menu-item chat-slash-item" + (i === sel ? " sel" : "")} role="option" aria-selected={i === sel}
              onMouseDown={(e) => e.preventDefault()} onClick={() => accept(it)}>
              <span className="chat-slash-name">{it.display || "/" + it.text}</span>
              {it.meta && <span className="chat-slash-meta">{it.meta}</span>}
              {it.kind === "skill" && <span className="chat-slash-tag">skill</span>}
            </button>
          ))}
        </div>
      )}
      {menu !== "closed" && menu !== "effort" && (
        <div className="menu chat-model-menu" role="menu" style={{ right: anchor }} ref={(el) => { menuRef.current = el; if (el) attachScrollReveal(el); }}>
          {menu === "loading" && <div className="menu-label">불러오는 중…</div>}
          {menu === "error" && <div className="menu-label">{menuErr}</div>}
          {menu === "ready" && providers.length === 0 && <div className="menu-label">사용할 수 있는 모델이 없습니다</div>}
          {menu === "ready" && providers.map((p) => (
            <div key={p.provider}>
              <div className="menu-label">{p.providerName}</div>
              {p.models.map((m) => (
                <button key={m} className="menu-item" role="menuitemradio" aria-checked={m === model} title={m} onClick={() => pick(p.provider, m)}>
                  <span className="ellipsis">{m}</span>{m === model && <Check className="check" size={16} strokeWidth={1.5} />}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
      <div className="chat-box" onMouseDown={(e) => { if (!(e.target instanceof HTMLElement && e.target.closest("button, textarea"))) { e.preventDefault(); ref.current?.focus(); } }}>
        {atts.length + files.length > 0 && (
          <div className="chat-thumbs">
            {atts.map((a) => (
              <div className="chat-thumb" key={a.key}>
                {a.url ? <img src={a.url} alt="" /> : <span className="chat-thumb-name" title={a.path}>{a.path.split(/[\\/]/).pop()}</span>}
                <button className="chat-thumb-x" aria-label="Remove attachment" onClick={() => remove(a)}>×</button>
              </div>
            ))}
            {files.map((f) => (
              <div className="chat-thumb" key={f} title={f}>
                <span className="chat-thumb-name">{f.split(/[\\/]/).pop()}</span>
                <button className="chat-thumb-x" aria-label="Remove file" onClick={() => setFiles((l) => l.filter((x) => x !== f))}>×</button>
              </div>
            ))}
          </div>
        )}
        <div className="chat-row">
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onChange={onPick} />
          <button className="chat-icon-btn" aria-label="Attach image" title="이미지 첨부" disabled={disabled} onClick={() => fileRef.current?.click()}><Plus size={16} strokeWidth={1.75} /></button>
          {isTauri && <button className="chat-icon-btn" aria-label="Attach file" title="파일 첨부 (경로만 보냅니다)" disabled={disabled}
            onClick={() => pickFiles().then((p) => addPaths(p), (x) => setErr(msg(x)))}><Paperclip size={15} strokeWidth={1.75} /></button>}
          <div className="chat-input">
          {!text && !composing && <span className="chat-ph" aria-hidden="true">메시지 입력 — Enter 전송, Shift+Enter 줄바꿈, / 명령</span>}
          <textarea
            ref={ref}
            aria-label="Message"
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            rows={1}
            value={text}
            placeholder=""
            onChange={(e) => { hist.current.index = -1; setHistIdx(-1); setText(e.target.value); renumberAfterDelete(e, text); }}
            onPaste={onPaste}
            onKeyDown={(e) => {
              const h = historyStep({
                key: e.key, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode,
                menuOpen: !!(slash && slash.typed === text), text, selectionStart: e.currentTarget.selectionStart, selectionEnd: e.currentTarget.selectionEnd,
                history, index: hist.current.index, saved: hist.current.saved,
              });
              if (h) { e.preventDefault(); hist.current = { index: h.index, saved: h.saved }; setHistIdx(h.index); caretEnd.current = true; setSlash(null); setText(h.text); return; }
              if (slash && slash.typed === text && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                const n = slash.items.length, it = slash.items[sel];
                if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setSel((sel + (e.key === "ArrowDown" ? 1 : n - 1)) % n); return; }
                if (e.key === "Escape") { e.preventDefault(); setSlash(null); return; }
                // Enter on an already complete command still sends
                const done = applyCompletion(text, it, slash.replaceFrom).trimEnd() === text.trimEnd();
                if ((e.key === "Tab" && !e.shiftKey) || (e.key === "Enter" && !e.shiftKey && !done)) { e.preventDefault(); accept(it); return; }
              }
              if (mdKey(e, true)) return;
              if (enterAction({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode }) === "send") { e.preventDefault(); send(); }
            }}
          />
          <MdBackdrop text={text} target={ref} />
          </div>
          {histIdx >= 0 && <span className="chat-hist" title="위/아래 화살표로 이전 요청 이동, 아래로 끝까지 내리면 작성 중이던 글로 돌아갑니다" aria-live="polite">기록 {histIdx + 1}/{history.length}</span>}
          <button className="chat-model" ref={modelRef} aria-haspopup="menu" aria-expanded={menu !== "closed" && menu !== "effort"} disabled={disabled || running || !onListModels}
            title={running ? "작업 중에는 모델을 바꿀 수 없습니다" : model ? "Model · " + model : "모델"} onClick={toggleMenu}>
            <span className="ellipsis">{model ? modelLabel(model) : "모델"}</span><ChevronDown size={12} strokeWidth={1.5} />
          </button>
          <button className="chat-model chat-effort" ref={effortRef} aria-haspopup="menu" aria-expanded={menu === "effort"} disabled={disabled || running || !onSetEffort}
            title={running ? "작업 중에는 추론 강도를 바꿀 수 없습니다" : "추론 강도 · " + (effort ?? "?")} onClick={toggleEffort}>
            <span className="ellipsis">{effort ?? "추론"}</span><ChevronDown size={12} strokeWidth={1.5} />
          </button>
          {stopMode
            ? <button className="chat-icon-btn" aria-label="Stop" title="중지" onClick={onStop}><Square size={12} strokeWidth={1.75} /></button>
            : <button className="chat-icon-btn chat-send" aria-label="Send" title="전송 (Enter)" onClick={send} disabled={empty || disabled || uploading > 0}><CornerDownLeft size={16} strokeWidth={1.75} /></button>}
        </div>
      </div>
    </div>
  );
}
