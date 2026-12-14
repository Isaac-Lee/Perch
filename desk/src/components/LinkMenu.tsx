import { useEffect } from "react";
import { createPortal } from "react-dom";
import { openUrl } from "../lib/backend";

export type LinkMenuState = { url: string; x: number; y: number } | null;

/** Right-click menu for a detected http(s) link: open in the browser or copy the address. */
export default function LinkMenu({ menu, onClose }: { menu: NonNullable<LinkMenuState>; onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", key);
    window.addEventListener("blur", onClose);
    return () => { window.removeEventListener("keydown", key); window.removeEventListener("blur", onClose); };
  }, [onClose]);
  const act = (f: () => void) => () => { f(); onClose(); };
  return createPortal(
    <>
      <div className="link-menu-scrim" onMouseDown={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }} />
      <div className="menu link-menu" role="menu" style={{ left: Math.min(menu.x, window.innerWidth - 150), top: Math.min(menu.y, window.innerHeight - 70) }}>
        <button type="button" role="menuitem" className="menu-item" onClick={act(() => { openUrl(menu.url).catch(console.error); })}>Open link</button>
        <button type="button" role="menuitem" className="menu-item" onClick={act(() => { navigator.clipboard.writeText(menu.url).catch(console.error); })}>Copy link</button>
      </div>
    </>,
    document.body,
  );
}
