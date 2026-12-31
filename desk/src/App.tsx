import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ChartNoAxesColumn, PanelLeftOpen, X } from "lucide-react";
import "./App.css";
import { useDesk } from "./lib/useDesk";
import { HOME, isTauri, usageHistory, windowNew, onNotice } from "./lib/backend";
import { toSession } from "./lib/useTauriDesk";
import type { Session } from "./lib/types";
import Sidebar from "./components/Sidebar";
import PaneGrid from "./components/PaneGrid";
import NewPaneMenu from "./components/NewPaneMenu";
import UsageView from "./components/UsageView";
import SettingsMenu from "./components/SettingsMenu";
import ShortcutHelp from "./components/ShortcutHelp";
import { isReloadKey, matchDigit, matchShortcut } from "./lib/shortcuts";
import { addRecentFolder, dropRecentFolder, loadNewPane, loadReadAt, loadRecentFolders, loadRestorePanes, markRead, saveReadAt, saveRestorePanes, loadSidebarWidth, loadTheme, saveTheme, saveNewPane, saveSidebarWidth, useStored } from "./lib/uiSettings";
import type { AgentKind, PaneView } from "./lib/types";
import { recentFolders } from "./mock/sessions";
import { TermCtx, loadTerm, saveTerm } from "./lib/termSettings";
import { applyTheme } from "./lib/theme";
import { usePaneLayout } from "./lib/usePaneLayout";
import { focusPaneInput, nextFocus, shouldMarkRead } from "./lib/focus";

export default function App() {
  const [seedFolders] = useState(() => (isTauri ? [HOME] : recentFolders)); // HOME is only set once initBackend has run
  // Settings are shared with other windows: read them live, write only on a change, starting from the stored value.
  const newPane = useStored("perch.newPane", () => loadNewPane(seedFolders[0]));
  const restorePanes = useStored("perch.restorePanes", loadRestorePanes);
  const d = useDesk(newPane.view);
  const [collapsed, setCollapsed] = useState(false);
  const [usage, setUsage] = useState(() => window.location.hash.startsWith("#usage")); // #usage opens the usage view directly
  const [history, setHistory] = useState<Session[]>([]);
  useEffect(() => { // a clicked notification goes to a pane: leave the usage view
    if (!isTauri) return;
    const off = onNotice(() => setUsage(false));
    return () => { off.then((f) => f()); };
  }, []);
  useEffect(() => {
    if (!isTauri) return;
    if (!usage) { setHistory([]); return; }
    let dead = false;
    usageHistory().then((h) => { if (!dead) setHistory(h.map((s) => toSession(s))); }, console.error);
    return () => { dead = true; };
  }, [usage]);
  const usageSessions = isTauri && history.length ? [...history.filter((h) => !d.sessions.some((s) => s.sessionId === h.sessionId)), ...d.sessions.map((s) => (s.usage ? s : { ...s, usage: history.find((h) => h.sessionId === s.sessionId)?.usage ?? null }))] : d.sessions;
  const [help, setHelp] = useState(false);
  const term = useStored("perch.terminal", loadTerm);
  const theme = useStored("perch.theme", loadTheme);
  useEffect(() => applyTheme(theme), [theme]);
  const [width, setWidth] = useState(loadSidebarWidth);
  useEffect(() => saveSidebarWidth(width), [width]);
  const folders = useStored("perch.recentFolders", () => loadRecentFolders(seedFolders));
  // anything that shows a pane leaves the usage view first: the panes are hidden under it
  const open = (agent: AgentKind, cwd: string, view: PaneView) => { setUsage(false); d.addPane(agent, cwd, view).then((ok) => { if (ok) addRecentFolder(seedFolders, cwd); }); };
  const chooseFolder = (cwd: string) => { saveNewPane({ ...loadNewPane(seedFolders[0]), cwd }); addRecentFolder(seedFolders, cwd); };
  const removeFolder = (cwd: string) => dropRecentFolder(seedFolders, cwd);
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageW, setStageW] = useState(0); // 0 = not measured yet; the layout waits for a real width
  useLayoutEffect(() => {
    const el = stageRef.current!;
    const measure = () => { if (el.clientWidth > 0) setStageW(el.clientWidth); };
    measure(); // before first paint
    const ro = new ResizeObserver(measure); // hidden (usage view) reports 0: keep the last width
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const paneIds = d.panes.map((p) => p.id);
  const { layout, sizes, resize: resizePanes, move: movePaneTo, order: visualOrder } = usePaneLayout(d.restored ? paneIds : [], stageW);
  // keyboard pane navigation follows what is on screen: column by column, top to bottom
  const visual = d.panes.length ? visualOrder.filter((id) => paneIds.includes(id)) : [];
  const [maxId, setMaxId] = useState<string | null>(null);
  // derived, so the maximized box never outlives its pane, its focus or the second pane
  const maximized = maxId && maxId === d.focusedPaneId && paneIds.length > 1 && paneIds.includes(maxId) ? maxId : null;
  useEffect(() => { if (maxId && !maximized) setMaxId(null); }, [maxId, maximized]);
  const { focusPane } = d; // stable in both desks, so Pane's memo holds
  const toggleMax = useCallback((id: string) => { focusPane(id); setMaxId((m) => (m === id ? null : id)); }, [focusPane]);
  // focus moves on when the focused pane goes away (closed, or its process exited)
  const last = useRef<{ focused: string | null; order: string[] }>({ focused: null, order: [] });
  useEffect(() => {
    const { focused, order } = last.current;
    last.current = { focused: d.focusedPaneId, order: visual };
    if (!focused || paneIds.includes(focused) || (d.focusedPaneId !== null && d.focusedPaneId !== focused)) return;
    const next = nextFocus(order, focused, visual);
    if (next) d.focusPane(next);
  });
  const focusedRef = useRef(d.focusedPaneId);
  focusedRef.current = d.focusedPaneId;
  // a frame later: the pane is focused and visible by then
  const refocus = useCallback(() => { requestAnimationFrame(() => { if (focusedRef.current) focusPaneInput(focusedRef.current); }); }, []);
  useEffect(() => { if (usage) return refocus; }, [usage, refocus]); // cleanup = the usage view just closed
  const focusedSessionId = d.panes.find((p) => p.id === d.focusedPaneId)?.sessionId;
  useEffect(() => { // a result is read once its pane has focus in front of the user
    const s = focusedSessionId ? d.sessions.find((x) => x.sessionId === focusedSessionId) : undefined;
    const readAt = loadReadAt();
    if (shouldMarkRead(s, readAt, d.now, document.hasFocus(), usage)) saveReadAt(markRead(readAt, s.sessionId, d.now));
  }, [focusedSessionId, d.now, d.sessions, usage]);
  const show = (paneId: string) => { setUsage(false); d.focusPane(paneId); refocus(); };
  const hotkey = useRef<(e: KeyboardEvent) => void>(() => {});
  hotkey.current = (e) => {
    // no stopPropagation: the terminal still gets ^R
    if (isTauri && import.meta.env.PROD && isReloadKey(e)) e.preventDefault();
    const id = matchShortcut(e);
    if (!id) {
      const n = matchDigit(e);
      if (n !== null && visual[n]) { e.preventDefault(); e.stopPropagation(); show(visual[n]); }
      return;
    }
    e.preventDefault(); e.stopPropagation();
    if (id === "new") open(newPane.agent, newPane.cwd, newPane.view);
    else if (id === "search") { flushSync(() => setCollapsed(false)); document.getElementById("session-search")?.focus(); } // flushSync: the sidebar must be mounted before focusing
    else if (id === "close") { if (usage) setUsage(false); else if (d.focusedPaneId) d.closePane(d.focusedPaneId); }
    else if (id === "window") { if (isTauri) windowNew().catch(console.error); }
    else if (id === "next" || id === "prev") {
      const n = visual.length;
      if (!n) return;
      const i = visual.indexOf(d.focusedPaneId ?? "");
      const j = i < 0 ? (id === "next" ? 0 : n - 1) : (i + (id === "next" ? 1 : -1) + n) % n;
      show(visual[j]);
    }
    else if (id === "sidebar") setCollapsed((c) => !c);
    else if (id === "usage") setUsage((u) => !u);
    else if (id === "max") { if (d.focusedPaneId && paneIds.length > 1) { setUsage(false); toggleMax(d.focusedPaneId); } }
    else if (id === "help") setHelp((h) => !h);
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => hotkey.current(e);
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, []);
  useEffect(() => { // the packaged app's context menu offers Reload; keep it only where copy and paste need it
    if (!isTauri || !import.meta.env.PROD) return;
    const h = (e: MouseEvent) => {
      if (!(e.target as Element).closest("input, textarea, [contenteditable]:not([contenteditable=false]), .xterm") && !window.getSelection()?.toString()) e.preventDefault();
    };
    window.addEventListener("contextmenu", h);
    return () => window.removeEventListener("contextmenu", h);
  }, []);
  return (
    <TermCtx.Provider value={term}>
    <div className="app">
      <header className="topbar">
        {collapsed && <button className="icon-btn" aria-label="Expand sidebar" onClick={() => setCollapsed(false)}><PanelLeftOpen size={16} strokeWidth={1.5} /></button>}
        <img src="/icon.svg" alt="" width={18} height={18} /><span className="app-name">Perch</span>
        <span className="muted">{`${d.panes.length} open`}</span>
        <span className="grow" />
        <button className={`icon-btn${usage ? " on" : ""}`} aria-label="Token usage" aria-pressed={usage} title="Token usage" onClick={() => setUsage((u) => !u)}><ChartNoAxesColumn size={16} strokeWidth={1.5} /></button>
        <ShortcutHelp open={help} onOpenChange={setHelp} />
        <SettingsMenu theme={theme} onTheme={saveTheme} value={term} onChange={saveTerm} pane={newPane} onPane={saveNewPane} folders={folders} restorePanes={restorePanes} onRestorePanes={saveRestorePanes} />
        <NewPaneMenu variant="bar" defaults={newPane} folders={folders} onAdd={open} onDefaults={saveNewPane} onChooseFolder={chooseFolder} onRemoveFolder={removeFolder} />
      </header>
      {d.openError && (
        <div className="open-error" role="alert">
          <span className="ellipsis" title={d.openError}>세션을 열지 못했습니다: {d.openError}</span>
          <button className="icon-btn" aria-label="Dismiss" onClick={d.dismissError}><X size={14} strokeWidth={1.5} /></button>
        </div>
      )}
      <div className="main">
        {!collapsed && (
          <Sidebar sessions={d.sessions} panes={d.panes} now={d.now} focusedPaneId={d.focusedPaneId}
            onFocus={(id) => { setUsage(false); d.focusSession(id); refocus(); }} onSearchEscape={refocus} onApprove={d.approve} onStop={d.stop} onFork={(id) => { setUsage(false); d.fork(id); }} onClosePane={d.closePane} width={width} onResize={setWidth} onCollapse={() => setCollapsed(true)} onUsage={() => setUsage(true)} onNew={(cwd) => open(newPane.agent, cwd, newPane.view)}
            newSession={<NewPaneMenu variant="side" defaults={newPane} folders={folders} onAdd={open} onDefaults={saveNewPane} onChooseFolder={chooseFolder} onRemoveFolder={removeFolder} />} />
        )}
        <div className="stage" ref={stageRef} style={{ display: usage ? "none" : "flex" }}>
        <PaneGrid panes={d.panes} layout={layout} sizes={sizes} onSizes={resizePanes} onMove={movePaneTo} sessions={d.sessions} focusedPaneId={d.focusedPaneId}
          onFocus={d.focusPane} onClose={d.closePane} stopped={d.stopped} onStop={d.stop} onFocusSession={d.focusSession} maxId={maximized} onToggleMax={toggleMax} />
        </div>
        {usage && <UsageView sessions={usageSessions} now={d.now} onPick={(id) => {
          setUsage(false);
          const h = d.sessions.some((x) => x.sessionId === id) ? null : history.find((x) => x.sessionId === id);
          if (h) d.resume(h.agent, h.cwd, id); else d.focusSession(id); // history-only session: resume it
        }} onClose={() => setUsage(false)} />}
      </div>
    </div>
    </TermCtx.Provider>
  );
}
