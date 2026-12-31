import { useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { clipboardFiles, isTauri, readDroppedImage } from "./backend";
import { dropPoint, imageMime, mergePaths, splitDropped } from "./composer";

/** An image waiting to be sent: its gateway path, mime, and a preview URL (absent for an image already in the transcript). */
export type Attachment = { path: string; mime: string; url?: string; kept?: boolean; key: string };
const msg = (x: unknown) => String((x as { message?: string })?.message ?? x).split(/\r?\n/)[0];

/** Attach flow shared by the composer and the bubble editor: upload through `onAttach`, count pending uploads, paste/pick helpers, and file drop onto `target` while `enabled`. */
export function useAttachments(onAttach: (bytes: Uint8Array, mime: string) => Promise<{ path: string; mime: string }>, target: React.RefObject<HTMLElement | null>, enabled: boolean) {
  const [atts, setAtts] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(0); // images still going to the gateway: sending now would leave them out
  const [files, setFiles] = useState<string[]>([]); // attached file paths: sent as text, never uploaded (#96)
  const [err, setErr] = useState<string | null>(null);
  const live = useRef<Attachment[]>([]);
  const gen = useRef(0); // bumped by reset: an upload that finishes after it belongs to a list that is gone
  const seq = useRef(0);
  live.current = atts;
  useEffect(() => () => live.current.forEach((a) => a.url && URL.revokeObjectURL(a.url)), []);
  const revoke = (l: Attachment[]) => l.forEach((a) => a.url && URL.revokeObjectURL(a.url));
  const remove = (a: Attachment) => { revoke([a]); setAtts((l) => l.filter((x) => x !== a)); };
  /** Replaces the list (revoking old previews); keep=true when the old entries were just handed on. */
  const reset = (next: Omit<Attachment, "key">[] = [], keep = false) => { if (!keep) revoke(live.current); gen.current++; setUploading(0); setFiles([]); setAtts(next.map((a) => ({ ...a, key: `k${seq.current++}` }))); setErr(null); };
  /** Adds images already on the gateway (a returned message) after whatever is attached. */
  const append = (next: Omit<Attachment, "key">[]) => { const add = next.map((a) => ({ ...a, key: `k${seq.current++}` })); setAtts((l) => [...l, ...add]); };
  const addFiles = (files: File[]) => Promise.all(files.map(async (f) => {
    const g = gen.current;
    setUploading((n) => n + 1);
    try {
      const r = await onAttach(new Uint8Array(await f.arrayBuffer()), f.type);
      if (g !== gen.current) return; // reset while uploading: drop it, no preview URL is made
      setAtts((l) => [...l, { path: r.path, mime: r.mime, url: URL.createObjectURL(f), key: `k${seq.current++}` }]);
      setErr(null);
    } catch (x) {
      if (g === gen.current) setErr(msg(x));
    } finally {
      if (g === gen.current) setUploading((n) => n - 1);
    }
  }));
  const addPaths = (p: string[]) => setFiles((l) => mergePaths(l, p));
  const onDrop = useRef<(paths: string[]) => void>(() => {});
  onDrop.current = async (paths) => {
    const { images, others } = splitDropped(paths);
    addPaths(others);
    if (!images.length) return;
    const g = gen.current;
    setUploading((n) => n + 1); // reading counts too: sending now would leave the images out
    const read = await Promise.allSettled(images.map(async (p) => new File([new Uint8Array(await readDroppedImage(p))], p.split(/[\\/]/).pop()!, { type: imageMime(p) })));
    if (g !== gen.current) return;
    const done = addFiles(read.flatMap((r) => (r.status === "fulfilled" ? [r.value] : [])));
    setUploading((n) => n - 1);
    await done;
    const failed = read.find((r) => r.status === "rejected");
    if (failed && g === gen.current) setErr(msg(failed.reason)); // after the uploads: each success clears the error
  };
  const [dropping, setDropping] = useState(false);
  // every mounted target gets the webview-wide event and hit-tests for itself
  useEffect(() => {
    if (!isTauri || !enabled) return;
    let dead = false, hasFiles = false, over = false;
    let unlisten: (() => void) | undefined;
    const show = (v: boolean) => { if (v !== over) { over = v; setDropping(v); } };
    getCurrentWebview().onDragDropEvent(({ payload: e }) => {
      if (dead) return;
      if (e.type === "leave") return show(false);
      if (e.type === "enter") hasFiles = e.paths.length > 0;
      const { x, y } = dropPoint(e.position, /Mac/.test(navigator.platform), window.devicePixelRatio);
      const hit = !!target.current?.contains(document.elementFromPoint(x, y));
      if (e.type !== "drop") return show(hit && hasFiles);
      show(false);
      if (hit) onDrop.current(e.paths);
    }).then((u) => { if (dead) u(); else unlisten = u; }, console.error);
    return () => { dead = true; unlisten?.(); setDropping(false); };
  }, [enabled, target]);
  const onPaste = (e: React.ClipboardEvent) => {
    const items = Array.from(e.clipboardData.items).filter((i) => i.kind === "file");
    const imgs = items.filter((i) => i.type.startsWith("image/")).map((i) => i.getAsFile()).filter((f): f is File => !!f);
    if (!imgs.length && items.length && isTauri) { // copied files: the WebView hides their paths, ask the OS clipboard
      if (!e.clipboardData.getData("text/plain")) e.preventDefault();
      clipboardFiles().then(addPaths, (x) => setErr(msg(x)));
      return;
    }
    if (!imgs.length) return; // plain text: browser default
    if (!e.clipboardData.getData("text/plain")) e.preventDefault();
    addFiles(imgs);
  };
  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    addFiles(Array.from(e.target.files ?? []));
    e.target.value = ""; // the same file can be chosen twice
  };
  return { atts, files, setFiles, addPaths, uploading, err, setErr, remove, reset, append, addFiles, onPaste, onPick, dropping };
}
