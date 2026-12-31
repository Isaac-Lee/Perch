import { isUnread } from "./groups";
import type { Session } from "./types";

/** Puts the keyboard back into a pane (terminal or chat box); the views only take it when `focused` changes. */
export function focusPaneInput(paneId: string) {
  document.querySelector(`[data-pane-id="${CSS.escape(paneId)}"]`)?.querySelector<HTMLElement>(".xterm-helper-textarea, .chat-composer textarea")?.focus();
}

/** Pane to focus after `closedId` goes away: the next one in the old on-screen order, else the previous. */
export function nextFocus(prevOrder: string[], closedId: string, remaining: string[]): string | null {
  const i = prevOrder.indexOf(closedId);
  if (i < 0) return null;
  const left = new Set(remaining);
  return prevOrder.slice(i + 1).find((id) => left.has(id)) ?? prevOrder.slice(0, i).reverse().find((id) => left.has(id)) ?? null;
}

/** A result counts as read only when the user can see its pane: window focused and the usage view closed. */
export function shouldMarkRead(s: Session | undefined, readAt: Readonly<Record<string, number>>, now: number, hasFocus: boolean, usage: boolean): s is Session {
  return !!s && hasFocus && !usage && isUnread(s, readAt, now);
}
