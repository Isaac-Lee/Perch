import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Import } from "lucide-react";
import { importList, importSessions, type ImportCandidate } from "../lib/backend";
import { folderKey, importable, matchSession, projectLabels, sessionTitle } from "../lib/groups";
import type { Session } from "../lib/types";
import { loadArchived, loadHiddenFolders, saveArchived, saveHiddenFolders } from "../lib/uiSettings";
import { useDismiss } from "../lib/useDismiss";
import { agentName } from "./SessionRow";

const MAX_SHOWN = 200;
const keyOf = (c: ImportCandidate) => `${c.agent}:${c.sessionId}`;
const folderOf = (c: ImportCandidate) => c.repoRoot ?? c.cwd;

/** Opener button and dialog for sessions made outside Perch. */
export default function ImportDialog({ sessions, now }: { sessions: Session[]; now: number }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(ref, open, close);
  return (
    <div className="menu-wrap" ref={ref}>
      <button className="icon-btn" aria-label="Import sessions" aria-haspopup="dialog" aria-expanded={open} title="Import sessions" onClick={() => setOpen((v) => !v)}><Import size={16} strokeWidth={1.5} /></button>
      {open && <Panel sessions={sessions} now={now} onDone={close} />}
    </div>
  );
}

/** Mounted only while open, so every opening lists afresh. */
function Panel({ sessions, now, onDone }: { sessions: Session[]; now: number; onDone: () => void }) {
  const [found, setFound] = useState<ImportCandidate[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  useEffect(() => { importList().then(setFound, (e) => { setFound([]); setError(String(e)); }); }, []);
  const list = useMemo(() => importable(found ?? [], sessions, new Set(loadArchived()), now), [found, sessions, now]);
  const labels = useMemo(() => projectLabels(list.map(folderOf).filter(Boolean)), [list]);
  const q = query.trim().toLowerCase();
  const matches = q ? list.filter((c) => matchSession(c, q)) : list;
  const shown = matches.slice(0, MAX_SHOWN);
  const chosen = list.filter((c) => picked.has(keyOf(c)));
  const allShown = shown.length > 0 && shown.every((c) => picked.has(keyOf(c)));
  const set = (cs: ImportCandidate[], on: boolean) => setPicked((p) => {
    const n = new Set(p);
    for (const c of cs) if (on) n.add(keyOf(c)); else n.delete(keyOf(c));
    return n;
  });
  const run = async () => {
    setBusy(true);
    setError("");
    try {
      await importSessions(chosen.map(({ agent, sessionId }) => ({ agent, sessionId })));
      // show what was just imported: un-hide its folder and un-archive it
      const keys = new Set(chosen.map((c) => (folderOf(c) ? folderKey(folderOf(c)) : "common")));
      const ids = new Set(chosen.map((c) => c.sessionId));
      saveHiddenFolders(loadHiddenFolders().filter((k) => !keys.has(k)));
      saveArchived(loadArchived().filter((id) => !ids.has(id)));
      onDone();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };
  return (
    <div className="menu import" role="dialog" aria-label="Import sessions">
      <div className="set-title">Import sessions</div>
      <input className="field" autoFocus placeholder="Filter" aria-label="Filter sessions" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="import-list">
        {!found && <div className="menu-help">세션을 읽는 중입니다…</div>}
        {found && !error && shown.length === 0 && <div className="menu-help">{q ? "일치하는 세션이 없습니다." : "가져올 세션이 없습니다."}</div>}
        {shown.map((c) => {
          const folder = folderOf(c);
          return (
            <label key={keyOf(c)} className="menu-item">
              <input type="checkbox" checked={picked.has(keyOf(c))} onChange={(e) => set([c], e.target.checked)} />
              <span className="import-text">
                <span className="ellipsis">{sessionTitle(c) || c.sessionId}</span>
                <span className="menu-help ellipsis" title={c.cwd}>
                  {[agentName(c.agent), folder && labels.get(folder), c.branch, c.lastUsed ? new Date(c.lastUsed * 1000).toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "short" }) : ""].filter(Boolean).join(" · ")}
                </span>
              </span>
            </label>
          );
        })}
      </div>
      {matches.length > MAX_SHOWN && <div className="menu-help">{matches.length}개 중 {MAX_SHOWN}개만 보입니다. 검색으로 좁히세요.</div>}
      {error && <div className="menu-help set-error" role="alert">{error}</div>}
      <div className="import-foot">
        <label className="menu-help"><input type="checkbox" checked={allShown} disabled={!shown.length} onChange={(e) => set(shown, e.target.checked)} /> Select all</label>
        <span className="grow" />
        <button className="btn" onClick={onDone}>Cancel</button>
        <button className="btn primary" disabled={!chosen.length || busy} onClick={run}>Import ({chosen.length})</button>
      </div>
    </div>
  );
}
