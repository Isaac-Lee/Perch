import { displayState, sessionTitle, waitingOnYou } from "./groups";
import { folderName } from "../mock/sessions";
import type { Session } from "./types";
import type { NotifyPrefs } from "./uiSettings";

export type Notice = { sessionId: string; kind: "done" | "needs"; key: string; title: string; body: string };

/** What this session's current state would announce; the key changes only when the state does. */
export function noticeOf(s: Session, now: number): Notice | null {
  const kind = waitingOnYou(s, now) ? "needs" : displayState(s, now) === "done" ? "done" : null;
  if (!kind) return null;
  return {
    sessionId: s.sessionId, kind, key: [s.sessionId, kind, s.since, s.pending?.id ?? ""].join(":"),
    title: sessionTitle(s) || folderName(s.cwd) || s.agent,
    body: kind === "needs" ? s.pending?.text || s.ask || "답을 기다리고 있습니다" : s.reply || "작업이 끝났습니다",
  };
}

/** New notices since `startedAt` (unix seconds). Every one is added to `seen`, shown or not, so nothing fires late. */
export function newNotices(sessions: Session[], seen: Set<string>, startedAt: number, prefs: NotifyPrefs, now: number): Notice[] {
  return sessions.flatMap((s) => {
    const closed = `closed:${s.sessionId}`;
    if (s.state === "closed") { seen.add(closed); return []; }
    const reopened = seen.delete(closed); // closed -> idle is a resume, not a finished turn
    const n = noticeOf(s, now);
    if (!n || seen.has(n.key)) return [];
    seen.add(n.key);
    return s.since >= startedAt && prefs[n.kind] && !(reopened && n.kind === "done") ? [n] : [];
  });
}
