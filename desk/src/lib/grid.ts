/** Columns of pane ids, left to right; ids inside a column run top to bottom. */
export type Layout = string[][];
export type Side = "left" | "right" | "top" | "bottom";
export interface DropTarget { id: string; side: Side }

// ponytail: tuning knob - narrowest a column may get before new panes stack instead of adding a column (380 fits 4 columns in a 1600px stage)
export const MIN_COL_WIDTH = 380;
export const maxColsFor = (width: number, min = MIN_COL_WIDTH) => Math.max(1, Math.floor(width / min));

const same = (a: Layout, b: Layout) => a.length === b.length && a.every((c, i) => c.length === b[i].length && c.every((id, j) => id === b[i][j]));

/** Drop vanished ids and empty columns; place new ids as a new rightmost column while there is room,
 *  else on the column with the fewest panes (rightmost on ties). Existing columns are never merged. */
export function reconcile(layout: Layout, paneIds: string[], maxCols: number): Layout {
  const want = new Set(paneIds), seen = new Set<string>();
  const out = layout.map((c) => c.filter((id) => want.has(id) && !seen.has(id) && !!seen.add(id))).filter((c) => c.length);
  for (const id of paneIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (out.length < maxCols) { out.push([id]); continue; }
    let best = 0;
    out.forEach((c, i) => { if (c.length <= out[best].length) best = i; });
    out[best].push(id);
  }
  return same(out, layout) ? layout : out;
}

/** Move `id` next to the target pane: new column left/right of it, or above/below it in its column.
 *  A no-op (self drop, already there) returns the same layout object. */
export function movePane(layout: Layout, id: string, target: DropTarget): Layout {
  if (target.id === id || !layout.some((c) => c.includes(id)) || !layout.some((c) => c.includes(target.id))) return layout;
  const cols = layout.map((c) => c.filter((x) => x !== id));
  const ci = cols.findIndex((c) => c.includes(target.id));
  const { side } = target;
  if (side === "left") cols.splice(ci, 0, [id]);
  else if (side === "right") cols.splice(ci + 1, 0, [id]);
  else cols[ci].splice(cols[ci].indexOf(target.id) + (side === "bottom" ? 1 : 0), 0, id);
  const out = cols.filter((c) => c.length);
  return same(out, layout) ? layout : out;
}

/** Size weights per pane id: `w` = width of the column it sits in, `h` = height inside its column. Missing = filled in. */
export type Sizes = Record<string, { w?: number; h?: number }>;
export interface Box { x0: number; x1: number; y0: number; y1: number }

/** Fill gaps with the mean of the known weights and normalise to fractions that sum to 1. */
export function fracs(raw: (number | undefined)[]): number[] {
  const known = raw.filter((x): x is number => x != null && x > 0);
  const fill = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 1;
  const w = raw.map((x) => (x != null && x > 0 ? x : fill));
  const sum = w.reduce((a, b) => a + b, 0);
  return w.map((x) => x / sum);
}
export const colFracs = (layout: Layout, sizes: Sizes) => fracs(layout.map((c) => c.map((id) => sizes[id]?.w).find((x) => x != null)));
export const rowFracs = (col: string[], sizes: Sizes) => fracs(col.map((id) => sizes[id]?.h));
const edgesOf = (f: number[]) => f.reduce((e, x) => (e.push(e[e.length - 1] + x), e), [0]);

/** Move the border after cell `i` to absolute position `to` (0..1). Cells on each side keep their ratios among
 *  themselves; none drops below `min` (shrunk if the cells were already smaller, so nothing jumps). */
export function dragEdge(f: number[], i: number, to: number, min: number): number[] {
  const p = f.slice(0, i + 1).reduce((a, b) => a + b, 0);
  const minL = Math.min(...f.slice(0, i + 1)), minR = Math.min(...f.slice(i + 1));
  const m = Math.min(min, minL, minR);
  const q = Math.min(Math.max(to, (p * m) / minL), 1 - ((1 - p) * m) / minR);
  return f.map((x, k) => (k <= i ? (x * q) / p : (x * (1 - q)) / (1 - p)));
}

/** Write fractions back into Sizes: `col` null = one width per column, else one height per cell of column `col`. */
export function withFracs(layout: Layout, sizes: Sizes, col: number | null, f: number[]): Sizes {
  const next = { ...sizes };
  if (col === null) layout.forEach((c, k) => c.forEach((id) => { next[id] = { ...next[id], w: f[k] }; }));
  else layout[col].forEach((id, k) => { next[id] = { ...next[id], h: f[k] }; });
  return next;
}

/** Pane rectangles as 0..1 fractions of the grid, plus border positions (colEdges, and rowEdges per column). */
export function boxes(layout: Layout, sizes: Sizes) {
  const colEdges = edgesOf(colFracs(layout, sizes));
  const rowEdges = layout.map((c) => edgesOf(rowFracs(c, sizes)));
  const cells: Record<string, Box> = {};
  layout.forEach((c, ci) => c.forEach((id, i) => { cells[id] = { x0: colEdges[ci], x1: colEdges[ci + 1], y0: rowEdges[ci][i], y1: rowEdges[ci][i + 1] }; }));
  return { cells, colEdges, rowEdges };
}
