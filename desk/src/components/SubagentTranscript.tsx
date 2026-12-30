import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { ArrowLeft } from "lucide-react";
import { ThinkingOrb } from "thinking-orbs";
import { groupItems, type SubagentLive } from "../lib/chatSession";
import { subagentItems, useTranscript } from "../lib/subagentTranscript";
import { activityOf } from "../lib/orbState";
import { fmtElapsed } from "../lib/format";
import { fmtTok } from "../lib/usage";
import { useIsLight } from "../lib/theme";
import ChatMessage from "./ChatMessage";
import { SubagentDetail, active } from "./SubagentBlock";

const STATUS = { starting: "Starting", running: "Running", done: "Done", failed: "Failed" } as const;

/** Read-only conversation of one subagent, drawn with the chat view's own rows. */
export default function SubagentTranscript({ a, now, onBack }: { a: SubagentLive; now: number; onBack: () => void }) {
  const live = active(a), light = useIsLight();
  const { rows, loaded, error, retry } = useTranscript(a.sessionId ?? a.id, live);
  const items = useMemo(() => groupItems(subagentItems(rows, live)), [rows, live]);
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => { const el = box.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [items]);
  useEffect(() => { box.current?.focus({ preventScroll: true }); }, []); // arrow keys scroll, Escape goes back
  const secs = a.durationSec ?? (a.startAt != null && live ? (now - a.startAt) / 1000 : null);
  const tokens = a.tokens ? a.tokens.in + a.tokens.out : 0;
  const act = activityOf(a.tool ? "tool" : "thinking", a.tool);
  const empty = !items.length && (loaded || !!error);
  return (
    <>
      <div className="sg-view-head">
        <button className="icon-btn" aria-label="Back to graph" title="그래프로 돌아가기" onClick={onBack}><ArrowLeft size={16} strokeWidth={1.5} /></button>
        <div>
          <div className="sg-view-goal" title={a.goal}>{a.goal || a.id}</div>
          <div className="sg-view-meta">{[STATUS[a.status], a.model, secs != null && fmtElapsed(secs), tokens > 0 && fmtTok(tokens)].filter(Boolean).join(" · ")}</div>
        </div>
      </div>
      <div className="chat-scroll" ref={box} tabIndex={0} aria-label="Subagent conversation" onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 40; }}>
        <div className="chat-col">
          {items.map((i) => <ChatMessage key={i.id} item={i} />)}
          {!loaded && !error && <div className="chat-status">불러오는 중…</div>}
          {error && <div className="chat-status">대화를 불러오지 못했습니다: {error} <button className="btn" onClick={retry}>다시 시도</button></div>}
          {empty && !live && !error && <div className="chat-status">저장된 대화가 없습니다</div>}
          {(a.status === "failed" || (empty && (!live || a.summary || a.outputTail))) && <SubagentDetail a={a} />}
          {live && <div className="chat-live" role="status">
            <ThinkingOrb state={act.orb} size={20} theme={light ? "light" : "dark"} />
            <span className="chat-live-label">{[act.label, a.tool, a.toolPreview].filter(Boolean).join(" · ")}</span>
          </div>}
        </div>
      </div>
    </>
  );
}
