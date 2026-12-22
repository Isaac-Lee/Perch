import { useEffect, useRef } from "react";
import { WINDOW, isTauri, notifySession, onNotice, type PaneInfo, type SessionInfo } from "./backend";
import { newNotices } from "./notify";
import { loadNotify } from "./uiSettings";
import { toSession } from "./useTauriDesk";

/** Desktop notifications for this window's sessions and for those with no pane (the backend drops repeats). */
export function useNotify(sInfos: SessionInfo[], infos: PaneInfo[], focusedPaneId: string | null, focusSession: (id: string) => void) {
  const startedAt = useRef(0);
  const seen = useRef(new Set<string>());

  useEffect(() => {
    if (!isTauri) return;
    const now = Math.floor(Date.now() / 1000);
    startedAt.current ||= now; // first run = mount
    const byId = new Map(infos.map((i) => [i.id, i]));
    const pane = new Map(sInfos.map((s) => [s.sessionId, s.paneId ? byId.get(s.paneId) : undefined]));
    for (const n of newNotices(sInfos.map((s) => toSession(s)), seen.current, startedAt.current, loadNotify(), now)) {
      const p = pane.get(n.sessionId);
      if (p && (p.window !== WINDOW || (document.hasFocus() && focusedPaneId === p.id))) continue;
      notifySession(n.sessionId, n.key, n.title, n.body, n.kind === "needs").catch(console.error);
    }
  }, [sInfos, infos, focusedPaneId]); // reruns on focus are harmless: seen keys never fire again

  useEffect(() => {
    if (!isTauri) return;
    const off = onNotice(focusSession);
    return () => { off.then((f) => f()); };
  }, [focusSession]);
}
