//! Oh My Pi (`omp`) token usage and session list, read from its session logs. Read-only, no hook, nothing registered into omp.
//! Layout (can1357/oh-my-pi): `<agent dir>/sessions/<encoded cwd>/<timestamp>_<id>.jsonl`, `<agent dir>` = `$PI_CODING_AGENT_DIR`
//! or `~/<$PI_CONFIG_DIR or .omp>/agent` (packages/utils/src/dirs.ts). Line 1 is a `title` slot, then the `session` header
//! (id, cwd, timestamp, title) and `message` entries whose assistant `usage` has input/output/cacheRead/cacheWrite/cost.total
//! (packages/coding-agent/src/session/session-entries.ts, packages/catalog/src/types.ts).
use crate::desk;
use crate::sessions::{SessionInfo, Usage};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};

const MAX_FILES: usize = 3000;
const MAX_BYTES: u64 = 64 << 20; // per file; a longer log counts only its first 64 MiB
// the import list reads no further than this to find the first user message
const HEAD_BYTES: u64 = 4 << 20;
const HEAD_LINES: usize = 200;

// ponytail: XDG_* data dirs and named profiles (OMP_PROFILE) relocate omp's sessions; not followed, add when asked.
pub fn sessions_root() -> PathBuf {
    let e = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
    if let Some(d) = e("PI_CODING_AGENT_DIR") {
        return PathBuf::from(d).join("sessions");
    }
    let home = e("USERPROFILE").or_else(|| e("HOME")).unwrap_or_default();
    PathBuf::from(home).join(e("PI_CONFIG_DIR").unwrap_or_else(|| ".omp".into())).join("agent").join("sessions")
}

/// "2026-05-01T12:34:56.789Z" -> epoch seconds.
fn iso_secs(s: &str) -> Option<u64> {
    let n = |r: std::ops::Range<usize>| s.get(r)?.parse::<i64>().ok();
    let (y, m, d, h, mi, se) = (n(0..4)?, n(5..7)?, n(8..10)?, n(11..13)?, n(14..16)?, n(17..19)?);
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let days = era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468;
    u64::try_from(days * 86400 + h * 3600 + mi * 60 + se).ok()
}

fn count(v: &Value, k: &str) -> u64 {
    v.get(k).and_then(Value::as_f64).unwrap_or(0.0).max(0.0) as u64
}

/// One session log: header + summed assistant usage. `seen` holds entry ids already counted (forks copy their parent's entries).
/// Malformed or cut-off lines are skipped. None when there is no header or no tokens.
fn parse(r: impl BufRead, seen: &mut HashSet<String>) -> Option<(String, String, Option<String>, Usage)> {
    let (mut id, mut cwd, mut title, mut u) = (None, String::new(), None, Usage::default());
    let mut slot: Option<String> = None;
    for line in r.lines().map_while(Result::ok) {
        // omp writes compact JSON.stringify lines; big tool-output lines have none of these, skip them before parsing
        if !(line.contains("\"usage\"") || line.contains("\"type\":\"session\"") || line.contains("\"type\":\"title\"")) {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        let st = |k: &str| v.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from);
        match v.get("type").and_then(Value::as_str) {
            Some("title") => slot = st("title"),
            Some("session") if id.is_none() => {
                id = st("id");
                cwd = st("cwd").unwrap_or_default();
                title = st("title");
                u.started_at = st("timestamp").and_then(|t| iso_secs(&t)).unwrap_or(0);
            }
            Some("message") => {
                let Some(m) = v.get("message").filter(|m| m.get("role").and_then(Value::as_str) == Some("assistant")) else { continue };
                let Some(g) = m.get("usage") else { continue };
                if let Some(eid) = st("id") {
                    if !seen.insert(format!("{eid}@{}", st("timestamp").unwrap_or_default())) {
                        continue;
                    }
                }
                u.input += count(g, "input");
                u.output += count(g, "output");
                u.cache_read += count(g, "cacheRead");
                u.cache_write += count(g, "cacheWrite");
                u.api_calls += 1;
                if let Some(c) = g.get("cost").and_then(|c| c.get("total")).and_then(Value::as_f64) {
                    u.cost_usd = Some(u.cost_usd.unwrap_or(0.0) + c);
                }
                if let Some(md) = m.get("model").and_then(Value::as_str) {
                    u.model = md.into();
                }
            }
            _ => {}
        }
    }
    let id = id?;
    (u.input + u.output + u.cache_read + u.cache_write > 0).then(|| (id, cwd, slot.or(title), u))
}

/// Session logs under `root`, oldest first, at most the newest MAX_FILES.
fn session_files(root: &Path) -> Vec<PathBuf> {
    let ls = |d: &Path| std::fs::read_dir(d).into_iter().flatten().flatten().map(|e| e.path()).collect::<Vec<_>>();
    let mut files: Vec<PathBuf> = ls(root).into_iter().filter(|p| p.is_dir()).flat_map(|d| ls(&d))
        .filter(|p| p.extension().is_some_and(|x| x == "jsonl") && p.is_file()).collect();
    // file names start with the creation time, so a parent sorts before its forks
    files.sort_by(|a, b| a.file_name().cmp(&b.file_name()));
    if files.len() > MAX_FILES {
        files.drain(..files.len() - MAX_FILES);
    }
    files
}

pub struct Head {
    pub id: String,
    pub cwd: String,
    pub title: Option<String>,
    pub prompt: String,
    /// file mtime, epoch seconds
    pub last_used: u64,
}

/// Title slot, `session` header and first user message; stops there. None without a header or a user message.
fn head(r: impl Read) -> Option<(String, String, Option<String>, String)> {
    let (mut id, mut cwd, mut title, mut slot) = (None, String::new(), None, None);
    for line in BufReader::new(r.take(HEAD_BYTES)).lines().take(HEAD_LINES).map_while(Result::ok) {
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        let st = |k: &str| v.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from);
        match v.get("type").and_then(Value::as_str) {
            Some("title") => slot = st("title"),
            Some("session") if id.is_none() => (id, cwd, title) = (st("id"), st("cwd").unwrap_or_default(), st("title")),
            Some("message") if v["message"]["role"] == "user" => {
                return Some((id?, cwd, slot.or(title), crate::import::prompt_text(&v["message"]["content"])));
            }
            _ => {}
        }
    }
    None
}

/// Every resumable-looking omp session under `root`; an id repeated in several files keeps the newest.
pub fn heads(root: &Path) -> Vec<Head> {
    let mut out: HashMap<String, Head> = HashMap::new();
    for p in session_files(root) {
        let Ok(f) = File::open(&p) else { continue };
        let last_used = f.metadata().and_then(|m| m.modified()).ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
        let Some((id, cwd, title, prompt)) = head(f) else { continue };
        if !perch_hook::safe_id(&id) || id.starts_with('-') || out.get(&id).is_some_and(|h| h.last_used > last_used) {
            continue;
        }
        out.insert(id.clone(), Head { id, cwd, title, prompt, last_used });
    }
    out.into_values().collect()
}

/// Every omp session under `root` that has tokens, as closed sessions (empty if the folder is missing).
pub fn usage_history_from(root: &Path) -> Vec<SessionInfo> {
    let files = session_files(root);
    let (mut seen, mut git, mut out) = (HashSet::new(), HashMap::new(), vec![]);
    for p in files {
        let Ok(f) = File::open(&p) else { continue };
        let Some((id, cwd, title, usage)) = parse(BufReader::new(f.take(MAX_BYTES)), &mut seen) else { continue };
        let (repo_root, branch) = if cwd.is_empty() { (None, None) } else { git.entry(cwd.clone()).or_insert_with(|| desk::git_info(Path::new(&cwd))).clone() };
        out.push(SessionInfo {
            agent: "omp".into(), session_id: id, state: "closed".into(), since: usage.started_at, turn_start: None, last_turn: None, busy_total: 0, steps: 0,
            tool: String::new(), tool_detail: String::new(), prompt: String::new(), pending: None, asks: false, ask: String::new(), reply: String::new(), subagents: vec![], todos: vec![],
            seen: usage.started_at, pane_id: None, parent_id: None, pane: None, source: None, message_count: None, title, cwd, repo_root, branch, usage: Some(usage),
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    // trimmed from the omp v3 log format: title slot, header, user/assistant messages, a junk line, a torn last line
    const LOG: &str = r#"{"type":"title","v":1,"title":"Fix the build","source":"auto","updatedAt":"2026-05-01T12:00:00.000Z","pad":"   "}
{"type":"session","version":3,"id":"s1","timestamp":"2026-05-01T12:00:00.000Z","cwd":"/w/app","title":"old"}
{"type":"model_change","id":"a0","parentId":null,"timestamp":"2026-05-01T12:00:00.100Z","model":"anthropic/claude-sonnet"}
{"type":"message","id":"a1","parentId":null,"timestamp":"2026-05-01T12:00:01.000Z","message":{"role":"user","content":"hi"}}
{"type":"message","id":"a2","parentId":"a1","timestamp":"2026-05-01T12:00:05.000Z","message":{"role":"assistant","model":"claude-sonnet","usage":{"input":100,"output":20,"cacheRead":300,"cacheWrite":50,"totalTokens":470,"cost":{"total":0.01}}}}
not json at all
{"type":"message","id":"a3","parentId":"a2","timestamp":"2026-05-01T12:00:09.000Z","message":{"role":"assistant","model":"claude-opus","usage":{"input":10,"output":5,"cacheRead":0,"cacheWrite":0,"cost":{"total":0.02}}}}
{"type":"message","id":"a4","parentId":"a3","timestamp":"2026-05-01T12:00:10.000Z","message":{"role":"assistant","usa"#;

    #[test]
    fn sums_usage_and_skips_bad_lines() {
        let (id, cwd, title, u) = parse(LOG.as_bytes(), &mut HashSet::new()).unwrap();
        assert_eq!((id.as_str(), cwd.as_str(), title.as_deref()), ("s1", "/w/app", Some("Fix the build")));
        assert_eq!((u.input, u.output, u.cache_read, u.cache_write, u.api_calls), (110, 25, 300, 50, 2));
        assert_eq!((u.model.as_str(), u.started_at), ("claude-opus", 1777636800));
        assert!((u.cost_usd.unwrap() - 0.03).abs() < 1e-9);
    }

    #[test]
    fn dedups_forked_entries_and_skips_empty() {
        let mut seen = HashSet::new();
        assert!(parse(LOG.as_bytes(), &mut seen).is_some());
        assert!(parse(LOG.as_bytes(), &mut seen).is_none(), "a fork's copied entries are not counted twice");
        assert!(parse(&b""[..], &mut HashSet::new()).is_none());
    }

    #[test]
    fn reads_heads() {
        let t = tempfile::tempdir().unwrap();
        let d = t.path().join("--w-app--");
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("1_s1.jsonl"), LOG).unwrap();
        std::fs::write(d.join("2_s2.jsonl"), r#"{"type":"session","id":"s2","cwd":"/w"}
{"type":"message","message":{"role":"user","content":[{"type":"text","text":"  fix\n it "},{"type":"image","data":"x"}]}}"#).unwrap();
        std::fs::write(d.join("3_empty.jsonl"), r#"{"type":"session","id":"s3","cwd":"/w"}"#).unwrap();
        std::fs::write(d.join("4_bad.jsonl"), r#"{"type":"session","id":"a&b"}
{"type":"message","message":{"role":"user","content":"x"}}"#).unwrap();
        let mut h = heads(t.path());
        h.sort_by(|a, b| a.id.cmp(&b.id));
        let got: Vec<_> = h.iter().map(|h| (h.id.as_str(), h.cwd.as_str(), h.title.as_deref(), h.prompt.as_str())).collect();
        assert_eq!(got, [("s1", "/w/app", Some("Fix the build"), "hi"), ("s2", "/w", None, "fix it")]);
        assert!(h[0].last_used > 0);
    }

    #[test]
    fn reads_project_dirs() {
        let t = tempfile::tempdir().unwrap();
        let d = t.path().join("--w-app--");
        std::fs::create_dir_all(d.join("2026_s1")).unwrap(); // artifacts dir, ignored
        std::fs::write(d.join("2026_s1.jsonl"), LOG).unwrap();
        let h = usage_history_from(t.path());
        assert_eq!((h.len(), h[0].agent.as_str(), h[0].session_id.as_str()), (1, "omp", "s1"));
        assert!(usage_history_from(&t.path().join("none")).is_empty());
    }
}
