use crate::desk::{self, Desk, PaneInfo};
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Serialize, Clone, PartialEq, Debug, Default)]
pub struct Pending {
    pub kind: String,
    pub id: String,
    pub text: String,
}

#[derive(Serialize, Clone, PartialEq, Debug)]
pub struct Sub {
    pub id: String,
    pub role: String,
    pub goal: String,
    pub start: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
}

#[derive(Serialize, Clone, PartialEq, Debug)]
pub struct Todo {
    pub text: String,
    pub status: String,
}

#[derive(Serialize, Clone, PartialEq, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub model: String,
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub reasoning: u64,
    pub api_calls: u64,
    pub cost_usd: Option<f64>,
    pub started_at: u64,
}

#[derive(Serialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub agent: String,
    pub session_id: String,
    pub state: String,
    pub since: u64,
    pub turn_start: Option<u64>,
    /// seconds the last finished turn took; None if unknown
    pub last_turn: Option<u64>,
    /// seconds of all finished turns in this session (hook-tracked); 0 if unknown
    pub busy_total: u64,
    pub steps: u64,
    pub tool: String,
    pub tool_detail: String,
    pub prompt: String,
    pub pending: Option<Pending>,
    /// the last reply ended with a question (post_llm_call heuristic) and `ask` is its one-line preview
    pub asks: bool,
    pub ask: String,
    /// first line of the last reply (notification body)
    pub reply: String,
    pub subagents: Vec<Sub>,
    pub todos: Vec<Todo>,
    pub seen: u64,
    pub pane_id: Option<String>,
    /// For a `bg_` background run: the session that started it (see `bg_parent`)
    pub parent_id: Option<String>,
    /// `pane` from the state file (the adapter saw PERCH_PANE); internal, not part of the contract
    #[serde(skip)]
    pub pane: Option<String>,
    /// state.db `source` / `message_count` (None = no row or older schema); internal, used by `decorate` to hide non-user sessions
    #[serde(skip)]
    pub source: Option<String>,
    #[serde(skip)]
    pub message_count: Option<u64>,
    pub title: Option<String>,
    pub cwd: String,
    pub repo_root: Option<String>,
    pub branch: Option<String>,
    pub usage: Option<Usage>,
}

/// Last published snapshot; the poller thread is the only writer.
#[derive(Default)]
pub struct Sessions(Mutex<Vec<SessionInfo>>);

impl Sessions {
    fn set_if_changed(&self, v: &[SessionInfo]) -> bool {
        let mut g = self.0.lock().unwrap();
        if *g == v {
            return false;
        }
        *g = v.to_vec();
        true
    }
    pub fn get(&self) -> Vec<SessionInfo> {
        self.0.lock().unwrap().clone()
    }
}

pub(crate) fn parse_state(v: &Value) -> Option<SessionInfo> {
    let s = |k: &str| v[k].as_str().unwrap_or("").to_string();
    let n = |k: &str| v[k].as_u64().unwrap_or(0);
    let session_id = v["sessionId"].as_str().filter(|s| !s.is_empty())?.to_string();
    let pending = v["pending"].as_object().map(|_| {
        let p = &v["pending"];
        let f = |k: &str| p[k].as_str().unwrap_or("").to_string();
        Pending { kind: f("kind"), id: f("id"), text: f("text") }
    });
    let mut subagents: Vec<Sub> = v["subagents"].as_object().into_iter().flatten().map(|(id, o)| Sub {
        id: id.clone(),
        role: o["role"].as_str().unwrap_or("").into(),
        goal: o["goal"].as_str().unwrap_or("").into(),
        start: o["start"].as_u64().unwrap_or(0),
        tool: o["tool"].as_str().map(String::from),
    }).collect();
    subagents.sort_by(|a, b| (a.start, &a.id).cmp(&(b.start, &b.id)));
    let todos = v["todos"].as_array().into_iter().flatten().map(|t| Todo {
        text: t["text"].as_str().unwrap_or("").into(),
        status: t["status"].as_str().unwrap_or("pending").into(),
    }).collect();
    Some(SessionInfo {
        agent: if v["agent"].is_string() { s("agent") } else { "hermes".into() },
        session_id,
        state: if v["state"].is_string() { s("state") } else { "idle".into() },
        since: n("since"),
        turn_start: v["turnStart"].as_u64(),
        last_turn: v["lastTurn"].as_u64(),
        busy_total: n("busyTotal"),
        steps: n("steps"),
        tool: s("tool"),
        tool_detail: s("toolDetail"),
        prompt: s("prompt"),
        pending,
        asks: v["asks"].as_bool().unwrap_or(false),
        ask: s("ask"),
        reply: s("reply"),
        subagents,
        todos,
        seen: n("seen"),
        pane_id: None,
        parent_id: None,
        pane: v["pane"].as_str().filter(|s| !s.is_empty()).map(String::from),
        source: None,
        message_count: None,
        // only imported sessions carry these; for Hermes state.db overrides them (see `enrich`)
        title: v["title"].as_str().filter(|s| !s.is_empty()).map(String::from),
        cwd: s("cwd"),
        repo_root: None,
        branch: None,
        usage: None,
    })
}

struct Db {
    title: Option<String>,
    cwd: Option<String>,
    repo_root: Option<String>,
    branch: Option<String>,
    usage: Usage,
    source: Option<String>,
    message_count: Option<u64>,
}

/// Read-only lookup in Hermes' state.db. Any failure (no file, locked, older schema) means "no enrichment".
fn query_db(db: &Path, id: &str) -> Option<Db> {
    if !db.is_file() {
        return None;
    }
    let c = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX).ok()?;
    c.busy_timeout(Duration::from_millis(200)).ok()?;
    // tolerant: a schema without these columns just leaves them unknown
    let (source, message_count) = c
        .query_row("SELECT source, message_count FROM sessions WHERE id = ?1", [id], |r| {
            Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<f64>>(1)?.map(|n| n.max(0.0) as u64)))
        })
        .unwrap_or((None, None));
    c.query_row(
        "SELECT title, cwd, git_repo_root, git_branch, model, started_at, input_tokens, output_tokens, \
         cache_read_tokens, cache_write_tokens, reasoning_tokens, api_call_count, \
         COALESCE(actual_cost_usd, estimated_cost_usd) FROM sessions WHERE id = ?1",
        [id],
        |r| {
            let st = |i: usize| r.get::<_, Option<String>>(i).ok().flatten().filter(|s| !s.is_empty());
            // f64 reads INTEGER and REAL alike; NULL or a wrong type counts as 0
            let num = |i: usize| r.get::<_, Option<f64>>(i).ok().flatten().unwrap_or(0.0).max(0.0) as u64;
            Ok(Db {
                title: st(0),
                cwd: st(1),
                repo_root: st(2),
                branch: st(3),
                usage: Usage {
                    model: st(4).unwrap_or_default(),
                    started_at: num(5),
                    input: num(6),
                    output: num(7),
                    cache_read: num(8),
                    cache_write: num(9),
                    reasoning: num(10),
                    api_calls: num(11),
                    cost_usd: r.get::<_, Option<f64>>(12).ok().flatten(),
                },
                source: source.clone(),
                message_count,
            })
        },
    )
    .ok()
}

fn enrich(db: &Path, info: &mut SessionInfo) {
    if let Some(d) = query_db(db, &info.session_id) {
        info.title = d.title.or(info.title.take());
        info.cwd = d.cwd.unwrap_or_else(|| std::mem::take(&mut info.cwd));
        info.repo_root = d.repo_root;
        info.branch = d.branch;
        info.usage = Some(d.usage);
        info.source = d.source;
        info.message_count = d.message_count;
    }
}

/// Hermes often leaves git_repo_root/git_branch empty, and imported omp files have none; without them a closed session falls into "Shared workspace".
fn fill_git(info: &mut SessionInfo) {
    if info.repo_root.is_none() && !info.cwd.is_empty() {
        let (root, branch) = desk::git_info(Path::new(&info.cwd));
        info.repo_root = root;
        info.branch = info.branch.take().or(branch);
    }
}

type Stamp = (Option<SystemTime>, u64);

const HERMES_REFRESH_MS: u64 = 3000;

fn stamp(path: &Path) -> Stamp {
    std::fs::metadata(path).map(|m| (m.modified().ok(), m.len())).unwrap_or((None, 0))
}

struct Cached {
    key: Stamp,
    info: Option<SessionInfo>,
}

/// Watches `<dir>/*.json`; only files whose mtime/size changed are re-read (and re-enriched from state.db).
pub struct Poller {
    dir: PathBuf,
    db: PathBuf,
    files: HashMap<String, Cached>,
    /// session id -> ms when the poller first saw it (0 = existed before the app looked)
    pub first_seen: HashMap<String, u64>,
    primed: bool,
    /// state.db and its WAL as of the last refresh, and when that was
    db_key: [Stamp; 2],
    refreshed_ms: Option<u64>,
}

impl Poller {
    pub fn new(dir: PathBuf, db: PathBuf) -> Self {
        Poller { dir, db, files: HashMap::new(), first_seen: HashMap::new(), primed: false, db_key: Default::default(), refreshed_ms: None }
    }

    /// Returns true when anything on disk changed since the last call.
    pub fn scan(&mut self, now_ms: u64) -> bool {
        let mut changed = false;
        let mut present = HashSet::new();
        let mut read = HashSet::new();
        // stamped before anything is read, so a write during this scan is seen by a later one
        let mut wal = self.db.clone().into_os_string();
        wal.push("-wal");
        let db_key = [stamp(&self.db), stamp(Path::new(&wal))];
        if let Ok(rd) = std::fs::read_dir(&self.dir) {
            for e in rd.flatten() {
                let name = e.file_name().to_string_lossy().into_owned();
                if !name.ends_with(".json") || name.starts_with('.') {
                    continue;
                }
                let Ok(md) = e.metadata() else { continue };
                if !md.is_file() {
                    continue;
                }
                present.insert(name.clone());
                let key = (md.modified().ok(), md.len());
                if self.files.get(&name).is_some_and(|c| c.key == key) {
                    continue;
                }
                // an unreadable file (e.g. mid-rename on Windows) is retried next tick; a broken one is skipped
                let Ok(text) = std::fs::read_to_string(e.path()) else {
                    present.remove(&name);
                    continue;
                };
                let info = serde_json::from_str::<Value>(&text).ok().and_then(|v| parse_state(&v)).map(|mut i| {
                    if i.agent == "hermes" {
                        enrich(&self.db, &mut i);
                    }
                    fill_git(&mut i);
                    i
                });
                read.insert(name.clone());
                self.files.insert(name, Cached { key, info });
                changed = true;
            }
        }
        let before = self.files.len();
        self.files.retain(|k, _| present.contains(k));
        changed |= before != self.files.len();
        // Hermes writes the final title after the last hook event, so a change to state.db alone re-enriches.
        if db_key != self.db_key && self.refreshed_ms.is_none_or(|t| now_ms.saturating_sub(t) >= HERMES_REFRESH_MS) {
            (self.db_key, self.refreshed_ms) = (db_key, Some(now_ms));
            for (name, c) in &mut self.files {
                let Some(info) = c.info.as_mut() else { continue };
                if read.contains(name) || info.agent != "hermes" || (now_ms / 1000).saturating_sub(info.seen) > 3600 {
                    continue;
                }
                let mut fresh = info.clone();
                enrich(&self.db, &mut fresh);
                fill_git(&mut fresh);
                if fresh != *info {
                    *info = fresh;
                    changed = true;
                }
            }
        }
        let first = if self.primed { now_ms } else { 0 };
        for c in self.files.values().filter_map(|c| c.info.as_ref()) {
            self.first_seen.entry(c.session_id.clone()).or_insert(first);
        }
        self.primed = true;
        changed
    }

    pub fn snapshot(&self) -> Vec<SessionInfo> {
        let mut v: Vec<SessionInfo> = self.files.values().filter_map(|c| c.info.clone()).collect();
        v.sort_by(|a, b| a.session_id.cmp(&b.session_id));
        v
    }
}

/// Hermes passes no parent link for `/background` runs (`bg_*` session ids), but the run inherits the pane's PERCH_PANE.
/// Parent = the session now linked to that pane, else the non-bg session that named the pane and was seen last.
pub fn bg_parent(bg: &SessionInfo, all: &[SessionInfo], panes: &[PaneInfo]) -> Option<String> {
    if !bg.session_id.starts_with("bg_") {
        return None;
    }
    let p = bg.pane.as_deref()?;
    if let Some(id) = panes.iter().find(|x| x.id == p).and_then(|x| x.session_id.as_deref()).filter(|id| !id.starts_with("bg_")) {
        return Some(id.to_string());
    }
    all.iter().filter(|s| !s.session_id.starts_with("bg_") && s.pane.as_deref() == Some(p))
        .max_by_key(|s| s.seen).map(|s| s.session_id.clone())
}

/// Fills `pane_id` and, where state.db gave nothing, the pane's cwd / repo / branch.
pub fn decorate(mut base: Vec<SessionInfo>, panes: &[PaneInfo]) -> Vec<SessionInfo> {
    let parents: Vec<Option<String>> = base.iter().map(|s| bg_parent(s, &base, panes)).collect();
    for (s, p) in base.iter_mut().zip(parents) {
        s.parent_id = p;
    }
    for s in &mut base {
        if let Some(p) = panes.iter().find(|p| p.session_id.as_deref() == Some(&s.session_id)) {
            s.pane_id = Some(p.id.clone());
            if s.cwd.is_empty() {
                s.cwd = p.cwd.clone();
            }
            s.repo_root = s.repo_root.take().or_else(|| p.repo_root.clone());
            // state.db holds the branch from session start; in the pane's own folder the live one is right
            s.branch = if s.cwd == p.cwd && p.branch.is_some() { p.branch.clone() } else { s.branch.take().or_else(|| p.branch.clone()) };
            // no hook reports omp state, so an open imported one would otherwise read "Closed"
            if s.agent == "omp" && s.state == "closed" {
                s.state = "plain".into();
            }
        }
    }
    // Sessions Hermes runs on its own are not the user's: cron, subagent, unparented /background, never-prompted.
    base.retain(|s| {
        let never_prompted = s.prompt.is_empty() && s.steps == 0 && s.pane.is_none() && s.pane_id.is_none() && s.message_count == Some(0);
        !(s.session_id.starts_with("cron_")
            || s.source.as_deref() == Some("cron")
            || s.source.as_deref() == Some("subagent")
            || (s.session_id.starts_with("bg_") && s.parent_id.is_none())
            || never_prompted)
    });
    base
}

/// "1" (allow once) or Esc (deny) when the session is waiting for an approval. The TUI numbers its choices
/// from what the gateway offers, so deny is not always "4"; Esc always denies.
pub fn approve_key(sessions: &[SessionInfo], id: &str, allow: bool) -> Result<&'static str, String> {
    let s = sessions.iter().find(|s| s.session_id == id).ok_or("세션을 찾을 수 없습니다")?;
    if s.state != "approval" || s.pending.is_none() {
        return Err("승인을 기다리는 상태가 아닙니다".into());
    }
    Ok(if allow { "1" } else { "" })
}

// ---- PTY output: find "Session: <id>" ----

const SCAN_MAX: usize = 64 * 1024;

#[derive(Clone, Copy)]
enum Ansi {
    Text,
    Esc,
    Csi,
    Osc,
    OscEsc,
}

/// Looks for the banner's session id in the first 64KB of a pane's output.
pub struct Scan {
    st: Ansi,
    text: Vec<u8>,
    seen: usize,
    done: bool,
}

impl Scan {
    pub fn new() -> Self {
        Scan { st: Ansi::Text, text: Vec::new(), seen: 0, done: false }
    }

    /// Feeds raw output; Some(id) once found. After a hit, or once 64KB went by, it does nothing (cheap).
    pub fn feed(&mut self, bytes: &[u8]) -> Option<String> {
        if self.done {
            return None;
        }
        self.seen += bytes.len();
        for &b in bytes {
            self.st = match (self.st, b) {
                (Ansi::Text, 0x1b) => Ansi::Esc,
                (Ansi::Text, _) => {
                    self.text.push(b);
                    Ansi::Text
                }
                (Ansi::Esc, b'[') => Ansi::Csi,
                (Ansi::Esc, b']') => Ansi::Osc,
                (Ansi::Esc, 0x20..=0x2f) => Ansi::Esc, // intermediates, e.g. ESC ( B
                (Ansi::Esc, _) => Ansi::Text,
                (Ansi::Csi, 0x40..=0x7e) => Ansi::Text,
                (Ansi::Csi, _) => Ansi::Csi,
                (Ansi::Osc, 0x07) => Ansi::Text,
                (Ansi::Osc, 0x1b) => Ansi::OscEsc,
                (Ansi::Osc, _) => Ansi::Osc,
                (Ansi::OscEsc, _) => Ansi::Text,
            };
        }
        let found = extract_session_id(&String::from_utf8_lossy(&self.text));
        if found.is_some() || self.seen > SCAN_MAX {
            self.done = true;
            self.text = Vec::new();
        }
        found
    }
}

/// `Session: local-…` in already-stripped text. The id must be followed by a non-id character,
/// otherwise it may still be cut off at the end of the buffer.
pub fn extract_session_id(text: &str) -> Option<String> {
    for (i, _) in text.match_indices("Session:") {
        let rest = text[i + 8..].trim_start_matches([' ', '\t']);
        let end = rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '_'));
        if let Some(end) = end {
            if end > 6 && rest.starts_with("local-") {
                return Some(rest[..end].to_string());
            }
        }
    }
    None
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// App start: removes state files of closed/idle sessions not seen for `max_age` seconds, then `.children`
/// entries whose parent file is gone. Files that cannot be parsed are left alone. Usage history lives in state.db.
pub fn prune_state(dir: &Path, now: u64, max_age: u64) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        if p.extension().is_none_or(|x| x != "json") || !p.is_file() {
            continue;
        }
        let Some(v) = std::fs::read_to_string(&p).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { continue };
        let seen = v["seen"].as_u64().unwrap_or(0);
        if matches!(v["state"].as_str(), Some("closed" | "idle")) && seen > 0 && now.saturating_sub(seen) > max_age {
            let _ = std::fs::remove_file(&p);
        }
    }
    let Ok(rd) = std::fs::read_dir(dir.join(".children")) else { return };
    for e in rd.flatten() {
        let Ok(parent) = std::fs::read_to_string(e.path()) else { continue };
        if !perch_hook::session_file(dir, parent.trim()).exists() {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

/// The only background thread: every 500ms it checks the status folder; it emits only on change.
/// A tick where no state file and no pane changed does nothing else. Old state files are pruned at start and hourly.
pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        let dir = perch_hook::home().join("sessions");
        let mut poller = Poller::new(dir.clone(), crate::hermes::home().join("state.db"));
        let mut last_panes: Option<Vec<PaneInfo>> = None;
        let mut next_prune = 0;
        let mut tick = 0u32;
        loop {
            let now = perch_hook::now();
            if now >= next_prune {
                prune_state(&dir, now, 30 * 86400);
                next_prune = now + 3600;
            }
            let changed = poller.scan(now_ms());
            let desk = app.state::<Desk>();
            // about every 2s; a change shows up in the pane comparison below
            if tick % 4 == 0 && desk.refresh_git() {
                desk::emit_snapshot(&app);
            }
            tick = tick.wrapping_add(1);
            if changed || last_panes.as_ref() != Some(&desk.snapshot()) {
                let base = poller.snapshot();
                if desk.relink(&base, &poller.first_seen) {
                    desk::emit_snapshot(&app);
                }
                let panes = desk.snapshot();
                let out = decorate(base, &panes);
                if app.state::<Sessions>().set_if_changed(&out) {
                    let _ = app.emit("desk://sessions", out);
                }
                last_panes = Some(panes);
            }
            std::thread::sleep(Duration::from_millis(500));
        }
    });
}

/// Every row of Hermes' state.db with tokens, as closed sessions (read-only; empty if the db is unusable).
pub fn usage_history_from(db: &Path) -> Vec<SessionInfo> {
    let Ok(c) = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX) else { return vec![] };
    let _ = c.busy_timeout(Duration::from_millis(200));
    let Ok(mut q) = c.prepare(
        "SELECT id, title, cwd, git_repo_root, git_branch, model, started_at, input_tokens, output_tokens, \
         cache_read_tokens, cache_write_tokens, reasoning_tokens, api_call_count, \
         COALESCE(actual_cost_usd, estimated_cost_usd) FROM sessions",
    ) else { return vec![] };
    let Ok(rows) = q.query_map([], |r| {
        let st = |i: usize| r.get::<_, Option<String>>(i).ok().flatten().filter(|s| !s.is_empty());
        let num = |i: usize| r.get::<_, Option<f64>>(i).ok().flatten().unwrap_or(0.0).max(0.0) as u64;
        Ok((r.get::<_, String>(0)?, st(1), st(2), st(3), st(4), Usage {
            model: st(5).unwrap_or_default(), started_at: num(6), input: num(7), output: num(8), cache_read: num(9),
            cache_write: num(10), reasoning: num(11), api_calls: num(12), cost_usd: r.get::<_, Option<f64>>(13).ok().flatten(),
        }))
    }) else { return vec![] };
    let mut git: HashMap<String, (Option<String>, Option<String>)> = HashMap::new();
    let mut out = vec![];
    for (id, title, cwd, root, branch, usage) in rows.flatten() {
        if usage.input + usage.output + usage.cache_read + usage.cache_write + usage.reasoning == 0 {
            continue;
        }
        let cwd = cwd.unwrap_or_default();
        let (repo_root, branch) = if root.is_some() || cwd.is_empty() {
            (root, branch)
        } else {
            let g = git.entry(cwd.clone()).or_insert_with(|| desk::git_info(Path::new(&cwd))).clone();
            (g.0, branch.or(g.1))
        };
        out.push(SessionInfo {
            agent: "hermes".into(), session_id: id, state: "closed".into(), since: usage.started_at, turn_start: None, last_turn: None, busy_total: 0, steps: 0,
            tool: String::new(), tool_detail: String::new(), prompt: String::new(), pending: None, asks: false, ask: String::new(), reply: String::new(), subagents: vec![], todos: vec![],
            seen: usage.started_at, pane_id: None, parent_id: None, pane: None, source: None, message_count: None, title, cwd, repo_root, branch, usage: Some(usage),
        });
    }
    out
}

#[tauri::command]
pub async fn usage_history() -> Result<Vec<SessionInfo>, String> {
    let db = crate::hermes::home().join("state.db");
    tauri::async_runtime::spawn_blocking(move || {
        let mut v = usage_history_from(&db);
        v.extend(crate::omp::usage_history_from(&crate::omp::sessions_root()));
        v
    }).await.map_err(|e| e.to_string())
}

/// Stop / resync follow-up (`delay_ms` 0 = now): after the interrupt had a moment to produce its own `on_session_end`, a file that still shows
/// work is marked idle (see `perch_hook::force_idle`).
#[tauri::command]
pub async fn session_force_idle(session_id: String, delay_ms: Option<u64>) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(Duration::from_millis(delay_ms.unwrap_or(1500)));
        perch_hook::force_idle(&perch_hook::home().join("sessions"), &session_id, perch_hook::now())
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn sessions_snapshot(sessions: State<'_, Sessions>) -> Result<Vec<SessionInfo>, String> {
    Ok(sessions.get())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn state(id: &str, st: &str) -> String {
        format!(r#"{{"agent":"hermes","sessionId":"{id}","state":"{st}","since":5,"turnStart":null,"lastTurn":42,"busyTotal":100,"steps":2,"tool":"","toolDetail":"",
            "prompt":"p","pending":null,"subagents":{{"c1":{{"role":"leaf","goal":"g","start":3,"tool":"terminal"}}}},
            "todos":[{{"text":"t","status":"done"}}],"seen":9}}"#)
    }

    fn make_db(path: &Path, id: &str) {
        let c = Connection::open(path).unwrap();
        c.execute_batch(
            "CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, title_source TEXT, cwd TEXT, git_repo_root TEXT, git_branch TEXT, \
             model TEXT, started_at REAL, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, \
             reasoning_tokens INTEGER, api_call_count INTEGER, estimated_cost_usd REAL, actual_cost_usd REAL, parent_session_id TEXT, source TEXT, message_count INTEGER);",
        ).unwrap();
        c.execute(
            "INSERT INTO sessions (id, title, cwd, git_repo_root, git_branch, model, started_at, input_tokens, output_tokens, \
             cache_read_tokens, cache_write_tokens, reasoning_tokens, api_call_count, estimated_cost_usd) \
             VALUES (?1, 'T', '/w', '/r', 'main', 'm', 1700000000.5, 10, 20, 30, 40, 50, 6, 0.25)",
            [id],
        ).unwrap();
    }

    #[test]
    fn prune_removes_only_old_finished() {
        let t = tempfile::tempdir().unwrap();
        let d = t.path();
        let w = |n: &str, st: &str, seen: u64| std::fs::write(d.join(format!("hermes-{n}.json")), format!(r#"{{"sessionId":"{n}","state":"{st}","seen":{seen}}}"#)).unwrap();
        let now = 100 * 86400;
        w("old", "closed", 1000);
        w("busy", "tool", 1000);
        w("new", "closed", now - 86400);
        std::fs::create_dir(d.join(".children")).unwrap();
        std::fs::write(d.join(".children/orphan"), "old").unwrap();
        std::fs::write(d.join(".children/kept"), "busy").unwrap();
        prune_state(d, now, 30 * 86400);
        assert!(!d.join("hermes-old.json").exists() && d.join("hermes-busy.json").exists() && d.join("hermes-new.json").exists());
        assert!(!d.join(".children/orphan").exists() && d.join(".children/kept").exists());
    }

    #[test]
    fn scan_three_files_broken_and_unchanged() {
        let t = tempfile::tempdir().unwrap();
        let dir = t.path().join("sessions");
        fs::create_dir_all(dir.join(".children")).unwrap();
        for (i, st) in ["thinking", "idle", "tool"].iter().enumerate() {
            fs::write(dir.join(format!("hermes-local-{i}.json")), state(&format!("local-{i}"), st)).unwrap();
        }
        fs::write(dir.join("hermes-bad.json"), "{not json").unwrap();
        fs::write(dir.join("hermes-x.json.lock"), "").unwrap();
        let mut p = Poller::new(dir.clone(), t.path().join("none.db"));
        assert!(p.scan(1000));
        let s = p.snapshot();
        assert_eq!(s.len(), 3);
        assert_eq!(s[0].session_id, "local-0");
        assert_eq!((s[0].state.as_str(), s[0].steps, s[0].subagents[0].tool.as_deref()), ("thinking", 2, Some("terminal")));
        assert_eq!(s[0].todos[0].status, "done");
        assert_eq!(s[0].last_turn, Some(42));
        assert_eq!(s[0].busy_total, 100);
        assert_eq!((s[0].asks, s[0].ask.as_str()), (false, ""));
        assert!(p.first_seen.values().all(|&v| v == 0));
        assert!(!p.scan(2000), "unchanged -> no change");
        // a new file after the first pass gets a real first-seen time; removal is a change
        fs::write(dir.join("hermes-local-9.json"), state("local-9", "idle")).unwrap();
        assert!(p.scan(3000));
        assert_eq!(p.first_seen["local-9"], 3000);
        fs::remove_file(dir.join("hermes-local-1.json")).unwrap();
        assert!(p.scan(4000));
        assert_eq!(p.snapshot().len(), 3);
    }

    #[test]
    fn missing_dir_is_empty() {
        let mut p = Poller::new(PathBuf::from("Z:/no/such"), PathBuf::from("Z:/no/db"));
        assert!(!p.scan(1));
        assert!(p.snapshot().is_empty());
    }

    #[test]
    fn db_enrichment() {
        let t = tempfile::tempdir().unwrap();
        let db = t.path().join("state.db");
        make_db(&db, "local-abc");
        let dir = t.path().join("s");
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("hermes-local-abc.json"), state("local-abc", "idle")).unwrap();
        fs::write(dir.join("hermes-local-zzz.json"), state("local-zzz", "idle")).unwrap();
        let mut p = Poller::new(dir, db);
        p.scan(0);
        let s = p.snapshot();
        let u = s[0].usage.clone().unwrap();
        assert_eq!((s[0].title.as_deref(), s[0].cwd.as_str(), s[0].repo_root.as_deref(), s[0].branch.as_deref()), (Some("T"), "/w", Some("/r"), Some("main")));
        assert_eq!((u.model.as_str(), u.started_at, u.input, u.output, u.cache_read, u.cache_write, u.reasoning, u.api_calls, u.cost_usd),
                   ("m", 1700000000, 10, 20, 30, 40, 50, 6, Some(0.25)));
        assert!(s[1].usage.is_none() && s[1].title.is_none(), "no row -> no enrichment");
    }

    #[test]
    fn late_title_is_picked_up_throttled() {
        let t = tempfile::tempdir().unwrap();
        let db = t.path().join("state.db");
        make_db(&db, "a");
        let dir = t.path().join("s");
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("hermes-a.json"), state("a", "idle")).unwrap();
        let mut p = Poller::new(dir, db.clone());
        p.scan(10_000);
        Connection::open(&db).unwrap().execute_batch("UPDATE sessions SET title = 'A much longer final title'").unwrap();
        // the mtime alone may be too coarse to differ on some file systems
        fs::File::options().write(true).open(&db).unwrap().set_modified(SystemTime::now() + Duration::from_secs(5)).unwrap();
        assert!(!p.scan(11_000), "throttled");
        assert_eq!(p.snapshot()[0].title.as_deref(), Some("T"));
        assert!(p.scan(13_000));
        assert_eq!(p.snapshot()[0].title.as_deref(), Some("A much longer final title"));
        assert!(!p.scan(17_000));
    }

    #[test]
    fn imported_files_and_open_omp() {
        let t = tempfile::tempdir().unwrap();
        let db = t.path().join("state.db");
        make_db(&db, "h");
        Connection::open(&db).unwrap().execute_batch("INSERT INTO sessions (id) VALUES ('bare');").unwrap();
        let dir = t.path().join("s");
        for (agent, id) in [("hermes", "h"), ("hermes", "bare"), ("omp", "h2")] {
            assert!(perch_hook::import_closed(&dir, agent, id, "p", "File title", "/file", 1));
        }
        let mut p = Poller::new(dir, db);
        p.scan(0);
        let s = p.snapshot();
        let got: Vec<_> = s.iter().map(|x| (x.session_id.as_str(), x.title.as_deref().unwrap(), x.cwd.as_str())).collect();
        assert_eq!(got, [("bare", "File title", "/file"), ("h", "T", "/w"), ("h2", "File title", "/file")]);
        let pane = PaneInfo {
            id: "p1".into(), agent: "omp".into(), cwd: "/file".into(), repo_root: None, branch: None, window: "main".into(),
            created_at: 0, session_id: Some("h2".into()), view: "tui".into(),
        };
        let states: Vec<String> = decorate(s, &[pane]).into_iter().map(|x| x.state).collect();
        assert_eq!(states, ["closed", "closed", "plain"]);
    }

    #[test]
    fn history_rows() {
        let t = tempfile::tempdir().unwrap();
        let db = t.path().join("state.db");
        make_db(&db, "a");
        let c = Connection::open(&db).unwrap();
        c.execute("INSERT INTO sessions (id, cwd, model, started_at, input_tokens, output_tokens) VALUES ('b', ?1, 'm2', 1700000100, 5, 0)",
            [t.path().to_string_lossy().as_ref()]).unwrap();
        c.execute("INSERT INTO sessions (id, started_at, input_tokens, output_tokens) VALUES ('z', 1, 0, 0)", []).unwrap();
        drop(c);
        let mut h = usage_history_from(&db);
        h.sort_by(|x, y| x.session_id.cmp(&y.session_id));
        assert_eq!(h.len(), 2);
        let (a, b) = (&h[0], &h[1]);
        assert_eq!((a.session_id.as_str(), a.state.as_str(), a.since, a.seen, a.title.as_deref(), a.cwd.as_str()), ("a", "closed", 1700000000, 1700000000, Some("T"), "/w"));
        assert_eq!((a.repo_root.as_deref(), a.branch.as_deref(), a.pane_id.clone()), (Some("/r"), Some("main"), None));
        let u = a.usage.clone().unwrap();
        assert_eq!((u.input, u.output, u.api_calls, u.cost_usd), (10, 20, 6, Some(0.25)));
        assert_eq!((b.session_id.as_str(), b.usage.clone().unwrap().input, b.repo_root.clone()), ("b", 5, None));
        assert!(usage_history_from(&t.path().join("none.db")).is_empty());
    }

    #[test]
    fn db_missing_or_old_schema() {
        let t = tempfile::tempdir().unwrap();
        assert!(query_db(&t.path().join("nope.db"), "x").is_none());
        assert!(!t.path().join("nope.db").exists(), "read-only open must not create the file");
        let db = t.path().join("old.db");
        Connection::open(&db).unwrap().execute_batch("CREATE TABLE sessions (id TEXT, title TEXT); INSERT INTO sessions VALUES ('x','t');").unwrap();
        assert!(query_db(&db, "x").is_none());
        fs::write(t.path().join("junk.db"), "not a database at all").unwrap();
        assert!(query_db(&t.path().join("junk.db"), "x").is_none());
    }

    #[test]
    fn bg_parent_rules() {
        let mk = |id: &str, pane: Option<&str>, seen: u64, since: u64| {
            let mut s = sess_for_test(id);
            s.pane = pane.map(String::from);
            s.seen = seen;
            s.since = since;
            s
        };
        let pane = |id: &str, sid: Option<&str>| PaneInfo {
            id: id.into(), agent: "hermes".into(), cwd: String::new(), repo_root: None, branch: None, window: "main".into(),
            created_at: 0, session_id: sid.map(String::from), view: "tui".into(),
        };
        let bg = mk("bg_a1b2c3", Some("p1"), 100, 100);
        let all = vec![mk("old", Some("p1"), 50, 1), mk("new", Some("p1"), 90, 1), mk("late", Some("p1"), 200, 1),
            mk("other", Some("p2"), 99, 1), bg.clone()];
        // pane link wins
        assert_eq!(bg_parent(&bg, &all, &[pane("p1", Some("linked"))]).as_deref(), Some("linked"));
        // else the latest-seen session of that pane
        assert_eq!(bg_parent(&bg, &all, &[pane("p1", None)]).as_deref(), Some("late"));
        // a bg id linked to the pane is not a parent
        assert_eq!(bg_parent(&bg, &all, &[pane("p1", Some("bg_zz"))]).as_deref(), Some("late"));
        // no pane field / non-bg / nothing matches
        assert_eq!(bg_parent(&mk("bg_x", None, 1, 1), &all, &[]), None);
        assert_eq!(bg_parent(&all[1], &all, &[]), None);
        assert_eq!(bg_parent(&mk("bg_y", Some("p9"), 1, 1), &all, &[]), None);
        let d = decorate(all, &[pane("p1", None)]);
        assert_eq!(d.iter().find(|s| s.session_id == "bg_a1b2c3").unwrap().parent_id.as_deref(), Some("late"));
    }

    fn sess_for_test(id: &str) -> SessionInfo {
        parse_state(&serde_json::json!({ "sessionId": id })).unwrap()
    }

    #[test]
    fn decorate_and_approve() {
        let mut s = parse_state(&serde_json::from_str(&state("local-1", "approval")).unwrap()).unwrap();
        assert!(approve_key(&[s.clone()], "local-1", true).is_err(), "no pending");
        s.pending = Some(Pending { kind: "approval".into(), id: "r".into(), text: "t".into() });
        assert_eq!(approve_key(&[s.clone()], "local-1", true), Ok("1"));
        assert_eq!(approve_key(&[s.clone()], "local-1", false), Ok(""));
        assert!(approve_key(&[s.clone()], "nope", true).is_err());
        s.state = "thinking".into();
        assert!(approve_key(&[s.clone()], "local-1", true).is_err());
        let pane = PaneInfo {
            id: "p1".into(), agent: "hermes".into(), cwd: "/c".into(), repo_root: Some("/rr".into()), branch: Some("b".into()),
            window: "main".into(), created_at: 0, session_id: Some("local-1".into()), view: "tui".into(),
        };
        let d = decorate(vec![s], &[pane]);
        assert_eq!((d[0].pane_id.as_deref(), d[0].cwd.as_str(), d[0].branch.as_deref()), (Some("p1"), "/c", Some("b")));
    }

    #[test]
    fn decorate_prefers_the_live_branch_in_the_panes_folder() {
        let mk = |id: &str, cwd: &str| {
            let mut s = sess_for_test(id);
            (s.cwd, s.branch) = (cwd.into(), Some("old".into()));
            s
        };
        let pane = |id: &str, sid: &str| PaneInfo {
            id: id.into(), agent: "hermes".into(), cwd: "/c".into(), repo_root: None, branch: Some("live".into()),
            window: "main".into(), created_at: 0, session_id: Some(sid.into()), view: "tui".into(),
        };
        let d = decorate(vec![mk("same", "/c"), mk("moved", "/other")], &[pane("p1", "same"), pane("p2", "moved")]);
        assert_eq!((d[0].branch.as_deref(), d[1].branch.as_deref()), (Some("live"), Some("old")));
    }

    #[test]
    fn decorate_hides_non_user_sessions() {
        let t = tempfile::tempdir().unwrap();
        let db = t.path().join("state.db");
        make_db(&db, "keep");
        let c = Connection::open(&db).unwrap();
        for (id, src, n) in [("sub1", "subagent", 5), ("cronsrc", "cron", 5), ("empty", "cli", 0), ("used", "cli", 3)] {
            c.execute("INSERT INTO sessions (id, source, message_count) VALUES (?1, ?2, ?3)", rusqlite::params![id, src, n]).unwrap();
        }
        drop(c);
        let dir = t.path().join("s");
        fs::create_dir(&dir).unwrap();
        let mut ids = vec!["keep", "sub1", "cronsrc", "empty", "used", "cron_job_20261118_010101", "bg_orphan", "bg_child", "nodb"];
        ids.sort();
        for id in &ids {
            let mut v: Value = serde_json::from_str(&state(id, "idle")).unwrap();
            if matches!(*id, "empty" | "nodb") {
                v["prompt"] = "".into();
                v["steps"] = 0.into();
            }
            if *id == "bg_child" {
                v["pane"] = "p1".into();
            }
            fs::write(dir.join(format!("hermes-{id}.json")), v.to_string()).unwrap();
        }
        fs::write(dir.join("hermes-parent.json"), {
            let mut v: Value = serde_json::from_str(&state("parent", "idle")).unwrap();
            v["pane"] = "p1".into();
            v.to_string()
        }).unwrap();
        let mut p = Poller::new(dir, db);
        p.scan(0);
        let out: Vec<String> = decorate(p.snapshot(), &[]).into_iter().map(|s| s.session_id).collect();
        let mut want = vec!["keep", "used", "nodb", "bg_child", "parent"];
        want.sort();
        assert_eq!(out, want);
    }

    #[test]
    fn old_schema_keeps_enrichment_without_source() {
        let t = tempfile::tempdir().unwrap();
        let db = t.path().join("state.db");
        make_db(&db, "a");
        Connection::open(&db).unwrap().execute_batch("ALTER TABLE sessions DROP COLUMN source; ALTER TABLE sessions DROP COLUMN message_count;").unwrap();
        let d = query_db(&db, "a").unwrap();
        assert_eq!((d.title.as_deref(), d.source, d.message_count), (Some("T"), None, None));
    }

    #[test]
    fn extract_ids() {
        let id = format!("local-{}", "a1b2c3d4e5f60718");
        assert_eq!(extract_session_id(&format!("x\nSession: {id}\n")), Some(id.clone()));
        assert_eq!(extract_session_id(&format!("Session:{id} ")), Some(id.clone()));
        assert_eq!(extract_session_id(&format!("Session: {id}")), None, "may be cut off");
        assert_eq!(extract_session_id("Session: saved\n"), None);
        assert_eq!(extract_session_id("nothing here\n"), None);
    }

    #[test]
    fn scan_with_ansi_across_chunks() {
        let id = "local-0123456789abcdef";
        let out = format!("\x1b[?25l\x1b]0;title\x07\x1b[2mSes\x1b[0msion:\x1b[0m \x1b[38;5;5m{id}\x1b[0m\r\n");
        let mut sc = Scan::new();
        let (a, b) = out.as_bytes().split_at(20);
        assert_eq!(sc.feed(a), None);
        assert_eq!(sc.feed(b), Some(id.to_string()));
        assert_eq!(sc.feed(b"Session: local-ffffffffffffffff\n"), None, "stops after a hit");
    }

    #[test]
    fn scan_gives_up_after_64kb() {
        let mut sc = Scan::new();
        assert_eq!(sc.feed(&vec![b'x'; SCAN_MAX + 1]), None);
        assert_eq!(sc.feed(b"Session: local-0123456789abcdef\n"), None);
        assert!(sc.text.is_empty());
        let mut sc = Scan::new();
        assert_eq!(sc.feed(b"hello\r\n"), None);
    }
}
