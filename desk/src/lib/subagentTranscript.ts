import { useEffect, useRef, useState } from "react";
import { isTauri, subagentChildren, subagentTranscript } from "./backend";
import { callArgs, callContext, transcriptToItems, type ChatItem, type SubagentLive } from "./chatSession";

/** One stored message (src-tauri/src/transcript.rs), in the shape transcriptToItems reads raw rows. */
export interface TranscriptRow {
  /** shared by the copies compaction made of one message */ uid: string | null;
  role: string; content: string; tool_call_id: string | null; tool_name: string | null; tool_calls: any; reasoning: string | null; display_kind: string | null;
}
export interface TranscriptPage { rows: TranscriptRow[]; last: number; more: boolean }
export interface ChildInfo {
  id: string; sessionId: string; parentId: string | null; depth: number; goal: string; model: string; startedAt: number; endedAt: number | null; running: boolean;
  toolCount: number; input: number; output: number; error: string | null;
}

/** Appends new rows. A copy of a message already held is dropped, so the text stays where it was said; only a longer tool result
 *  replaces the held one, because Hermes shortens old results in place and keeps the full text in a later copy. */
export function addRows(held: TranscriptRow[], rows: TranscriptRow[]): TranscriptRow[] {
  let changed = false;
  const out = [...held], at = new Map(held.map((r, i) => [r.uid, i]));
  for (const r of rows) {
    const i = r.uid ? at.get(r.uid) : undefined;
    if (i === undefined) { if (r.uid) at.set(r.uid, out.length); out.push(r); changed = true; }
    else if (r.role === "tool" && r.content.length > out[i].content.length) { out[i] = r; changed = true; }
  }
  return changed ? out : held;
}

/** Chat items of a child's rows. While it runs, calls of its latest reply that have no result yet show as running tools. */
export function subagentItems(rows: TranscriptRow[], live: boolean): ChatItem[] {
  const items = transcriptToItems(rows);
  const at = live ? rows.findLastIndex((r) => r.role === "assistant") : -1;
  if (at < 0 || !Array.isArray(rows[at].tool_calls)) return items;
  const done = new Set(rows.slice(at + 1).map((r) => r.tool_call_id));
  for (const c of rows[at].tool_calls) {
    if (!c || done.has(c.id) || (c.call_id && done.has(c.call_id))) continue;
    items.push({ kind: "tool", id: `h${items.length}` /* the id its row gets once the result is stored, so an opened row stays open */, name: String(c.function?.name ?? ""), context: callContext(c.function?.arguments), status: "running", ...callArgs(c) });
  }
  return items;
}

/** A child's stored conversation, followed once a second while it runs. */
export function useTranscript(id: string, live: boolean) {
  const [rows, setRows] = useState<TranscriptRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const last = useRef(0);
  useEffect(() => {
    let dead = false, timer: ReturnType<typeof setTimeout> | undefined, again = 1; // a finished child is read twice: its last rows may land just after it ends
    const tick = async () => {
      try {
        for (let more = true; more;) {
          const p = await subagentTranscript(id, last.current);
          if (dead) return;
          last.current = p.last; more = p.more;
          setRows((r) => addRows(r, p.rows));
        }
        setLoaded(true); setError(null);
      } catch (e) { if (!dead) setError(e instanceof Error ? e.message : String(e)); }
      if (!dead && (live || again-- > 0)) timer = setTimeout(tick, live ? 1000 : 2000);
    };
    void tick();
    return () => { dead = true; clearTimeout(timer); };
  }, [id, live, nonce]);
  return { rows, loaded, error, retry: () => setNonce((n) => n + 1) };
}

export const childToLive = (c: ChildInfo, index: number, all: ChildInfo[]): SubagentLive => ({
  id: c.id, sessionId: c.sessionId, ...(c.parentId ? { parentId: c.parentId } : {}), depth: c.depth, index, count: all.length, goal: c.goal, model: c.model,
  status: c.running ? "running" : c.error != null ? "failed" : "done", ...(c.error ? { summary: c.error } : {}), tool: "", toolPreview: "", toolCount: c.toolCount, startAt: c.startedAt * 1000,
  ...(c.endedAt != null ? { durationSec: Math.max(0, c.endedAt - c.startedAt) } : {}), tokens: { in: c.input, out: c.output },
});

/** Children Hermes stored for a conversation. Read again when `tick` changes, and every 3 s while one of them runs. */
export function usePastSubagents(sessionId: string | null | undefined, tick: string): SubagentLive[] {
  const [got, setGot] = useState<{ sid: string; list: SubagentLive[] }>({ sid: "", list: [] });
  const running = got.sid === sessionId && got.list.some((a) => a.status === "running");
  useEffect(() => {
    if (!isTauri || !sessionId) return;
    let dead = false;
    const read = () => subagentChildren(sessionId).then((l) => {
      const list = l.map(childToLive);
      if (!dead) setGot((g) => (g.sid === sessionId && JSON.stringify(g.list) === JSON.stringify(list) ? g : { sid: sessionId, list }));
    }, () => {}); // no state.db or an older schema: only children seen live
    void read();
    const t = running ? setInterval(read, 3000) : undefined;
    return () => { dead = true; clearInterval(t); };
  }, [sessionId, tick, running]);
  return got.sid === sessionId ? got.list : NONE;
}
const NONE: SubagentLive[] = [];
