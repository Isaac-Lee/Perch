import { expect, test, vi } from "vitest";
import { focusPaneInput, nextFocus, shouldMarkRead } from "./focus";
import type { Session } from "./types";

test("focusPaneInput focuses the pane's terminal or chat box", () => {
  const focus = vi.fn();
  const query = vi.fn(() => ({ querySelector: () => ({ focus }) }));
  vi.stubGlobal("CSS", { escape: (s: string) => s });
  vi.stubGlobal("document", { querySelector: query });
  focusPaneInput("p2");
  expect(query).toHaveBeenCalledWith('[data-pane-id="p2"]');
  expect(focus).toHaveBeenCalled();
  vi.unstubAllGlobals();
});

test("nextFocus takes the following pane, else the previous", () => {
  expect(nextFocus(["a", "b", "c"], "b", ["a", "c"])).toBe("c");
  expect(nextFocus(["a", "b", "c"], "c", ["a", "b"])).toBe("b");
  expect(nextFocus(["a"], "a", [])).toBeNull();
  expect(nextFocus(["a", "b"], "new", ["a", "b"])).toBeNull();
});

test("shouldMarkRead needs an unread result the user can see", () => {
  const s = { sessionId: "s", state: "done", since: 100, seen: 100, turnStart: null } as unknown as Session;
  expect(shouldMarkRead(s, {}, 100, true, false)).toBe(true);
  expect(shouldMarkRead(s, {}, 100, false, false)).toBe(false);
  expect(shouldMarkRead(s, {}, 100, true, true)).toBe(false);
  expect(shouldMarkRead(s, { s: 100 }, 100, true, false)).toBe(false);
  expect(shouldMarkRead(undefined, {}, 100, true, false)).toBe(false);
});
