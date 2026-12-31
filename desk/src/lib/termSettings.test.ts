import { expect, test, vi } from "vitest";
import { loadTerm, saveTerm, typedSize } from "./termSettings";
import { subscribeStored } from "./uiSettings";

test("typedSize never clamps a partial value", () => {
  expect(typedSize("1")).toBeNull();
  expect(typedSize("16")).toBe(16);
  expect(typedSize("99")).toBeNull();
  expect(typedSize("99", true)).toBe(24);
  expect(typedSize("", true)).toBeNull();
  expect(typedSize("abc", true)).toBeNull();
});

test("saving terminal settings notifies subscribers", () => {
  const store: Record<string, string> = {};
  vi.stubGlobal("localStorage", { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } });
  const f = vi.fn();
  const off = subscribeStored(f);
  saveTerm({ fontFamily: "Menlo", fontSize: 16 });
  expect(f).toHaveBeenCalledTimes(1);
  expect(loadTerm()).toEqual({ fontFamily: "Menlo", fontSize: 16 });
  off();
  vi.unstubAllGlobals();
});
