import { expect, test } from "vitest";
import { withFracs, boxes, dragEdge, fracs, maxColsFor, movePane, reconcile, type Layout } from "./grid";

const ids = (n: number) => Array.from({ length: n }, (_, i) => `p${i + 1}`);

test("maxColsFor", () => {
  expect(maxColsFor(0)).toBe(1);
  expect(maxColsFor(379)).toBe(1);
  expect(maxColsFor(1580)).toBe(4);
  expect(maxColsFor(1139)).toBe(2);
  expect(maxColsFor(1140)).toBe(3);
  expect(maxColsFor(900, 300)).toBe(3);
});

test("reconcile: fresh panes go columns first, then stack on the shortest column", () => {
  expect(reconcile([], ids(1), 3)).toEqual([["p1"]]);
  expect(reconcile([], ids(3), 3)).toEqual([["p1"], ["p2"], ["p3"]]);
  expect(reconcile([], ids(4), 3)).toEqual([["p1"], ["p2"], ["p3", "p4"]]);
  expect(reconcile([], ids(5), 3)).toEqual([["p1"], ["p2", "p5"], ["p3", "p4"]]);
  expect(reconcile([], ids(4), 4)).toEqual([["p1"], ["p2"], ["p3"], ["p4"]]);
  expect(reconcile([], ids(5), 4)).toEqual([["p1"], ["p2"], ["p3"], ["p4", "p5"]]);
});

test("reconcile: close drops ids and empty columns, add appends, unchanged is stable", () => {
  const l: Layout = [["p1"], ["p2", "p4"], ["p3"]];
  expect(reconcile(l, ["p1", "p2", "p4"], 3)).toEqual([["p1"], ["p2", "p4"]]);
  expect(reconcile(l, ids(5), 3)).toEqual([["p1"], ["p2", "p4"], ["p3", "p5"]]);
  expect(reconcile([["p1"], ["p2"]], ids(3), 3)).toEqual([["p1"], ["p2"], ["p3"]]);
  expect(reconcile(l, ids(4), 3)).toBe(l);
  expect(reconcile(l, ["p4", "p3", "p2", "p1"], 1)).toBe(l); // never merges existing columns
});

test("movePane: four sides", () => {
  const l: Layout = [["a"], ["b", "c"], ["d"]];
  expect(movePane(l, "d", { id: "a", side: "left" })).toEqual([["d"], ["a"], ["b", "c"]]);
  expect(movePane(l, "a", { id: "d", side: "right" })).toEqual([["b", "c"], ["d"], ["a"]]);
  expect(movePane(l, "d", { id: "b", side: "top" })).toEqual([["a"], ["d", "b", "c"]]);
  expect(movePane(l, "a", { id: "c", side: "bottom" })).toEqual([["b", "c", "a"], ["d"]]);
});

test("movePane: self drop, no-op positions, same column, emptying a column", () => {
  const l: Layout = [["a"], ["b", "c"], ["d"]];
  expect(movePane(l, "b", { id: "b", side: "left" })).toBe(l);
  expect(movePane(l, "a", { id: "b", side: "left" })).toBe(l);
  expect(movePane(l, "d", { id: "b", side: "right" })).toBe(l);
  expect(movePane(l, "b", { id: "c", side: "top" })).toBe(l);
  expect(movePane(l, "c", { id: "b", side: "bottom" })).toBe(l);
  expect(movePane(l, "b", { id: "c", side: "bottom" })).toEqual([["a"], ["c", "b"], ["d"]]);
  expect(movePane(l, "zz", { id: "a", side: "left" })).toBe(l);
  expect(movePane(l, "a", { id: "zz", side: "left" })).toBe(l);
  expect(movePane([["a"], ["b"]], "a", { id: "b", side: "bottom" })).toEqual([["b", "a"]]);
});

test("boxes: equal by default, weights per column and per cell", () => {
  const b = boxes([["a", "b"], ["c"]], {});
  expect(b.cells.a).toEqual({ x0: 0, x1: 0.5, y0: 0, y1: 0.5 });
  expect(b.cells.c).toEqual({ x0: 0.5, x1: 1, y0: 0, y1: 1 });
  const s = boxes([["a", "b"], ["c"]], { a: { w: 3, h: 3 }, b: { h: 1 }, c: { w: 1 } });
  expect(s.cells.a).toEqual({ x0: 0, x1: 0.75, y0: 0, y1: 0.75 });
  expect(s.cells.b.y0).toBe(0.75);
  expect(boxes([], {}).colEdges).toEqual([0]);
});

test("withFracs: rows get one h per cell, columns one w per column", () => {
  const l: Layout = [["a", "b", "c"], ["d"]];
  const r = withFracs(l, {}, 0, [0.2, 0.3, 0.5]);
  expect([r.a.h, r.b.h, r.c.h]).toEqual([0.2, 0.3, 0.5]);
  const c = withFracs(l, r, null, [0.6, 0.4]);
  expect([c.a.w, c.c.w, c.d.w]).toEqual([0.6, 0.6, 0.4]);
  expect(c.b.h).toBe(0.3);
});

test("fracs fills missing weights with the mean", () => {
  expect(fracs([1, undefined, 3]).map((x) => +x.toFixed(3))).toEqual([0.167, 0.333, 0.5]);
});

test("dragEdge: border follows the pointer, sides keep their ratios, min holds", () => {
  const f = dragEdge([0.25, 0.25, 0.5], 0, 0.4, 0.1);
  expect(f[0]).toBeCloseTo(0.4);
  expect(f[1] / f[2]).toBeCloseTo(0.5);
  expect(f.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  expect(dragEdge([0.5, 0.5], 0, 0.01, 0.2)[0]).toBeCloseTo(0.2);
  expect(dragEdge([0.5, 0.5], 0, 0.99, 0.2)[1]).toBeCloseTo(0.2);
  expect(dragEdge([0.05, 0.95], 0, 0.0, 0.2)[0]).toBeCloseTo(0.05); // already under min: no jump
});
