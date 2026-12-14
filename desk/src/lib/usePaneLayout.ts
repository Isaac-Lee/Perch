import { useEffect, useMemo, useState } from "react";
import { maxColsFor, movePane, reconcile, type DropTarget, type Layout, type Sizes } from "./grid";
import { loadPaneLayout, loadPaneSizes, savePaneLayout, savePaneSizes } from "./uiSettings";

/** The user's pane arrangement, kept in step with the open panes. The layout is derived on render (so a new
 *  pane is placed in the same render it appears) and written back to state, which pins it against later
 *  width changes. Until there are panes and a measured width (> 0) the stored layout is left alone. */
export function usePaneLayout(paneIds: string[], width: number) {
  const maxCols = maxColsFor(width);
  const ready = paneIds.length > 0 && width > 0; // no reconcile/persist before a real width is measured
  const [stored, setStored] = useState<Layout>([]);
  const [saved, setSaved] = useState<Layout | null>(loadPaneLayout); // last run's layout as pane positions; mapped onto the first pane set
  const key = paneIds.join("\0");
  const [storedSizes, setSizes] = useState<Sizes>({});
  const [savedSizes, setSavedSizes] = useState(loadPaneSizes); // same position mapping as `saved`
  const sizes = useMemo<Sizes>(() => (saved ? Object.fromEntries(savedSizes.flatMap((e, i) => (e && paneIds[i] ? [[paneIds[i], { w: e[0] ?? undefined, h: e[1] ?? undefined }]] : []))) : storedSizes), [storedSizes, savedSizes, saved, key]); // eslint-disable-line react-hooks/exhaustive-deps
  const layout = useMemo(() => {
    if (!ready) return stored;
    const base = saved ? saved.map((c) => c.map((i) => paneIds[Number(i)]).filter(Boolean)).filter((c) => c.length) : stored;
    return reconcile(base, paneIds, maxCols);
  }, [stored, saved, key, maxCols, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (ready && layout !== stored) { setStored(layout); setSizes(sizes); setSaved(null); setSavedSizes([]); } }, [layout, stored, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (ready) savePaneLayout(layout.map((c) => c.map((id) => String(paneIds.indexOf(id))))); }, [layout, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (ready) savePaneSizes(paneIds.map((id) => (sizes[id] ? [sizes[id].w ?? null, sizes[id].h ?? null] : null))); }, [sizes, layout, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  const move = (id: string, target: DropTarget) => setStored(movePane(layout, id, target));
  return { layout, sizes, resize: setSizes, move, order: useMemo(() => layout.flat(), [layout]) };
}
