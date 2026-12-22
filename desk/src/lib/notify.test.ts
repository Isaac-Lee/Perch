import { expect, test } from "vitest";
import { newNotices, noticeOf } from "./notify";
import type { Session } from "./types";

const on = { done: true, needs: true };
const mk = (p: Partial<Session> = {}) => ({ agent: "hermes", sessionId: "s", cwd: "/w/app", state: "idle", prompt: "x", since: 100, seen: 100, pending: null, ...p }) as Session;
const run = (s: Session, seen = new Set<string>(), prefs = on) => newNotices([s], seen, 100, prefs, 100).map((n) => n.kind);

test("needs vs done, with fallbacks", () => {
  expect(noticeOf(mk({ reply: "Fixed" }), 100)).toMatchObject({ kind: "done", title: "x", body: "Fixed" });
  expect(noticeOf(mk({ asks: true, ask: "할까요?" }), 100)).toMatchObject({ kind: "needs", body: "할까요?" });
  expect(noticeOf(mk({ state: "question", prompt: "" }), 100)).toMatchObject({ kind: "needs", title: "app", body: "답을 기다리고 있습니다" });
  expect(noticeOf(mk({ state: "thinking" }), 100)).toBeNull();
  expect(noticeOf(mk({ state: "plain" }), 100)).toBeNull();
});

test("silent for what was there at start, then once per state change", () => {
  const seen = new Set<string>();
  expect(run(mk({ since: 99 }), seen)).toEqual([]);
  expect(run(mk({ since: 101 }), seen)).toEqual(["done"]);
  expect(run(mk({ since: 101, seen: 105 }), seen)).toEqual([]);
  const approval = (id: string) => mk({ state: "approval", since: 102, pending: { kind: "approval", id, text: "rm?" } });
  expect(run(approval("a"), seen)).toEqual(["needs"]);
  expect(run(approval("b"), seen)).toEqual(["needs"]);
});

test("a toggled-off notice stays handled; resuming a closed session is not a finish", () => {
  const seen = new Set<string>();
  expect(run(mk(), seen, { done: false, needs: true })).toEqual([]);
  expect(run(mk(), seen)).toEqual([]);
  run(mk({ state: "closed", since: 110 }), seen);
  expect(run(mk({ since: 120 }), seen)).toEqual([]);
  expect(run(mk({ since: 130 }), seen)).toEqual(["done"]);
});
