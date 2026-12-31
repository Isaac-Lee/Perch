import { useRef } from "react";
import { GitBranch, Maximize2, Minimize2, Network, Square, X } from "lucide-react";
import { ThinkingOrb } from "thinking-orbs";
import { useIsLight } from "../lib/theme";
import type { Pane, Session } from "../lib/types";
import { displayState, sessionTitle } from "../lib/groups";
import { fmtElapsed } from "../lib/format";
import { activityOf } from "../lib/orbState";
import { paneIcon } from "../lib/paneIcon";
import { agentName } from "./SessionRow";
import { tickMs, useNow } from "../lib/useNow";
import { formatShortcut } from "../lib/shortcuts";

// One toggle per press, on whichever event arrives first: with the terminal focused WKWebView may give it the mousedown
// and the button only the click. preventDefault keeps the keyboard in the terminal or chat box.
function usePress(toggle?: () => void) {
  const handled = useRef(false);
  return {
    onMouseDown: (e: React.MouseEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      handled.current = true;
      // cleared after the press even if its click lands elsewhere
      window.addEventListener("mouseup", () => setTimeout(() => { handled.current = false; }, 0), { once: true, capture: true });
      toggle?.();
    },
    onClick: (e: React.MouseEvent) => { e.stopPropagation(); if (!handled.current) toggle?.(); },
  };
}

export default function PaneHeader({ pane, session, focused, onClose, onStop, dragging, onDragStart, graph, max }: { pane: Pane; session?: Session; focused: boolean; onClose: () => void; onStop: () => void; dragging?: boolean; onDragStart?: (e: React.PointerEvent<HTMLElement>) => void; /** subagent graph toggle; undefined hides the button */ graph?: { open: boolean; running: number; onToggle: () => void }; /** maximize toggle; undefined hides the button */ max?: { on: boolean; toggle: () => void } }) {
  const light = useIsLight();
  const graphPress = usePress(graph?.onToggle);
  const maxPress = usePress(max?.toggle);
  const now = useNow(tickMs(session?.state));
  const st = session ? displayState(session, now) : null;
  const title = session ? sessionTitle(session) : "";
  const waiting = st === "approval" || st === "question" || st === "reply";
  return (
    <div className={`pane-head${focused ? " focused" : ""}${dragging ? " dragging" : ""}`} onPointerDown={onDragStart}>
      {(st === "plain" || st === "ready") && <span className="dot" />}
      {st === "done" && <span className="dot ok" />}
      {waiting && <span className="dot warn" title={st === "approval" ? "Needs approval" : st === "reply" ? "Reply needed" : "Question"} />}
      {(() => { const { Icon, title } = paneIcon(pane.agent, pane.view); return <span className="pane-view" title={title}><Icon size={14} strokeWidth={1.5} /></span>; })()}
      <span className="pane-title">{agentName(pane.agent)} · {pane.title}</span>
      {title && title !== pane.title && <span className="pane-sub" title={title}>{title}</span>}
      {pane.branch && <span className="branch"><GitBranch size={13} strokeWidth={1.5} /><span className="ellipsis">{pane.branch}</span></span>}
      <span className="grow" />
      {(st === "running" || st === "thinking" || st === "tool") && session && (() => { const a = activityOf(st, session.tool); return (
        <span className="think" title={session.toolDetail || undefined}>
          <ThinkingOrb state={a.orb} size={20} theme={light ? "light" : "dark"} />
          <span className="ellipsis">{a.label} {fmtElapsed(Math.max(0, now - session.since))}</span>
        </span>
      ); })()}
      {graph && <button className={`stop-btn${graph.open ? " on" : ""}`} aria-label="Subagents" aria-pressed={graph.open} title="서브에이전트·백그라운드 작업 보기" {...graphPress}><Network size={14} strokeWidth={1.5} />{graph.running > 0 && graph.running}</button>}
      {(st === "running" || st === "thinking" || st === "tool") && (
        <button className="stop-btn" aria-label="Stop" title="진행 중인 작업을 멈춥니다." onClick={(e) => { e.stopPropagation(); onStop(); }}><Square size={14} strokeWidth={1.5} /><span className="stop-text">Stop</span></button>
      )}
      {max && (
        <button className="icon-btn" aria-label={max.on ? "Restore" : "Maximize"} aria-pressed={max.on} title={`${max.on ? "원래 배치로 돌아갑니다." : "이 칸을 크게 봅니다."} (${formatShortcut("max")})`} {...maxPress}>
          {max.on ? <Minimize2 size={14} strokeWidth={1.5} /> : <Maximize2 size={14} strokeWidth={1.5} />}
        </button>
      )}
      <button className="icon-btn" aria-label="Close" onClick={onClose}><X size={16} strokeWidth={1.5} /></button>
    </div>
  );
}
