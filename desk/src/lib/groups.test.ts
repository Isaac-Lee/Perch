import { expect, test } from "vitest";
import { COMMON_LABEL, displayState, dropHiddenFolders, groupSessions, groupSummary, groupByStatus, isUnread, nestBackground, splitNeedsYou, matchSession, moveInOrder, shownSeconds, importable } from "./groups";
import type { Session } from "./types";

const NOW = 1_000_000;
let n = 0;
const mk = (o: Partial<Session> = {}): Session => ({
  agent: "hermes", sessionId: `s${n++}`, cwd: "", repoRoot: null, branch: null,
  state: "idle", since: NOW - 100, turnStart: null, steps: 0,
  tool: "", toolDetail: "", prompt: "", pending: null,
  subagents: [], todos: [], seen: NOW - 10, paneId: null, usage: null, ...o,
});

test("same-named repos get disambiguated labels, key is full path", () => {
  const g = groupSessions([mk({ repoRoot: "D:\\a\\app" }), mk({ repoRoot: "D:\\b\\app" })], NOW);
  expect(g.map((x) => x.label).sort()).toEqual(["app (a)", "app (b)"]);
  expect(g.map((x) => x.path).sort()).toEqual(["D:\\a\\app", "D:\\b\\app"]);
});

test("unique repo name stays plain; same repo shares one group", () => {
  const g = groupSessions([mk({ repoRoot: "D:\\x\\solo" }), mk({ repoRoot: "D:\\x\\solo" })], NOW);
  expect(g).toHaveLength(1);
  expect(g[0].label).toBe("solo");
  expect(g[0].sessions).toHaveLength(2);
});

test("null repoRoot goes to common group", () => {
  const g = groupSessions([mk()], NOW);
  expect(g[0]).toMatchObject({ key: "common", label: COMMON_LABEL, isCommon: true });
});

test("folder without a git repo gets its own group, keyed by cwd", () => {
  const g = groupSessions([mk({ cwd: "D:\\notes\\wiki" }), mk({ cwd: "D:\\notes\\wiki" }), mk({ cwd: "C:\\Users\\me" })], NOW);
  expect(g.map((x) => [x.path, x.label, x.isCommon]).sort()).toEqual([["C:\\Users\\me", "me", false], ["D:\\notes\\wiki", "wiki", false]]);
});

test("one folder spelled differently (slashes, drive case, trailing separator) is one group", () => {
  const g = groupSessions([mk({ cwd: "D:\\ysl\\perch-test" }), mk({ cwd: "d:/ysl/perch-test/" }), mk({ repoRoot: "D:/ysl/perch-test" })], NOW);
  expect(g).toHaveLength(1);
  expect(g[0]).toMatchObject({ label: "perch-test", path: "D:\\ysl\\perch-test" });
  expect(g[0].sessions).toHaveLength(3);
});

test("inner order by state then since", () => {
  const busy = mk({ repoRoot: "D:\\r\\busy", state: "running" });
  const a = mk({ repoRoot: "D:\\r\\wait", state: "idle", prompt: "x", since: NOW - 50 });
  const b = mk({ repoRoot: "D:\\r\\wait", state: "approval", since: NOW - 40 });
  const c = mk({ repoRoot: "D:\\r\\wait", state: "question", since: NOW - 30 });
  const d = mk({ repoRoot: "D:\\r\\wait", state: "tool", since: NOW - 20 });
  const e = mk({ repoRoot: "D:\\r\\wait", state: "tool", seen: NOW - 700, since: NOW - 900 });
  const f = mk({ repoRoot: "D:\\r\\wait", state: "closed", paneId: "p1" });
  const g1 = mk({ repoRoot: "D:\\r\\wait", state: "idle", prompt: "x", since: NOW - 90 });
  const rd = mk({ repoRoot: "D:\\r\\wait", state: "idle", since: NOW - 10 });
  const g = groupSessions([busy, a, b, c, d, e, f, g1, rd], NOW);
  expect(g.find((x) => x.label === "wait")!.sessions).toEqual([b, c, g1, a, d, rd, e, f]);
});

const R = "D:\\r\\sort";
const ids = (g: { sessions: Session[] }) => g.sessions.map((s) => s.sessionId);
const fx = () => {
  const a = mk({ repoRoot: R, title: "banana", seen: NOW - 30, state: "idle", prompt: "x", since: NOW - 10 });
  const b = mk({ repoRoot: R, title: "Apple 10", seen: NOW - 10, state: "approval" });
  const c = mk({ repoRoot: R, title: "apple 2", seen: NOW - 20, state: "idle", prompt: "x", since: NOW - 20 });
  const d = mk({ repoRoot: R, title: "", prompt: "", seen: NOW - 5 });
  return { a, b, c, d, all: [a, b, c, d] };
};

test("sort status (default) is the old order", () => {
  const { a, b, c, d, all } = fx();
  expect(ids(groupSessions(all, NOW)[0])).toEqual([b, c, a, d].map((s) => s.sessionId));
  expect(groupSessions(all, NOW, "status", ["s999"])[0].sessions).toEqual(groupSessions(all, NOW)[0].sessions);
});

test("sort recent: seen descending", () => {
  const { a, b, c, d, all } = fx();
  expect(ids(groupSessions(all, NOW, "recent")[0])).toEqual([d, b, c, a].map((s) => s.sessionId));
});

test("sort name: numeric, case-insensitive, empty last", () => {
  const { a, b, c, d, all } = fx();
  expect(ids(groupSessions(all, NOW, "name")[0])).toEqual([c, b, a, d].map((s) => s.sessionId));
});

test("sort manual: by order index, unknown ids ignored, new sessions after in status order", () => {
  const { a, b, c, d, all } = fx();
  const g = groupSessions(all, NOW, "manual", ["gone", a.sessionId, "gone2", c.sessionId]);
  expect(ids(g[0])).toEqual([a, c, b, d].map((s) => s.sessionId));
  expect(ids(groupSessions(all, NOW, "manual")[0])).toEqual(ids(groupSessions(all, NOW)[0]));
});

test("moveInOrder up, down, no-op, bounds, unknown", () => {
  const v = ["a", "b", "c", "d"];
  expect(moveInOrder(v, "c", 0)).toEqual(["c", "a", "b", "d"]);
  expect(moveInOrder(v, "a", 2)).toEqual(["b", "c", "a", "d"]);
  expect(moveInOrder(v, "b", 1)).toEqual(v);
  expect(moveInOrder(v, "b", -5)).toEqual(["b", "a", "c", "d"]);
  expect(moveInOrder(v, "b", 99)).toEqual(["a", "c", "d", "b"]);
  expect(moveInOrder(v, "zz", 1)).toEqual(v);
  expect(v).toEqual(["a", "b", "c", "d"]);
});

test("displayState: working state with no event for 10+ minutes is stale", () => {
  expect(displayState(mk({ state: "tool", seen: NOW - 601 }), NOW)).toBe("stale");
  expect(displayState(mk({ state: "tool", seen: NOW - 600 }), NOW)).toBe("tool");
  expect(displayState(mk({ state: "idle", seen: NOW - 5000 }), NOW)).toBe("ready");
  expect(displayState(mk({ state: "idle", prompt: "hi" }), NOW)).toBe("done");
});

test("done and ready are not counted as mine", () => {
  const [g] = groupSessions([mk({ prompt: "x" }), mk()], NOW);
  expect(groupSummary(g, NOW)).toEqual({ mine: 0, working: 0, unread: 1 });
});

test("plain sessions are neither mine nor working in groupSummary", () => {
  const [g] = groupSessions([mk({ state: "plain" })], NOW);
  expect(groupSummary(g, NOW)).toEqual({ mine: 0, working: 0, unread: 0 });
});

test("recent: closed or >24h goes to recent, >7d dropped, paneId always stays", () => {
  const closed = mk({ state: "closed" });
  const old = mk({ seen: NOW - 86401 });
  const gone = mk({ seen: NOW - 604801 });
  const pinned = mk({ state: "closed", seen: NOW - 604801, paneId: "p9" });
  const fresh = mk();
  const [g] = groupSessions([closed, old, gone, pinned, fresh], NOW);
  expect(g.sessions).toHaveLength(2);
  expect(g.sessions).toEqual(expect.arrayContaining([pinned, fresh]));
  expect(g.recent).toHaveLength(2);
  expect(g.recent).toEqual(expect.arrayContaining([closed, old]));
});

test("dismissed pane-less session goes to recent, one with a pane stays live", () => {
  const a = mk({ repoRoot: "D:/x/d" }), b = mk({ repoRoot: "D:/x/d" }), c = mk({ repoRoot: "D:/x/d", paneId: "p1" });
  const [g] = groupSessions([a, b, c], NOW, "status", [], new Set([a.sessionId, c.sessionId]));
  expect(g.sessions).toEqual(expect.arrayContaining([b, c]));
  expect(g.sessions).toHaveLength(2);
  expect(g.recent).toEqual([a]);
  expect(groupSessions([a], NOW)[0].sessions).toEqual([a]);
});

test("branch does not affect grouping", () => {
  const g = groupSessions([mk({ repoRoot: "D:\\x\\solo", branch: "main" }), mk({ repoRoot: "D:\\x\\solo", branch: "feature/login" })], NOW);
  expect(g).toHaveLength(1);
  expect(g[0].sessions).toHaveLength(2);
});

test("matchSession searches title, folder and branch only", () => {
  const s = mk({ title: "login fix", prompt: "unrelated words", cwd: "D:/Work/App", branch: "main", tool: "terminal" });
  expect(matchSession(s, "login")).toBe(true);
  expect(matchSession(s, "d:/work")).toBe(true);
  expect(matchSession(s, "login main")).toBe(true);
  expect(matchSession(s, "login zzz")).toBe(false);
  expect(matchSession(s, "terminal")).toBe(false);
  expect(matchSession(s, "unrelated")).toBe(false);
  expect(matchSession(s, "")).toBe(true);
  expect(matchSession(mk({ prompt: "fix login bug" }), "login")).toBe(true);
});

test("shownSeconds: done is frozen at lastTurn, working counts from turnStart, ready/plain blank", () => {
  const d = mk({ state: "idle", prompt: "p", lastTurn: 42 });
  expect([shownSeconds(d, NOW), shownSeconds(d, NOW + 500)]).toEqual([42, 42]);
  expect(shownSeconds(mk({ state: "idle", prompt: "p" }), NOW)).toBeNull();
  expect(shownSeconds(mk({ state: "tool", turnStart: NOW - 30, since: NOW - 5 }), NOW)).toBe(30);
  expect(shownSeconds(mk({ state: "approval", since: NOW - 7 }), NOW)).toBe(7);
  expect(shownSeconds(mk(), NOW)).toBeNull();
  expect(shownSeconds(mk({ state: "closed" }), NOW)).toBeNull();
});

test("reply: idle session whose last reply asks a question", () => {
  const r = mk({ repoRoot: "D:/r/rp", state: "idle", prompt: "x", asks: true, ask: "A로 할까요?", lastTurn: 7 });
  expect(displayState(r, NOW)).toBe("reply");
  expect(displayState(mk({ state: "idle", prompt: "x", asks: false }), NOW)).toBe("done");
  expect(displayState(mk({ state: "idle", asks: true }), NOW)).toBe("ready"); // no prompt: nothing was asked yet
  expect(displayState(mk({ state: "thinking", prompt: "x", asks: true }), NOW)).toBe("thinking");
  expect(shownSeconds(r, NOW)).toBe(7);
  // rank: question < reply < done
  const q = mk({ repoRoot: "D:/r/rp", state: "question" });
  const d = mk({ repoRoot: "D:/r/rp", state: "idle", prompt: "x" });
  const t = mk({ repoRoot: "D:/r/rp", state: "tool" });
  const g = groupSessions([d, t, r, q], NOW);
  expect(g[0].sessions).toEqual([q, r, d, t]);
  // counts as waiting on the user
  expect(groupSummary(g[0], NOW)).toEqual({ mine: 2, working: 1, unread: 2 });
});

test("isUnread: done/reply until read, again after a state change, never for other states", () => {
  const s = mk({ state: "idle", prompt: "x", since: NOW - 100 });
  expect(isUnread(s, {}, NOW)).toBe(true);
  expect(isUnread(s, { [s.sessionId]: NOW - 100 }, NOW)).toBe(false);
  expect(isUnread(s, { [s.sessionId]: NOW - 101 }, NOW)).toBe(true);
  expect(isUnread({ ...s, since: NOW - 5 }, { [s.sessionId]: NOW - 50 }, NOW)).toBe(true);
  expect(isUnread(mk({ state: "idle", prompt: "x", asks: true }), {}, NOW)).toBe(true);
  for (const state of ["approval", "question", "running", "thinking", "tool", "closed"] as const) expect(isUnread(mk({ state }), {}, NOW)).toBe(false);
  expect(isUnread(mk({ state: "idle" }), {}, NOW)).toBe(false);
});

test("status sort puts an unread done above a read done; groupSummary counts unread", () => {
  const R2 = "D:\\r\\unread";
  const seenOne = mk({ repoRoot: R2, state: "idle", prompt: "x", since: NOW - 300 });
  const fresh = mk({ repoRoot: R2, state: "idle", prompt: "y", since: NOW - 50 });
  const readAt = { [seenOne.sessionId]: NOW - 10 };
  expect(groupSessions([seenOne, fresh], NOW)[0].sessions).toEqual([seenOne, fresh]);
  const g = groupSessions([seenOne, fresh], NOW, "status", [], new Set(), readAt);
  expect(g[0].sessions).toEqual([fresh, seenOne]);
  expect(groupSummary(g[0], NOW, readAt).unread).toBe(1);
  expect(groupSummary(g[0], NOW).unread).toBe(2);
});

test("splitNeedsYou: members leave their folder, ordered approval, question, reply, then longest wait", () => {
  const rep = mk({ repoRoot: "D:/r/a", state: "idle", prompt: "x", asks: true, since: NOW - 900 });
  const q1 = mk({ repoRoot: "D:/r/b", state: "question", since: NOW - 50 });
  const q2 = mk({ repoRoot: "D:/r/a", state: "question", since: NOW - 500 });
  const ap = mk({ repoRoot: "D:/r/b", state: "approval", since: NOW - 10 });
  const work = mk({ repoRoot: "D:/r/a", state: "tool" });
  const done = mk({ repoRoot: "D:/r/a", state: "idle", prompt: "x" });
  for (const sort of ["status", "recent", "name", "manual"] as const) {
    const { needs, groups } = splitNeedsYou(groupSessions([rep, q1, q2, ap, work, done], NOW, sort), NOW);
    expect(needs.map((n) => n.s)).toEqual([ap, q2, q1, rep]);
    expect(needs.map((n) => n.label)).toEqual(["b", "a", "b", "a"]);
    const all = groups.flatMap((g) => g.sessions);
    expect(all).toHaveLength(2);
    expect(all).toEqual(expect.arrayContaining([work, done]));
  }
});

test("splitNeedsYou: no members gives empty needs; group dropped only when fully empty", () => {
  const { needs, groups } = splitNeedsYou(groupSessions([mk({ repoRoot: "D:/r/a", state: "tool" })], NOW), NOW);
  expect(needs).toEqual([]);
  expect(groups).toHaveLength(1);
  const ap = mk({ repoRoot: "D:/r/only", state: "approval" });
  const old = mk({ repoRoot: "D:/r/keep", state: "approval" });
  const rec = mk({ repoRoot: "D:/r/keep", state: "closed", seen: NOW - 200_000 });
  const r = splitNeedsYou(groupSessions([ap, old, rec], NOW), NOW);
  expect(r.needs).toHaveLength(2);
  expect(r.groups.map((g) => g.label)).toEqual(["keep"]);
  expect(r.groups[0].sessions).toEqual([]);
  expect(r.groups[0].recent).toEqual([rec]);
});

test("splitNeedsYou works on a filtered subset and labels the common group", () => {
  const ap = mk({ state: "approval" });
  const other = mk({ repoRoot: "D:/r/a", state: "question" });
  const { needs } = splitNeedsYou(groupSessions([ap], NOW), NOW);
  expect(needs).toEqual([{ s: ap, label: COMMON_LABEL }]);
  expect(other.state).toBe("question");
});

test("groupByStatus: sections, order, empty ones omitted, no overlap with Needs you", () => {
  const w1 = mk({ repoRoot: "D:/r/a", state: "tool", turnStart: NOW - 500 });
  const w2 = mk({ repoRoot: "D:/r/b", state: "running", turnStart: NOW - 100 });
  const st = mk({ repoRoot: "D:/r/a", state: "thinking", seen: NOW - 700, turnStart: NOW - 900 });
  const u1 = mk({ repoRoot: "D:/r/a", state: "idle", prompt: "x", since: NOW - 300 });
  const u2 = mk({ repoRoot: "D:/r/b", state: "idle", prompt: "x", since: NOW - 30 });
  const rd = mk({ repoRoot: "D:/r/b", state: "idle", prompt: "x", since: NOW - 60 });
  const id1 = mk({ repoRoot: "D:/r/a", state: "idle", seen: NOW - 50 });
  const id2 = mk({ repoRoot: "D:/r/b", state: "idle", seen: NOW - 5 });
  const ap = mk({ repoRoot: "D:/r/a", state: "approval" });
  const rep = mk({ repoRoot: "D:/r/b", state: "idle", prompt: "x", asks: true });
  const old = mk({ repoRoot: "D:/r/a", state: "closed", seen: NOW - 200_000 });
  const readAt = { [rd.sessionId]: NOW };
  const all = [w1, w2, st, u1, u2, rd, id1, id2, ap, rep, old];
  const { needs, groups } = splitNeedsYou(groupSessions(all, NOW), NOW);
  const r = groupByStatus(groups, NOW, readAt);
  expect(r.sections.map((x) => x.key)).toEqual(["working", "unread", "done", "idle"]);
  const ids = (k: string) => r.sections.find((x) => x.key === k)!.items.map((i) => i.s);
  expect(ids("working")).toEqual([st, w1, w2]);
  expect(ids("unread")).toEqual([u2, u1]);
  expect(ids("done")).toEqual([rd]);
  expect(ids("idle")).toEqual([id2, id1]);
  expect(r.sections[1].items[0].label).toBe("b");
  expect(r.recent.map((i) => i.s)).toEqual([old]);
  const listed = r.sections.flatMap((x) => x.items.map((i) => i.s));
  expect(listed).toHaveLength(8);
  expect(listed.some((s) => needs.some((n) => n.s === s))).toBe(false);
  expect(needs.map((n) => n.s)).toEqual([ap, rep]);
  expect(groupByStatus(splitNeedsYou(groupSessions([w1], NOW), NOW).groups, NOW).sections.map((x) => x.key)).toEqual(["working"]);
});

test("nestBackground: parentId and chat-store links nest, orphans stay, no duplicates", () => {
  const parent = mk({ sessionId: "p", paneId: "pane1", repoRoot: "D:\r" });
  const viaDb = mk({ sessionId: "bg_aaaaaa", parentId: "p", since: NOW - 5 });
  const viaChat = mk({ sessionId: "bg_111111_bbbbbb", since: NOW - 9 });
  const orphan = mk({ sessionId: "bg_cccccc", parentId: "gone" });
  const old = mk({ sessionId: "oldp", seen: NOW - 700_000 });
  const lateKid = mk({ sessionId: "bg_dddddd", parentId: "oldp" });
  const all = [parent, viaDb, viaChat, orphan, old, lateKid];
  const { top, children } = nestBackground(all, new Map([["bg_111111_bbbbbb", "pane1"]]), NOW);
  expect(children.get("p")?.map((s) => s.sessionId)).toEqual(["bg_111111_bbbbbb", "bg_aaaaaa"]);
  expect(top.map((s) => s.sessionId)).toEqual(["p", "bg_cccccc", "oldp", "bg_dddddd"]); // dropped parent -> orphan
  const shown = [...top, ...[...children.values()].flat()];
  expect(new Set(shown).size).toBe(all.length);
  // nested children leave every list: folder groups and status sections only see `top`
  const groups = splitNeedsYou(groupSessions(top, NOW), NOW).groups;
  expect(groups.flatMap((g) => [...g.sessions, ...g.recent]).some((s) => s.sessionId === "bg_aaaaaa")).toBe(false);
  const st = groupByStatus(groups, NOW);
  expect([...st.sections.flatMap((x) => x.items), ...st.recent].map((x) => x.s.sessionId)).not.toContain("bg_111111_bbbbbb");
  // a bg session is never a parent
  expect(nestBackground([viaDb, mk({ sessionId: "bg_x", parentId: "bg_aaaaaa" })], new Map(), NOW).children.size).toBe(0);
});

test("hidden folders drop out of the list unless still in use (open pane, working)", () => {
  const g = groupSessions([mk({ repoRoot: "/w/old" }), mk({ repoRoot: "/w/live", paneId: "p1" }), mk({ repoRoot: "/w/busy", state: "running" }), mk({ repoRoot: "/w/keep" })], NOW);
  const hidden = new Set(["/w/old", "/w/live", "/w/busy"]);
  expect(dropHiddenFolders(g, hidden, NOW).map((x) => x.key).sort()).toEqual(["/w/busy", "/w/keep", "/w/live"]);
});

test("importable leaves out sessions already in Perch", () => {
  const old = NOW - 8 * 86400;
  const sessions = [mk({ sessionId: "open", paneId: "p1", seen: old }), mk({ sessionId: "recent" }), mk({ sessionId: "kept", seen: old }), mk({ sessionId: "dropped", seen: old })];
  const found = ["open", "recent", "kept", "dropped", "new", "gone"].map((sessionId) => ({ sessionId }));
  // "gone" is archived but has no file any more: importable
  expect(importable(found, sessions, new Set(["kept", "gone"]), NOW).map((c) => c.sessionId)).toEqual(["dropped", "new", "gone"]);
});
