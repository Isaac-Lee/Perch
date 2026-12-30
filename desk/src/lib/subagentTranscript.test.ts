import { describe, expect, it } from "vitest";
import { addRows, childToLive, subagentItems, type ChildInfo, type TranscriptRow } from "./subagentTranscript";
import { paneGraphData } from "./paneGraph";
import type { SubagentLive } from "./chatSession";
import type { Session } from "./types";

const row = (uid: string | null, role: string, content: string, o: Partial<TranscriptRow> = {}): TranscriptRow => ({ uid, role, content, tool_call_id: null, tool_name: null, tool_calls: null, reasoning: null, display_kind: null, ...o });
const call = (id: string, name: string, args: object) => ({ id, function: { name, arguments: JSON.stringify(args) } });

describe("addRows", () => {
  it("keeps the first copy of a message and every row without a uid", () => {
    const a = addRows([], [row("1", "user", "go"), row("2", "tool", "full result")]);
    const b = addRows(a, [row("2", "tool", "[pruned]"), row("3", "assistant", "x"), row("3", "assistant", "x2"), row(null, "tool", "n"), row(null, "tool", "n")]);
    expect(b.map((r) => r.content)).toEqual(["go", "full result", "x", "n", "n"]);
    expect(addRows(b, [row("3", "assistant", "x")])).toBe(b);
  });
  it("shows the full result when Hermes shortened the first copy in place", () => {
    const got = addRows(addRows([], [row("1", "tool", "[stub]"), row("2", "assistant", "x")]), [row("1", "tool", "full result"), row("1", "tool", "[stub]")]);
    expect(got.map((r) => r.content)).toEqual(["full result", "x"]);
  });
});

describe("subagentItems", () => {
  const rows = [
    row("1", "user", "TASK:\nlook"), row("2", "assistant", "ok", { reasoning: "hm", tool_calls: [call("t1", "terminal", { command: "ls" }), call("t2", "read_file", { path: "a" })] }),
    row("3", "tool", '{"output":"a b"}', { tool_call_id: "t1", tool_name: "terminal" }),
  ];
  it("shows instructions, reasoning, reply, and calls with arguments and result in order", () => {
    const items = subagentItems(rows, false);
    expect(items.map((i) => i.kind)).toEqual(["user", "thought", "assistant", "tool"]);
    expect(items[3]).toMatchObject({ name: "terminal", args: { command: "ls" }, result: '{"output":"a b"}', status: "done" });
  });
  it("adds unanswered calls as running tools only while live", () => {
    expect(subagentItems(rows, true).slice(4)).toMatchObject([{ kind: "tool", name: "read_file", status: "running", args: { path: "a" } }]);
    expect(subagentItems([...rows, row("4", "tool", "x", { tool_call_id: "t2", tool_name: "read_file" })], true).filter((i) => i.kind === "tool" && i.status === "running")).toEqual([]);
    // the row keeps its id (React key) when the result arrives
    expect(subagentItems(rows, true)[4].id).toBe(subagentItems([...rows, row("4", "tool", "x", { tool_call_id: "t2", tool_name: "read_file" })], true)[4].id);
  });
  it("hides rows Hermes marks hidden and unwraps a steer", () => {
    const items = subagentItems([row("1", "user", "[STILL IN PROGRESS]", { display_kind: "hidden" }), row("2", "user", "[OUT-OF-BAND USER MESSAGE — x]\nfaster\n[/OUT-OF-BAND USER MESSAGE]", { display_kind: "steer" })], false);
    expect(items).toMatchObject([{ kind: "user", text: "faster" }]);
  });
});

describe("stored children in the graph", () => {
  const child = (id: string, o: Partial<ChildInfo> = {}): ChildInfo => ({ id, sessionId: `s-${id}`, parentId: null, depth: 0, goal: `goal ${id}`, model: "m", startedAt: 100, endedAt: 130, running: false, toolCount: 2, input: 5, output: 1, error: null, ...o });
  const past = [child("a"), child("b", { parentId: "a", depth: 1, endedAt: null, running: true })].map(childToLive);
  const live = (id: string, o: Partial<SubagentLive> = {}): SubagentLive => ({ id, index: 0, count: 1, goal: "live", model: "", status: "failed", tool: "", toolPreview: "", toolCount: 0, depth: 0, startAt: null, ...o });

  it("maps a stored child", () => {
    expect(past[0]).toMatchObject({ status: "done", durationSec: 30, startAt: 100_000, tokens: { in: 5, out: 1 } });
    expect(past[1]).toMatchObject({ status: "running", parentId: "a" });
    expect(past[1].durationSec).toBeUndefined();
    expect([child("f", { error: "HTTP 400" })].map(childToLive)[0]).toMatchObject({ status: "failed", summary: "HTTP 400" });
  });
  it("adds only children the chat has not seen, and the chat's own status wins", () => {
    const d = paneGraphData({ subagents: [live("a")], background: [] }, undefined, [], past);
    expect(d.subagents.map((x) => [x.id, x.status])).toEqual([["b", "running"], ["a", "failed"]]);
  });
  it("matches a hook child by session id and keeps its live tool", () => {
    const session = { subagents: [{ id: "s-b", role: "", goal: "g", start: 1, tool: "terminal" }] } as unknown as Session;
    const d = paneGraphData(undefined, session, [], past);
    expect(d.subagents.map((x) => [x.id, x.tool, x.parentId])).toEqual([["a", "", undefined], ["b", "terminal", "a"]]);
  });
  it("trusts a stored end over a hook entry that is still there, and the hook's goal while none is stored", () => {
    const session = { subagents: ["s-a", "s-q"].map((id) => ({ id, role: "", goal: "hook goal", start: 1, tool: "terminal" })) } as unknown as Session;
    const d = paneGraphData(undefined, session, [], [past[0], ...[child("q", { goal: "", endedAt: null, running: true })].map(childToLive)]);
    expect(d.subagents.map((x) => [x.id, x.status, x.goal])).toEqual([["a", "done", "goal a"], ["q", "running", "hook goal"]]);
  });
});
