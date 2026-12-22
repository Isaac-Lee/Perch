//! Sessions made outside Perch (Hermes' state.db, omp's logs; both only read) and their import as closed session files.
use crate::{desk, omp};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::Duration;

const PROMPT_MAX: usize = 200;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub agent: String,
    pub session_id: String,
    pub title: Option<String>,
    pub prompt: String,
    pub cwd: String,
    pub repo_root: Option<String>,
    pub branch: Option<String>,
    pub last_used: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pick {
    pub agent: String,
    pub session_id: String,
}

/// Message content (a string, or an array of parts of which the text ones count) as one clipped line.
pub fn prompt_text(content: &Value) -> String {
    let text = match content {
        Value::String(s) => s.clone(),
        Value::Array(a) => a.iter().filter(|p| p["type"] == "text").filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join(" "),
        _ => String::new(),
    };
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(PROMPT_MAX).collect()
}

fn hermes_prompt(raw: &str) -> String {
    // Hermes stores list content as "\0json:[...]"
    let parsed = serde_json::from_str::<Value>(raw.strip_prefix("\0json:").unwrap_or(raw)).ok().filter(Value::is_array);
    let text = prompt_text(&parsed.unwrap_or_else(|| Value::String(raw.into())));
    // drops control frames (e.g. a compaction summary) and image notes, as the hook does
    perch_hook::user_prompt(&text).unwrap_or_default()
}

fn hermes(db: &Path) -> Vec<Candidate> {
    let Ok(c) = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX) else { return vec![] };
    let _ = c.busy_timeout(Duration::from_millis(200));
    let have: HashSet<String> = c.prepare("PRAGMA table_info(sessions)")
        .and_then(|mut q| q.query_map([], |r| r.get(1))?.collect())
        .unwrap_or_default();
    // older databases lack some columns: those read as NULL
    let cols = ["id", "source", "end_reason", "message_count", "title", "cwd", "git_repo_root", "git_branch",
        "started_at", "ended_at", "last_activity_at"]
        .map(|n| if have.contains(n) { format!("s.{n}") } else { "NULL".into() })
        .join(", ");
    let first = "(SELECT content FROM messages m WHERE m.session_id = s.id AND m.role = 'user' ORDER BY m.timestamp, m.id LIMIT 1)";
    let sql = |first: &str| format!("SELECT {cols}, {first} FROM sessions s");
    // no usable messages table: list without prompts
    let Ok(mut q) = c.prepare(&sql(first)).or_else(|_| c.prepare(&sql("NULL"))) else { return vec![] };
    let Ok(rows) = q.query_map([], |r| {
        let st = |i: usize| r.get::<_, Option<String>>(i).ok().flatten().filter(|s| !s.is_empty());
        let num = |i: usize| r.get::<_, Option<f64>>(i).ok().flatten();
        let id = st(0).unwrap_or_default();
        let skip = !perch_hook::safe_id(&id) || id.starts_with('-') || id.starts_with("cron_") || id.starts_with("bg_")
            || matches!(st(1).as_deref(), Some("cron" | "subagent"))
            || st(2).as_deref() == Some("compression") // its continuation is another row
            || num(3) == Some(0.0);
        Ok((!skip).then(|| Candidate {
            agent: "hermes".into(), session_id: id, title: st(4), prompt: st(11).map(|p| hermes_prompt(&p)).unwrap_or_default(),
            cwd: st(5).unwrap_or_default(), repo_root: st(6), branch: st(7),
            last_used: [num(8), num(9), num(10)].into_iter().flatten().fold(0.0, f64::max) as u64,
        }))
    }) else { return vec![] };
    rows.flatten().flatten().collect()
}

/// Both agents' sessions, newest first.
pub fn list_from(db: &Path, omp_root: &Path) -> Vec<Candidate> {
    let mut out = hermes(db);
    out.extend(omp::heads(omp_root).into_iter().map(|h| Candidate {
        agent: "omp".into(), session_id: h.id, title: h.title, prompt: h.prompt, cwd: h.cwd, repo_root: None, branch: None, last_used: h.last_used,
    }));
    let mut git = HashMap::new();
    for s in out.iter_mut().filter(|s| s.repo_root.is_none() && !s.cwd.is_empty()) {
        let (root, branch) = git.entry(s.cwd.clone()).or_insert_with(|| desk::git_info(Path::new(&s.cwd))).clone();
        s.repo_root = root;
        s.branch = s.branch.take().or(branch);
    }
    out.sort_by(|a, b| b.last_used.cmp(&a.last_used).then_with(|| a.session_id.cmp(&b.session_id)));
    out
}

fn list() -> Vec<Candidate> {
    list_from(&crate::hermes::home().join("state.db"), &omp::sessions_root())
}

/// Writes a state file for each picked session found in `found`. Returns how many could not be written.
fn write_picks(dir: &Path, found: &[Candidate], picks: &[Pick], now: u64) -> usize {
    let by_id: HashMap<(&str, &str), &Candidate> = found.iter().map(|c| ((c.agent.as_str(), c.session_id.as_str()), c)).collect();
    picks.iter().filter(|p| !by_id.get(&(p.agent.as_str(), p.session_id.as_str())).is_some_and(|c| {
        perch_hook::import_closed(dir, &c.agent, &c.session_id, &c.prompt, c.title.as_deref().unwrap_or(""), &c.cwd, now)
    })).count()
}

#[tauri::command]
pub async fn import_list() -> Result<Vec<Candidate>, String> {
    tauri::async_runtime::spawn_blocking(list).await.map_err(|e| e.to_string())
}

/// Only ids come from the webview: title, folder and prompt are read again here.
#[tauri::command]
pub async fn import_sessions(sessions: Vec<Pick>) -> Result<(), String> {
    let failed = tauri::async_runtime::spawn_blocking(move || write_picks(&perch_hook::home().join("sessions"), &list(), &sessions, perch_hook::now()))
        .await
        .map_err(|e| e.to_string())?;
    if failed == 0 { Ok(()) } else { Err(format!("세션 {failed}개를 가져오지 못했습니다")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hermes_filters_prompts_and_old_schema() {
        let t = tempfile::tempdir().unwrap();
        let db = t.path().join("state.db");
        let c = Connection::open(&db).unwrap();
        c.execute_batch(
            "CREATE TABLE sessions (id TEXT, source TEXT, started_at REAL, ended_at REAL, end_reason TEXT, message_count INTEGER, cwd TEXT, title TEXT, last_activity_at REAL);
             CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp REAL);
             INSERT INTO sessions VALUES ('a','cli',10,20,NULL,3,'/w','T',30), ('b','cli',40,NULL,NULL,1,NULL,NULL,NULL),
               ('cron_1','cli',1,1,NULL,1,NULL,NULL,1), ('bg_1','cli',1,1,NULL,1,NULL,NULL,1), ('c','cron',1,1,NULL,1,NULL,NULL,1),
               ('s','subagent',1,1,NULL,1,NULL,NULL,1), ('e','cli',1,1,NULL,0,NULL,NULL,1), ('z','cli',1,1,'compression',1,NULL,NULL,1);
             INSERT INTO messages (session_id, role, content, timestamp) VALUES ('a','assistant','no',1), ('a','user','  first\n  one ',2), ('a','user','second',3);",
        ).unwrap();
        c.execute("INSERT INTO messages (session_id, role, content, timestamp) VALUES ('b','user',?1,1)",
            ["\0json:[{\"type\":\"text\",\"text\":\"look\"},{\"type\":\"image_url\"}]"]).unwrap();
        let got = list_from(&db, &t.path().join("none"));
        let rows: Vec<_> = got.iter().map(|s| (s.session_id.as_str(), s.prompt.as_str(), s.last_used, s.title.as_deref())).collect();
        assert_eq!(rows, [("b", "look", 40, None), ("a", "first one", 30, Some("T"))]);
        c.execute_batch("ALTER TABLE sessions DROP COLUMN last_activity_at; ALTER TABLE sessions DROP COLUMN end_reason; DROP TABLE messages;").unwrap();
        let got = list_from(&db, &t.path().join("none"));
        let rows: Vec<_> = got.iter().map(|s| (s.session_id.as_str(), s.prompt.as_str(), s.last_used)).collect();
        assert_eq!(rows, [("b", "", 40), ("a", "", 20), ("z", "", 1)]);
        assert!(list_from(&t.path().join("no.db"), &t.path().join("none")).is_empty() && !t.path().join("no.db").exists());
    }

    #[test]
    fn writes_only_listed_picks() {
        let t = tempfile::tempdir().unwrap();
        let found = [Candidate { agent: "omp".into(), session_id: "a".into(), title: None, prompt: "p".into(), cwd: "/w".into(), repo_root: None, branch: None, last_used: 1 }];
        let pick = |agent: &str, id: &str| Pick { agent: agent.into(), session_id: id.into() };
        assert_eq!(write_picks(t.path(), &found, &[pick("omp", "a"), pick("hermes", "a"), pick("omp", "nope")], 5), 2);
        assert!(t.path().join("omp-a.json").exists() && !t.path().join("hermes-a.json").exists());
    }
}
