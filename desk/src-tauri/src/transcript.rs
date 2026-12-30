//! Subagent (`delegate_task` child) conversations, read from Hermes' state.db (read-only).
//! The gateway refuses `session.resume` for a child, and its `session.transcript` rows leave out most tool results.
use rusqlite::{params_from_iter, Connection, OpenFlags, Row as SqlRow};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

const PAGE: usize = 500;
/// An unfinished child with no message for this long is not running any more (its Hermes died before closing it).
// ponytail: a single tool call longer than this reads as finished until its result lands
const SILENT_S: f64 = 1800.0;

/// One stored message, keyed as `transcriptToItems` (chatSession.ts) reads raw rows.
#[derive(Serialize, Debug, PartialEq)]
pub struct Message {
    /// Same for every copy Hermes made of one message; addRows (subagentTranscript.ts) picks the one to show.
    pub uid: Option<String>,
    pub role: String,
    pub content: String,
    pub tool_call_id: Option<String>,
    pub tool_name: Option<String>,
    pub tool_calls: Option<Value>,
    pub reasoning: Option<String>,
    pub display_kind: Option<String>,
}

#[derive(Serialize, Debug)]
pub struct Page {
    pub rows: Vec<Message>,
    /// Pass back as `after` for the rows written since.
    pub last: i64,
    /// More rows are already stored past `last`.
    pub more: bool,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Child {
    /// `subagent_id` as in the gateway's subagent.* frames; the session id when Hermes did not stamp one.
    pub id: String,
    pub session_id: String,
    /// `id` of the parent subagent; None for a direct child of the session.
    pub parent_id: Option<String>,
    pub depth: u32,
    pub goal: String,
    pub model: String,
    pub started_at: f64,
    pub ended_at: Option<f64>,
    pub running: bool,
    pub tool_count: u64,
    pub input: u64,
    pub output: u64,
    /// Why it failed; None when it did not, or when Hermes kept no result for it.
    pub error: Option<String>,
}

fn open(db: &Path) -> Result<Connection, String> {
    let c = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .map_err(|e| format!("Hermes 기록을 열지 못했습니다: {e}"))?;
    c.busy_timeout(Duration::from_millis(500)).map_err(|e| e.to_string())?;
    Ok(c)
}

fn text(r: &SqlRow, col: &str) -> Option<String> {
    r.get::<_, Option<String>>(col).ok().flatten().filter(|s| !s.is_empty())
}

/// Stored content as text: Hermes keeps a parts array as "\0json:[...]".
fn content_text(raw: String) -> String {
    let Some(parts) = raw.strip_prefix("\0json:").and_then(|j| serde_json::from_str::<Value>(j).ok()) else { return raw };
    let Value::Array(parts) = parts else { return parts.to_string() };
    parts
        .iter()
        .map(|p| p["text"].as_str().or(p.as_str()).unwrap_or(if p["type"].as_str().is_some_and(|t| t.contains("image")) { "[이미지]" } else { "" }))
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// Messages of a child after row `after`. `key` is its session id or its subagent id; a compaction that moved the child
/// to a new session keeps the subagent id, so every segment is read.
pub fn page_from(db: &Path, key: &str, after: i64) -> Result<Page, String> {
    let c = open(db)?;
    let err = |e: rusqlite::Error| format!("Hermes 기록을 읽지 못했습니다: {e}");
    let ids: Vec<String> = c
        .prepare(
            "WITH k(sub) AS (SELECT COALESCE((SELECT json_extract(model_config, '$._subagent_id') FROM sessions WHERE id = ?1), ?1)) \
             SELECT id FROM sessions, k WHERE id = ?1 \
             OR CASE WHEN instr(model_config, k.sub) > 0 THEN json_extract(model_config, '$._subagent_id') = k.sub ELSE 0 END",
        )
        .and_then(|mut q| q.query_map([key], |r| r.get(0))?.collect())
        .map_err(err)?;
    if ids.is_empty() {
        return Ok(Page { rows: vec![], last: after, more: false }); // a child that just started may not be stored yet
    }
    let marks = vec!["?"; ids.len()].join(",");
    // SELECT *: older databases lack some of the columns, which then read as None
    let mut q = c
        .prepare(&format!("SELECT * FROM messages WHERE session_id IN ({marks}) AND id > {after} ORDER BY id LIMIT {}", PAGE + 1))
        .map_err(err)?;
    let mut found: Vec<(i64, Option<Message>)> = q
        .query_map(params_from_iter(&ids), |r| {
            let uid = text(r, "message_uid");
            let flag = |col: &str| r.get::<_, Option<i64>>(col).ok().flatten();
            // without a uid a replaced copy cannot be told apart, so only rows still shown count
            let replaced = uid.is_none() && flag("active") == Some(0) && flag("compacted") != Some(1);
            // the summary compaction writes for the model; nobody said it, and the messages it stands for are still stored
            let gone = replaced || flag("_compressed_summary") == Some(1);
            let m = Message {
                uid,
                role: text(r, "role").unwrap_or_default(),
                content: content_text(text(r, "content").unwrap_or_default()),
                tool_call_id: text(r, "tool_call_id"),
                tool_name: text(r, "tool_name"),
                tool_calls: text(r, "tool_calls").and_then(|s| serde_json::from_str(&s).ok()),
                reasoning: text(r, "reasoning").or_else(|| text(r, "reasoning_content")),
                display_kind: text(r, "display_kind"),
            };
            Ok((r.get("id")?, (!gone).then_some(m)))
        })
        .and_then(|rows| rows.collect())
        .map_err(err)?;
    let more = found.len() > PAGE;
    found.truncate(PAGE);
    Ok(Page { last: found.last().map_or(after, |(id, _)| *id), rows: found.into_iter().filter_map(|(_, m)| m).collect(), more })
}

/// The goal inside a child's first message ("CONTEXT: ... TASK:\n<goal>").
fn goal_of(first: &str) -> String {
    let s = first.rsplit_once("\nTASK:\n").map_or(first, |(_, g)| g);
    s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(300).collect()
}

/// Every child, at any depth, that conversation `parent` ever started, oldest first.
pub fn children_from(db: &Path, parent: &str, now_s: f64) -> Result<Vec<Child>, String> {
    let c = open(db)?;
    let mut q = c
        .prepare(
            "WITH RECURSIVE t(id, up, depth) AS (SELECT ?1, NULL, -1 UNION \
               SELECT s.id, t.id, t.depth + 1 FROM sessions s JOIN t ON s.parent_session_id = t.id WHERE s.source = 'subagent' AND t.depth < 20) \
             SELECT s.id, COALESCE(json_extract(s.model_config, '$._subagent_id'), s.id), \
               CASE WHEN t.depth > 0 THEN (SELECT COALESCE(json_extract(p.model_config, '$._subagent_id'), p.id) FROM sessions p WHERE p.id = t.up) END, \
               t.depth, s.model, s.started_at, s.ended_at, s.tool_call_count, s.input_tokens, s.output_tokens, \
               (SELECT content FROM messages m WHERE m.session_id = s.id AND m.role = 'user' ORDER BY m.id LIMIT 1), \
               (SELECT MAX(m.timestamp) FROM messages m WHERE m.session_id = s.id) \
             FROM t JOIN sessions s ON s.id = t.id WHERE t.depth >= 0 ORDER BY s.started_at, s.id",
        )
        .map_err(|e| e.to_string())?;
    let rows = q
        .query_map([parent], |r| {
            let st = |i: usize| r.get::<_, Option<String>>(i).ok().flatten().unwrap_or_default();
            let num = |i: usize| r.get::<_, Option<f64>>(i).ok().flatten();
            let (started_at, ended_at) = (num(5).unwrap_or(0.0), num(6));
            Ok(Child {
                session_id: r.get(0)?,
                id: r.get(1)?,
                parent_id: r.get(2)?,
                depth: r.get(3)?,
                goal: goal_of(&content_text(st(10))),
                model: st(4),
                started_at,
                ended_at,
                running: ended_at.is_none() && now_s - num(11).unwrap_or(started_at).max(started_at) < SILENT_S,
                tool_count: num(7).unwrap_or(0.0) as u64,
                input: num(8).unwrap_or(0.0) as u64,
                output: num(9).unwrap_or(0.0) as u64,
                error: None,
            })
        })
        .and_then(|rows| rows.collect::<Result<Vec<Child>, _>>())
        .map_err(|e| e.to_string())?;
    // a child compaction moved to another session has several rows with one id: the newest one speaks for it, in the first one's place
    let mut out: Vec<Child> = vec![];
    for r in rows {
        match out.iter_mut().find(|c| c.id == r.id) {
            Some(c) => {
                *c = Child { goal: std::mem::take(&mut c.goal), started_at: c.started_at, parent_id: c.parent_id.take(), depth: c.depth,
                    tool_count: c.tool_count + r.tool_count, input: c.input + r.input, output: c.output + r.output, ..r }
            }
            None => out.push(r),
        }
    }
    for k in &mut out {
        if k.parent_id.as_ref() == Some(&k.id) {
            k.parent_id = None;
        }
    }
    let errors = errors_of(&c).unwrap_or_default(); // older databases have no such table
    for k in out.iter_mut().filter(|k| !k.running) {
        k.error = errors.get(&k.id).cloned().flatten();
    }
    Ok(out)
}

/// Failure reason (None: completed) per subagent id, from the results Hermes keeps of background delegations. The latest result counts.
fn errors_of(c: &Connection) -> rusqlite::Result<HashMap<String, Option<String>>> {
    c.prepare(
        "SELECT json_extract(r.value, '$.subagent_id'), json_extract(r.value, '$.status') = 'completed', \
           COALESCE(json_extract(r.value, '$.error'), json_extract(r.value, '$.failure_reason'), json_extract(r.value, '$.status'), '') \
         FROM async_delegations d, json_each(CASE WHEN json_valid(d.result_json) THEN d.result_json ELSE '{}' END, '$.results') r \
         WHERE json_extract(r.value, '$.subagent_id') IS NOT NULL ORDER BY d.dispatched_at",
    )?
    .query_map([], |r| Ok((r.get(0)?, if r.get::<_, Option<bool>>(1)?.unwrap_or(false) { None } else { Some(r.get(2)?) })))?
    .collect()
}

#[tauri::command]
pub async fn subagent_transcript(id: String, after: i64) -> Result<Page, String> {
    let db = crate::hermes::home().join("state.db");
    tauri::async_runtime::spawn_blocking(move || page_from(&db, &id, after)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn subagent_children(parent: String) -> Result<Vec<Child>, String> {
    let db = crate::hermes::home().join("state.db");
    tauri::async_runtime::spawn_blocking(move || children_from(&db, &parent, perch_hook::now() as f64)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> (tempfile::TempDir, std::path::PathBuf) {
        let t = tempfile::tempdir().unwrap();
        let p = t.path().join("state.db");
        Connection::open(&p).unwrap().execute_batch(
            "CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, model TEXT, model_config TEXT, parent_session_id TEXT, started_at REAL, ended_at REAL, \
               tool_call_count INTEGER, input_tokens INTEGER, output_tokens INTEGER);
             CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, tool_call_id TEXT, tool_calls TEXT, tool_name TEXT, \
               timestamp REAL, reasoning TEXT, active INTEGER, compacted INTEGER, display_kind TEXT, message_uid TEXT);
             INSERT INTO sessions VALUES ('p','tui','m',NULL,NULL,1,NULL,0,0,0), ('fork','tui','m','{}','p',2,NULL,0,0,0),
               ('c1','subagent','mA','{\"_subagent_id\":\"sa-0-a\"}','p',10,20,3,100,5), ('c2','subagent','mB','{\"_subagent_id\":\"sa-1-b\"}','p',11,NULL,1,7,1),
               ('n1','subagent','mC','{\"_subagent_id\":\"sa-0-c\"}','c1',12,15,0,0,0), ('old','subagent','mD',NULL,'p',13,NULL,0,0,0);
             INSERT INTO messages VALUES (1,'c1','user','CONTEXT:\nx\n\nTASK:\nDo  it',NULL,NULL,NULL,10,NULL,0,1,NULL,'u1'),
               (2,'c1','assistant','',NULL,'[{\"id\":\"t1\",\"function\":{\"name\":\"terminal\",\"arguments\":\"{}\"}}]',NULL,11,'hmm',1,0,NULL,'u2'),
               (3,'c2','user','other',NULL,NULL,NULL,2000,NULL,1,0,NULL,'u9'),
               (4,'c1','tool','{\"output\":\"hi\"}','t1',NULL,'terminal',12,NULL,1,0,NULL,'u3'),
               (5,'c1','user','replaced',NULL,NULL,NULL,12,NULL,0,0,NULL,NULL);",
        ).unwrap();
        (t, p)
    }

    #[test]
    fn page_by_session_or_subagent_id_and_since() {
        let (_t, p) = db();
        let a = page_from(&p, "sa-0-a", 0).unwrap();
        assert_eq!((a.rows.len(), a.last, a.more), (3, 5, false)); // row 5: replaced and without a uid
        assert_eq!(a.rows, page_from(&p, "c1", 0).unwrap().rows);
        assert_eq!(a.rows[1].tool_calls.as_ref().unwrap()[0]["id"], "t1");
        assert_eq!((a.rows[1].reasoning.as_deref(), a.rows[2].content.as_str()), (Some("hmm"), "{\"output\":\"hi\"}"));
        assert_eq!(page_from(&p, "c1", 2).unwrap().rows.len(), 1);
        let end = page_from(&p, "c1", 5).unwrap();
        assert_eq!((end.rows.len(), end.last), (0, 5));
        let none = page_from(&p, "nope", 7).unwrap();
        assert_eq!((none.rows.len(), none.last), (0, 7));
        assert!(page_from(&p.with_file_name("none.db"), "c1", 0).is_err());
    }

    #[test]
    fn a_rotated_child_reads_as_one() {
        let (_t, p) = db();
        Connection::open(&p).unwrap().execute_batch(
            "INSERT INTO sessions VALUES ('c1b','subagent','mA','{\"_subagent_id\":\"sa-0-a\"}','c1',21,30,2,1,1);
             INSERT INTO messages VALUES (6,'c1b','assistant','done',NULL,NULL,NULL,22,NULL,1,0,NULL,'u4');",
        ).unwrap();
        assert_eq!(page_from(&p, "c1", 0).unwrap().rows.last().unwrap().content, "done");
        let kids = children_from(&p, "p", 2100.0).unwrap();
        let c = kids.iter().find(|c| c.id == "sa-0-a").unwrap();
        assert_eq!((kids.len(), c.session_id.as_str(), c.goal.as_str(), c.tool_count, c.parent_id.as_deref(), c.ended_at), (4, "c1b", "Do it", 5, None, Some(30.0)));
    }

    #[test]
    fn compaction_summaries_are_left_out() {
        let (_t, p) = db();
        Connection::open(&p).unwrap().execute_batch(
            "ALTER TABLE messages ADD COLUMN _compressed_summary INTEGER;
             INSERT INTO messages (id, session_id, role, content, active, message_uid, _compressed_summary) VALUES (6,'c1','assistant','[CONTEXT COMPACTION]',1,'u5',1);",
        ).unwrap();
        let a = page_from(&p, "c1", 0).unwrap();
        assert_eq!((a.rows.len(), a.last), (3, 6));
    }

    #[test]
    fn a_failed_child_tells_why() {
        let (_t, p) = db();
        Connection::open(&p).unwrap().execute_batch(
            "CREATE TABLE async_delegations (dispatched_at REAL, result_json TEXT);
             INSERT INTO async_delegations VALUES (1, '{\"results\":[{\"subagent_id\":\"sa-0-a\",\"status\":\"failed\",\"error\":\"HTTP 400\"},{\"subagent_id\":\"sa-0-c\",\"status\":\"failed\"}]}'),
               (2, '{\"results\":[{\"subagent_id\":\"sa-0-c\",\"status\":\"completed\"}]}'), (3, NULL), (4, 'broken');",
        ).unwrap();
        let kids = children_from(&p, "p", 2100.0).unwrap();
        let errors: Vec<_> = kids.iter().map(|k| k.error.as_deref()).collect();
        assert_eq!(errors, [Some("HTTP 400"), None, None, None]); // sa-0-c was continued and completed
    }

    #[test]
    fn a_long_page_says_there_is_more() {
        let (_t, p) = db();
        let c = Connection::open(&p).unwrap();
        for i in 0..PAGE {
            c.execute("INSERT INTO messages (session_id, role, content, active, message_uid) VALUES ('c1','assistant','x',1,?1)", [format!("m{i}")]).unwrap();
        }
        let a = page_from(&p, "c1", 0).unwrap();
        assert!(a.more);
        let b = page_from(&p, "c1", a.last).unwrap();
        assert_eq!((a.rows.len() + b.rows.len(), b.more), (PAGE + 3, false));
    }

    #[test]
    fn children_of_a_conversation() {
        let (_t, p) = db();
        let kids = children_from(&p, "p", 2100.0).unwrap();
        let brief: Vec<_> = kids.iter().map(|c| (c.id.as_str(), c.parent_id.as_deref(), c.depth, c.running)).collect();
        // the fork is no child; 'old' never closed but has been silent for longer than SILENT_S
        assert_eq!(brief, [("sa-0-a", None, 0, false), ("sa-1-b", None, 0, true), ("sa-0-c", Some("sa-0-a"), 1, false), ("old", None, 0, false)]);
        assert_eq!((kids[0].goal.as_str(), kids[0].model.as_str(), kids[1].goal.as_str()), ("Do it", "mA", "other"));
        assert!(children_from(&p, "nobody", 0.0).unwrap().is_empty());
    }

    #[test]
    fn content_parts() {
        assert_eq!(content_text("plain".into()), "plain");
        assert_eq!(content_text("\0json:[{\"type\":\"text\",\"text\":\"a\"},{\"type\":\"image_url\"}]".into()), "a\n[이미지]");
    }
}
