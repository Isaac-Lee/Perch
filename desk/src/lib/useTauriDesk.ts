import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WINDOW, deskSnapshot, emitChatFork, emitChatStop, onFocusPane, onPanes, onSessions, paneClose, paneCreate, paneFocus, paneWrite, sessionApprove, sessionForceIdle, sessionsSnapshot, windowFocus, type PaneInfo, type SessionInfo } from "./backend";
import type { AgentKind, Pane, PaneView, Session } from "./types";
import { FOCUS_PANE_EVENT } from "./forkPrefill";
import { folderName } from "../mock/sessions";
import { useNotify } from "./useNotify";
import { loadOpenPanes, loadRestorePanes, saveOpenPanes } from "./uiSettings";

/** Agents whose saved conversation a new pane can continue. */
export const canResume = (a: AgentKind) => a === "hermes" || a === "omp";

// Reopen last run's panes once per app start, in the first window only, and only into an empty desk.
let restoring: Promise<void> | undefined;
const restoreOnce = () => restoring ??= (async () => {
  if (WINDOW !== "main" || !loadRestorePanes()) return;
  const [cur, ss] = await Promise.all([deskSnapshot(), sessionsSnapshot()]);
  if (cur.length) return;
  const known = new Set(ss.map((s) => s.sessionId));
  for (const p of loadOpenPanes()) {
    if (p.sessionId && !known.has(p.sessionId) && p.agent !== "omp") continue; // its state file is gone (omp has no hook, so may never have had one)
    // ponytail: shell/OpenCode panes reopen fresh in the same folder; a skipped or failed pane shifts later layout slots by one
    await paneCreate(p.agent, p.cwd, canResume(p.agent) ? p.sessionId ?? undefined : undefined, p.agent === "hermes" ? p.view : undefined).catch(console.error);
  }
})().catch(console.error);

const sec = () => Math.floor(Date.now() / 1000);
const stoppedNone: Record<string, number> = {};

export function toSession(s: SessionInfo, pane?: PaneInfo): Session {
  return {
    ...s, cwd: s.cwd || pane?.cwd || "", title: s.title ?? undefined, state: s.state as Session["state"],
    paneId: pane && pane.window === WINDOW ? pane.id : null,
    pending: s.pending as Session["pending"], todos: s.todos as Session["todos"],
  };
}

/** The pane showing a session: the state file's link, else (the poller has not linked it yet) the pane's own session or pane id. */
export function findPane(sessionId: string, sInfos: SessionInfo[], infos: PaneInfo[]): PaneInfo | undefined {
  const paneId = sInfos.find((s) => s.sessionId === sessionId)?.paneId;
  return infos.find((i) => i.id === paneId) ?? infos.find((i) => i.sessionId === sessionId) ?? infos.find((i) => i.id === sessionId);
}

export function useTauriDesk(hermesView: PaneView = "chat") {
  const hermesViewRef = useRef(hermesView);
  hermesViewRef.current = hermesView;
  const [now, setNow] = useState(sec);
  const [infos, setInfos] = useState<PaneInfo[]>([]);
  const [sInfos, setSInfos] = useState<SessionInfo[]>([]);
  const [focusedPaneId, setFocused] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const infosRef = useRef(infos);
  infosRef.current = infos;
  const sInfosRef = useRef(sInfos);
  sInfosRef.current = sInfos;

  useEffect(() => {
    const t = setInterval(() => setNow(sec()), 1000);
    let off = () => {};
    let dead = false;
    deskSnapshot().then((p) => { if (!dead) setInfos(p); }, console.error);
    onPanes((p) => setInfos(p)).then((u) => { if (dead) u(); else off = u; });
    let off3 = () => {};
    sessionsSnapshot().then((s) => { if (!dead) setSInfos(s); }, console.error);
    onSessions((s) => setSInfos(s)).then((u) => { if (dead) u(); else off3 = u; });
    let off2 = () => {};
    onFocusPane((id) => { if (infosRef.current.some((i) => i.id === id && i.window === WINDOW)) setFocused(id); })
      .then((u) => { if (dead) u(); else off2 = u; });
    return () => { dead = true; clearInterval(t); off(); off2(); off3(); };
  }, []);

  useEffect(() => {
    let dead = false;
    restoreOnce().then(() => deskSnapshot()).then((p) => { if (!dead) { setInfos(p); setRestored(true); } }, console.error);
    return () => { dead = true; };
  }, []);
  useEffect(() => { // first window remembers its panes; not before the restore above has finished
    if (restored && WINDOW === "main") saveOpenPanes(infos.filter((i) => i.window === WINDOW).map((i) => ({ agent: i.agent, cwd: i.cwd, view: i.view, sessionId: i.sessionId })));
  }, [infos, restored]);

  const panes = useMemo<Pane[]>(() => infos.filter((i) => i.window === WINDOW)
    .map((i) => ({ id: i.id, agent: i.agent, cwd: i.cwd, sessionId: i.sessionId ?? i.id, title: folderName(i.cwd), branch: i.branch, view: i.view })), [infos]);
  const sessions = useMemo<Session[]>(() => {
    const byId = new Map(infos.map((i) => [i.id, i]));
    const linked = sInfos.map((s) => toSession(s, s.paneId ? byId.get(s.paneId) : undefined));
    const known = new Set(sInfos.map((s) => s.sessionId));
    const plain = infos.filter((i) => !i.sessionId || !known.has(i.sessionId)).map((i): Session => ({
      agent: i.agent, sessionId: i.sessionId ?? i.id, cwd: i.cwd, repoRoot: i.repoRoot, branch: i.branch,
      state: "plain", since: i.createdAt, seen: i.createdAt, prompt: "", title: folderName(i.cwd), paneId: i.window === WINDOW ? i.id : null,
      pending: null, subagents: [], todos: [], steps: 0, tool: "", toolDetail: "", turnStart: null, usage: null,
    }));
    return [...linked, ...plain];
  }, [infos, sInfos]);

  useEffect(() => {
    const h = (e: Event) => setFocused((e as CustomEvent<string>).detail);
    window.addEventListener(FOCUS_PANE_EVENT, h);
    return () => window.removeEventListener(FOCUS_PANE_EVENT, h);
  }, []);
  useEffect(() => { setFocused((f) => (f && !infos.some((i) => i.id === f) ? null : f)); }, [infos]);

  const [openError, setOpenError] = useState<string | null>(null);
  const dismissError = useCallback(() => setOpenError(null), []);
  const opening = useRef(new Set<string>()); // sessions whose pane is still being created: a second click must not open them again
  const openPane = useCallback(async (agent: AgentKind, cwd: string, resume?: string, view?: PaneView, sessionId = resume) => {
    if (sessionId) {
      if (opening.current.has(sessionId)) return false;
      opening.current.add(sessionId);
    }
    try {
      setFocused(await paneCreate(agent, cwd, resume, agent === "hermes" ? view : undefined));
      setOpenError(null);
      return true;
    } catch (e) {
      console.error(e);
      setOpenError(String(e));
      return false;
    } finally {
      if (sessionId) opening.current.delete(sessionId);
    }
  }, []);
  const addPane = useCallback((agent: AgentKind, cwd: string, view?: PaneView) => openPane(agent, cwd, undefined, view), [openPane]);
  const closePane = useCallback((id: string) => { paneClose(id).catch(console.error); }, []);
  const focusPaneInfo = useCallback((info: PaneInfo) => {
    if (info.window === WINDOW) setFocused(info.id);
    else paneFocus(info.id).then(() => windowFocus(info.window)).catch(console.error);
  }, []);
  /** Shows a saved session: its pane if it has one, else a new pane for it. */
  const resume = useCallback((agent: AgentKind, cwd: string, sessionId: string) => {
    const info = findPane(sessionId, sInfosRef.current, infosRef.current);
    if (info) focusPaneInfo(info);
    // 에이전트별 resume은 백엔드 `pane_create`의 resume 처리에 추가한다. 그 전까지 다른 에이전트는 새 칸만 연다.
    else openPane(agent, cwd, canResume(agent) ? sessionId : undefined, hermesViewRef.current, sessionId);
  }, [focusPaneInfo, openPane]);
  const focusSession = useCallback((sessionId: string) => {
    const s = sInfosRef.current.find((x) => x.sessionId === sessionId);
    if (s) return resume(s.agent, s.cwd, sessionId);
    const info = findPane(sessionId, sInfosRef.current, infosRef.current);
    if (info) focusPaneInfo(info);
  }, [resume, focusPaneInfo]);
  useNotify(sInfos, infos, focusedPaneId, focusSession);
  const stop = useCallback((sessionId: string) => {
    const paneId = sInfosRef.current.find((x) => x.sessionId === sessionId)?.paneId ?? infosRef.current.find((i) => i.sessionId === sessionId)?.id ?? sessionId;
    if (infosRef.current.find((i) => i.id === paneId)?.view === "chat") emitChatStop(paneId).catch(console.error); // the chat pane resyncs with the gateway and clears the hook file itself
    else {
      paneWrite(paneId, "\x03").catch(console.error);
      sessionForceIdle(sessionId).catch(console.error); // TUI: no gateway socket here; clears a "working" row the interrupt left stuck
    }
  }, []);
  const fork = useCallback((sessionId: string) => { // sidebar fork: only chat panes (the row shows the button for those alone); the pane branches itself
    const paneId = sInfosRef.current.find((x) => x.sessionId === sessionId)?.paneId ?? infosRef.current.find((i) => i.sessionId === sessionId)?.id ?? sessionId;
    if (infosRef.current.find((i) => i.id === paneId)?.view === "chat") emitChatFork(paneId).catch(console.error);
  }, []);
  const approve = useCallback((sessionId: string, allow: boolean) => {
    sessionApprove(sessionId, allow).catch(() => focusSession(sessionId));
  }, [focusSession]);

  return { now, restored, sessions, panes, focusedPaneId, focusPane: setFocused, focusSession, resume, openError, dismissError, addPane, closePane, approve, stop, fork, stopped: stoppedNone };
}
