import { useCallback, useMemo, useRef } from "react";
import type { Pane as PaneT, Session } from "../lib/types";
import { boxes, colFracs, dragEdge, rowFracs, withFracs, type DropTarget, type Layout, type Sizes } from "../lib/grid";
import { usePaneDrag } from "../lib/usePaneDrag";
import { useBackgroundTasks } from "../lib/liveBackground";
import { isBackgroundId } from "../lib/groups";
import Pane from "./Pane";

// Every Pane stays a flat sibling in the same order (the `panes` order) so layout changes never remount a terminal;
// position is only an absolute left/top/right/bottom style, so each column can have its own row heights.
const MIN_W = 240, MIN_H = 120; // px a cell may be dragged down to
const edge = (f: number, lo: boolean) => (f <= 0 || f >= 1 ? 0 : `calc(${lo ? f * 100 : (1 - f) * 100}% + 0.5px)`); // 1px gap between neighbours
export default function PaneGrid({ panes, layout, sizes, onSizes, onMove, sessions, focusedPaneId, stopped, onFocus, onClose, onStop, onFocusSession, maxId, onToggleMax }: {
  panes: PaneT[]; layout: Layout; sizes: Sizes; onSizes: (s: Sizes) => void; onMove: (id: string, target: DropTarget) => void; sessions: Session[]; focusedPaneId: string | null; onFocus: (id: string) => void; onClose: (id: string) => void;
  stopped: Record<string, number>; onStop: (sessionId: string) => void; onFocusSession: (sessionId: string) => void;
  /** maximized pane, or null. The others keep their boxes and are only hidden, so nothing is resized or remounted. */
  maxId: string | null; onToggleMax: (id: string) => void;
}) {
  const tasks = useBackgroundTasks();
  const { cells, colEdges, rowEdges } = boxes(layout, sizes);
  const gridRef = useRef<HTMLDivElement>(null);
  // Drag the border after cell `i` of the columns (col = null) or of column `col`'s cells; double-click = equal split.
  const resize = (e: React.PointerEvent, col: number | null, i: number) => {
    e.preventDefault();
    const r = gridRef.current!.getBoundingClientRect(), horiz = col === null;
    const f0 = horiz ? colFracs(layout, sizes) : rowFracs(layout[col], sizes);
    const apply = (f: number[]) => onSizes(withFracs(layout, sizes, col, f));
    const move = (m: PointerEvent) => apply(dragEdge(f0, i, horiz ? (m.clientX - r.left) / r.width : (m.clientY - r.top) / r.height, horiz ? MIN_W / r.width : MIN_H / r.height));
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const equal = (col: number | null) => { const n = col === null ? layout.length : layout[col].length; onSizes(withFracs(layout, sizes, col, Array(n).fill(1 / n))); };
  const { drag, onPointerDown } = usePaneDrag(onMove);
  const down = useRef(onPointerDown); down.current = onPointerDown;
  const dragStart = useCallback((e: React.PointerEvent<HTMLElement>, id: string) => down.current(e, id), []);
  const byId = useMemo(() => new Map(sessions.map((s) => [s.sessionId, s])), [sessions]);
  const bgByPane = useMemo(() => {
    const bg = sessions.filter((s) => isBackgroundId(s.sessionId));
    return new Map(panes.map((p) => [p.id, bg.filter((s) => tasks.get(s.sessionId) === p.id || (!!p.sessionId && s.parentId === p.sessionId))]));
  }, [sessions, panes, tasks]);
  if (!panes.length) return <div className="grid-empty"><div className="empty-title">No open sessions</div><div className="empty-body">오른쪽 위 + 버튼으로 새 세션을 엽니다.</div></div>;
  return (
    <div className="grid" ref={gridRef}>
      {panes.map((p) => {
        const c = cells[p.id] ?? { x0: 0, x1: 1, y0: 0, y1: 1 };
        const max = p.id === maxId;
        return (
          <Pane key={p.id} pane={p}
            session={p.sessionId ? byId.get(p.sessionId) : undefined} onFocusSession={onFocusSession}
            bgSessions={bgByPane.get(p.id)!}
            focused={p.id === focusedPaneId} onFocus={onFocus} onClose={onClose}
            stopCount={stopped[p.sessionId ?? ""] ?? 0} onStop={onStop}
            dragging={drag?.id === p.id} onDragStart={maxId ? undefined : dragStart}
            maximized={max} hidden={!!maxId && !max} onToggleMax={panes.length > 1 ? onToggleMax : undefined}
            left={max ? 0 : edge(c.x0, true)} right={max ? 0 : edge(c.x1, false)} top={max ? 0 : edge(c.y0, true)} bottom={max ? 0 : edge(c.y1, false)} />
        );
      })}
      {!maxId && colEdges.slice(1, -1).map((x, i) => <div key={`c${i}`} className="grid-resize col" style={{ left: `calc(${x * 100}% - 3px)` }} role="separator" aria-orientation="vertical" aria-label="Resize columns" onPointerDown={(e) => resize(e, null, i)} onDoubleClick={() => equal(null)} />)}
      {!maxId && layout.flatMap((_, ci) => rowEdges[ci].slice(1, -1).map((y, i) => <div key={`r${ci}.${i}`} className="grid-resize row" style={{ top: `calc(${y * 100}% - 3px)`, left: `${colEdges[ci] * 100}%`, right: `${(1 - colEdges[ci + 1]) * 100}%` }} role="separator" aria-orientation="horizontal" aria-label="Resize rows" onPointerDown={(e) => resize(e, ci, i)} onDoubleClick={() => equal(ci)} />))}
      {drag?.box && <div className="drop-zone" style={drag.box} />}
    </div>
  );
}
