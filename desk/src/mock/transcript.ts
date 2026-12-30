import type { TranscriptPage, TranscriptRow } from "../lib/subagentTranscript";

const row = (role: string, content: string, o: Partial<TranscriptRow> = {}): TranscriptRow => ({ uid: null, role, content, tool_call_id: null, tool_name: null, tool_calls: null, reasoning: null, display_kind: null, ...o });
const call = (id: string, name: string, args: object) => ({ id, function: { name, arguments: JSON.stringify(args) } });
const ROWS: TranscriptRow[] = [
  row("user", "CONTEXT:\n저장소는 D:\\ysl\\web-app이다. 파일은 고치지 않는다.\n\nTASK:\nAPI 응답이 스키마와 맞는지 점검하고 어긋난 필드를 알려 줘."),
  row("assistant", "스키마 파일부터 읽겠습니다.", { reasoning: "스키마와 실제 응답을 비교해야 한다. 먼저 스키마를 읽는다.", tool_calls: [call("t1", "read_file", { path: "api/schema.json" }), call("t2", "terminal", { command: "jq . examples/user.json" })] }),
  row("tool", JSON.stringify({ content: "{\n  \"id\": \"string\",\n  \"createdAt\": \"string\"\n}" }), { tool_call_id: "t1", tool_name: "read_file" }),
  row("tool", JSON.stringify({ output: "{\n  \"id\": 42,\n  \"createdAt\": \"2026-12-01\"\n}", exit_code: 0 }), { tool_call_id: "t2", tool_name: "terminal" }),
  row("assistant", "`id`의 타입이 다릅니다.\n\n| 필드 | 스키마 | 실제 |\n|---|---|---|\n| `id` | string | number |\n\n```ts\nconst id = String(raw.id);\n```\n\n나머지 예시도 확인하겠습니다.", { tool_calls: [call("t3", "terminal", { command: "npm test" })] }),
];

/** Browser preview: m3 has no conversation yet, m4 fails to load, the others share one sample that grows by a row per read. */
export function mockTranscript(id: string, after: number): TranscriptPage {
  if (id === "m4") throw new Error("이 서브에이전트의 대화 기록을 찾지 못했습니다");
  const rows = id === "m3" ? [] : after ? [row("assistant", `확인한 예시: ${after - ROWS.length + 1}개`)] : ROWS;
  return { rows, last: after + rows.length, more: false };
}
