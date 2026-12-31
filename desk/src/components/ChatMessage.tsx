import { memo, useEffect, useRef, useState } from "react";
import { ChevronRight, Plus } from "lucide-react";
import { openUrl } from "../lib/backend";
import { fmtElapsed } from "../lib/format";
import { type Att, type ChatItem, type SubagentLive, type ToolGroup, type ToolItem, type UserActionState } from "../lib/chatSession";
import { imageMime, withFiles } from "../lib/composer";
import { highlight } from "../lib/highlight";
import { useAttachments } from "../lib/useAttachments";
import { Markdown, artLines, isArt, tidyArt, useCopy } from "../lib/markdown";
import SubagentBlock from "./SubagentBlock";
import MdBackdrop, { mdKey, renumberAfterDelete } from "./MdBackdrop";
import { clip, kvRows, resultCount, resultView, thoughtTitle, toolTitle } from "../lib/toolView";

export type ChatActions = {
  state: UserActionState;
  onRewind: () => void;
  onOverwrite: (text: string, attachments: Att[]) => void;
  onFork: (text: string, sendNow: boolean, attachments: Att[]) => void;
  onAttach: (bytes: Uint8Array, mime: string) => Promise<{ path: string; mime: string }>;
};

const STATUS = { running: "Running", done: "", error: "✕ Failed" } as const;

const Rows = ({ rows }: { rows: [string, string][] }) => rows.length ? <dl className="chat-kv">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl> : null;

/** Expanded view of one tool call: summary, arguments, inline diff, result. */
function ToolDetails({ t }: { t: ToolItem }) {
  const res = resultView(t.result, t.resultText);
  const shown = res.text ? tidyArt(clip(res.text, 2000)) : "";
  return (
    <div className="chat-tool-body">
      {t.summary && <div className="chat-tool-summary">{t.summary}</div>}
      <Rows rows={kvRows(t.args)} />
      {t.diff && <pre className="chat-tool-result"><code className="hljs-root" dangerouslySetInnerHTML={{ __html: highlight("diff", clip(t.diff, 20000)).html }} /></pre>}
      <Rows rows={res.rows} />
      {res.text && <pre className={"chat-tool-result" + (isArt(shown) ? " art" : "")}>{shown}</pre>}
    </div>
  );
}

/** User bubble: text plus hover/focus actions (rewind, edit, fork) with an inline confirm like SettingsMenu's restart ask. */
function UserBubble({ item, actions }: { item: Extract<ChatItem, { kind: "user" }>; actions?: ChatActions }) {
  const [mode, setMode] = useState<"" | "edit" | "ask-rewind" | "ask-overwrite">("");
  const [draft, setDraft] = useState(item.text);
  const a = actions?.state;
  const off = !a?.enabled, why = a?.reason, noFork = !a?.fork, forkWhy = a?.forkReason;
  const editRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const att = useAttachments(actions?.onAttach ?? (() => Promise.reject(new Error("연결되지 않았습니다"))), editRef, (mode === "edit" || mode === "ask-overwrite") && !off);
  const fileRef = useRef<HTMLInputElement>(null);
  const atts = att.atts.map(({ path, mime, kept }) => ({ path, mime, ...(kept ? { kept } : {}) }));
  const busy = (!draft.trim() && !att.atts.length && !att.files.length) || att.uploading > 0 || off;
  const done = () => { setMode(""); att.reset(); };
  const editing = mode === "edit" || mode === "ask-overwrite";
  useEffect(() => { // caret to the end once, when the editor opens
    const el = textRef.current;
    if (editing && el) { el.setSelectionRange(el.value.length, el.value.length); el.scrollTop = el.scrollHeight; }
  }, [editing]);
  const confirm = (go: () => void) => (
    <div className="chat-act-confirm" role="alert">
      <span>{a?.busy ? "진행 중인 작업을 멈추고, 이 메시지와 그 뒤 대화(대기 중인 메시지 포함)를 지웁니다. 되돌릴 수 없습니다" : "이 메시지와 그 뒤 대화가 지워집니다. 되돌릴 수 없습니다"}</span>
      <button className="btn" disabled={off || att.uploading > 0} title={off ? why : att.uploading > 0 ? "이미지를 올리는 중입니다" : undefined} onClick={() => { done(); go(); }}>확인</button>
      <button className="btn" onClick={() => setMode(mode === "ask-overwrite" ? "edit" : "")}>취소</button>
    </div>
  );
  return (
    <div className="chat-user">
      <div className="chat-bubble-wrap">
        {mode === "edit" || mode === "ask-overwrite" ? (
          <div className={"chat-edit" + (att.dropping ? " dropping" : "")} ref={editRef}>
            <div className="chat-edit-box">
              <textarea ref={textRef} className="chat-edit-text" value={draft} autoFocus rows={Math.min(8, draft.split("\n").length + 1)} onChange={(e) => { setDraft(e.target.value); renumberAfterDelete(e, draft); }} onPaste={att.onPaste} onKeyDown={(e) => { if (e.key === "Escape") done(); else mdKey(e, false); }} />
              <MdBackdrop text={draft} target={textRef} />
            </div>
            {(att.atts.length > 0 || att.files.length > 0 || att.uploading > 0 || att.err) && <div className="chat-thumbs">
              {att.atts.map((a) => (
                <div className="chat-thumb" key={a.key}>
                  {a.url ? <img src={a.url} alt="" /> : <span className="chat-thumb-name" title={a.path}>{a.path.split(/[\\/]/).pop()}</span>}
                  <button className="chat-thumb-x" aria-label="Remove attachment" onClick={() => att.remove(a)}>×</button>
                </div>
              ))}
              {att.files.map((f) => (
                <div className="chat-thumb" key={f} title={f}>
                  <span className="chat-thumb-name">{f.split(/[\\/]/).pop()}</span>
                  <button className="chat-thumb-x" aria-label="Remove file" onClick={() => att.setFiles((l) => l.filter((x) => x !== f))}>×</button>
                </div>
              ))}
              {(att.uploading > 0 || att.err) && <span className="chat-composer-err">{att.uploading > 0 ? "이미지 올리는 중…" : att.err}</span>}
            </div>}
            {mode === "ask-overwrite" ? confirm(() => actions?.onOverwrite(withFiles(draft, att.files), atts)) : (
              <div className="chat-act-row">
                <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onChange={att.onPick} />
                <button className="btn" aria-label="Attach image" title="이미지 첨부" disabled={off} onClick={() => fileRef.current?.click()}><Plus size={12} strokeWidth={1.75} /></button>
                <button className="btn" disabled={busy} title={off ? why : att.uploading > 0 ? "이미지를 올리는 중입니다" : "이 메시지부터 덮어씁니다"} onClick={() => setMode("ask-overwrite")}>여기서 덮어쓰기</button>
                <button className="btn" disabled={busy || noFork} title={noFork ? forkWhy : off ? why : att.uploading > 0 ? "이미지를 올리는 중입니다" : "새 세션으로 포크해 보냅니다"} onClick={() => { const a = atts; done(); actions?.onFork(withFiles(draft, att.files), true, a); }}>포크해서 보내기</button>
                <button className="btn" onClick={done}>취소</button>
              </div>
            )}
          </div>
        ) : (
          <div className={"chat-bubble" + (artLines(item.text.split("\n")) >= 2 ? " art" : "")}>{tidyArt(item.text)}{item.images?.length ? <div className="chat-bubble-img">이미지 {item.images.length}개</div> : null}</div>
        )}
        {a?.show && mode === "" && <div className="chat-acts">
          <button className="chat-act" disabled={off} title={off ? why : "이 메시지 직전으로 되감기"} onClick={() => setMode("ask-rewind")}>⟲ 되감기</button>
          <button className="chat-act" disabled={off} title={off ? why : "메시지 편집"} onClick={() => { setDraft(item.text); att.reset((item.images ?? []).map((path) => ({ path, mime: imageMime(path), kept: true })), true); setMode("edit"); }}>✎ 편집</button>
          <button className="chat-act" disabled={noFork} title={noFork ? forkWhy : "여기서 새 세션으로 포크"} onClick={() => actions?.onFork(item.text, false, [])}>⑂ 포크</button>
        </div>}
        {mode === "ask-rewind" && confirm(() => actions?.onRewind())}
      </div>
    </div>
  );
}

const BG_STATUS = { running: "Running", done: "Done", failed: "Failed" } as const;

/** A `/background` run: one compact row, click for the result. Never part of the parent turn. */
function BackgroundRow({ item }: { item: Extract<ChatItem, { kind: "background" }> }) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const running = item.status === "running";
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);
  const secs = running ? (item.startedAt != null ? Math.round((now - item.startedAt) / 1000) : null) : item.durationS ?? null;
  const parts = [`Background · ${item.text}`, BG_STATUS[item.status], secs != null ? fmtElapsed(Math.max(0, secs)) : ""].filter(Boolean);
  return (
    <div className={`chat-tool ${item.status === "failed" ? "error" : item.status}`}>
      <button className="chat-tool-row" onClick={() => setOpen(!open)} aria-expanded={open} title="다른 세션에서 실행 중인 백그라운드 작업입니다.">
        <ChevronRight className={"chat-chev" + (open ? " open" : "")} size={12} strokeWidth={1.75} />{parts.join(" · ")}
      </button>
      {open && (item.result ? <div className="chat-thought-body"><Markdown text={item.result} onLink={(u) => { openUrl(u).catch(console.error); }} /></div> : <div className="chat-thought-body">아직 결과가 없습니다.</div>)}
    </div>
  );
}

function AssistantMessage({ item }: { item: Extract<ChatItem, { kind: "assistant" }> }) {
  const [done, copy] = useCopy(item.text);
  return (
    <div className="chat-assistant">
      <Markdown text={item.text} onLink={(u) => { openUrl(u).catch(console.error); }} />
      {!item.streaming && item.text.trim() && <div className="chat-acts"><button type="button" className="chat-act" aria-live="polite" onClick={copy}>{done ? "복사됨" : "복사"}</button></div>}
    </div>
  );
}

function ChatMessage({ item, subagents, actions }: { item: ChatItem | ToolGroup; subagents?: Record<string, SubagentLive>; actions?: ChatActions }) {
  const [open, setOpen] = useState(false);
  switch (item.kind) {
    case "user":
      return <UserBubble item={item} actions={actions} />;
    case "assistant":
      return <AssistantMessage item={item} />;
    case "thought": {
      const title = thoughtTitle(item.text);
      const parts = ["생각", title, item.durationS ? fmtElapsed(item.durationS) : ""].filter(Boolean);
      return (
        <div className="chat-tool chat-thought">
          <button className="chat-tool-row" onClick={() => setOpen(!open)} aria-expanded={open}>
            <ChevronRight className={"chat-chev" + (open ? " open" : "")} size={12} strokeWidth={1.75} />{parts.join(" · ")}
          </button>
          {open && <div className="chat-thought-body"><Markdown text={item.text} onLink={(u) => { openUrl(u).catch(console.error); }} /></div>}
        </div>
      );
    }
    case "tool": {
      const count = item.status === "done" ? resultCount(item.result) : null;
      const parts = [toolTitle(item), count ? `${count}개` : "", STATUS[item.status], item.durationS != null ? `${item.durationS.toFixed(1)}s` : ""].filter(Boolean);
      return (
        <div className={`chat-tool ${item.status}`}>
          <button className="chat-tool-row" onClick={() => setOpen(!open)} aria-expanded={open}>
            <ChevronRight className={"chat-chev" + (open ? " open" : "")} size={12} strokeWidth={1.75} />{parts.join(" · ")}
          </button>
          {open && <ToolDetails t={item} />}
          {item.subagentIds?.length && subagents ? <SubagentBlock ids={item.subagentIds} subagents={subagents} /> : null}
        </div>
      );
    }
    case "tools": {
      const last = item.items[item.items.length - 1], failed = item.items.filter((t) => t.status === "error").length;
      const secs = item.items.every((t) => t.durationS != null) ? item.items.reduce((n, t) => n + (t.durationS ?? 0), 0) : null;
      return (
        <div className="chat-tool chat-tools">
          <button className="chat-tool-row" onClick={() => setOpen(!open)} aria-expanded={open}>
            <ChevronRight className={"chat-chev" + (open ? " open" : "")} size={12} strokeWidth={1.75} />
            {`도구 ${item.items.length}개 · ${toolTitle(last)}`}
            {failed > 0 && <span className="chat-tool-failed"> · 오류 {failed}</span>}
            {secs != null && ` · ${secs.toFixed(1)}s`}
          </button>
          {open && <div className="chat-tools-body">{item.items.map((t) => <ChatMessage key={t.id} item={t} />)}</div>}
        </div>
      );
    }
    case "background":
      return <BackgroundRow item={item} />;
    case "error":
      return <div className="chat-error">{item.text}</div>;
    case "system":
      return <div className="chat-system"><Markdown text={item.text} onLink={(u) => { openUrl(u).catch(console.error); }} /></div>;
  }
}

export default memo(ChatMessage);
