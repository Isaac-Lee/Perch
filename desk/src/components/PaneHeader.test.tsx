import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import PaneHeader from "./PaneHeader";
import PaneGrid from "./PaneGrid";
import ShortcutHelp from "./ShortcutHelp";
import type { Pane, Session } from "../lib/types";

vi.mock("../lib/theme", () => ({ useIsLight: () => false }));
vi.mock("../lib/liveBackground", () => ({ useBackgroundTasks: () => new Map() }));
vi.mock("./Pane", () => ({ default: (p: { pane: Pane; hidden?: boolean; left: string | 0; right: string | 0; onToggleMax?: unknown }) => <i>{`${p.pane.id}:${p.hidden ? "hidden" : "shown"}:${p.left || p.right ? "cell" : "full"}:${p.onToggleMax ? "btn" : "none"};`}</i> }));

const pane = { id: "p1", agent: "hermes", cwd: "/x/perch", sessionId: "s1", title: "perch", branch: null } as Pane;
const head = (title: string, max?: { on: boolean; toggle: () => void }) =>
  renderToStaticMarkup(<PaneHeader pane={pane} session={{ state: "idle", seen: 0, since: 0, title, prompt: "" } as Session} focused onClose={() => {}} onStop={() => {}} max={max} />);

test("header shows the session title unless empty or the folder name", () => {
  expect(head("Fix login")).toContain('<span class="pane-sub" title="Fix login">Fix login</span>');
  expect(head("")).not.toContain("pane-sub");
  expect(head("perch")).not.toContain("pane-sub");
});

test("maximize button reflects its state and is absent without a toggle", () => {
  expect(head("")).not.toContain('aria-label="Maximize"');
  expect(head("", { on: false, toggle: () => {} })).toContain('aria-label="Maximize" aria-pressed="false"');
  expect(head("", { on: true, toggle: () => {} })).toContain('aria-label="Restore" aria-pressed="true"');
});

test("maximized pane takes the grid, the others are only hidden, resize handles go away", () => {
  const panes = [pane, { ...pane, id: "p2", sessionId: null }];
  const grid = (maxId: string | null) => renderToStaticMarkup(<PaneGrid panes={panes} layout={[["p1"], ["p2"]]} sizes={{}} onSizes={() => {}} onMove={() => {}} sessions={[]} focusedPaneId="p1" stopped={{}} onFocus={() => {}} onClose={() => {}} onStop={() => {}} onFocusSession={() => {}} maxId={maxId} onToggleMax={() => {}} />);
  expect(grid("p1")).toContain("p1:shown:full:btn;</i><i>p2:hidden:cell:btn;");
  expect(grid("p1")).not.toContain("grid-resize");
  expect(grid(null)).toContain("grid-resize");
});

test("shortcut help lists maximize", () => {
  expect(renderToStaticMarkup(<ShortcutHelp open onOpenChange={() => {}} />)).toContain("Maximize session");
});
