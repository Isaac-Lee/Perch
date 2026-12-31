import { expect, test } from "vitest";
import { findPane } from "./useTauriDesk";
import type { PaneInfo, SessionInfo } from "./backend";

test("findPane finds a session's pane before the poller has linked it", () => {
  const infos = [{ id: "p1", sessionId: null }, { id: "p2", sessionId: "s2" }, { id: "p3", sessionId: null }] as PaneInfo[];
  const sInfos = [{ sessionId: "s2", paneId: null }, { sessionId: "s3", paneId: "p3" }] as SessionInfo[];
  expect(findPane("s2", sInfos, infos)?.id).toBe("p2");
  expect(findPane("s3", sInfos, infos)?.id).toBe("p3");
  expect(findPane("p1", sInfos, infos)?.id).toBe("p1");
  expect(findPane("s9", sInfos, infos)).toBeUndefined();
});
