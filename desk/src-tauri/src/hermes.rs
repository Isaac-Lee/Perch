use serde::Serialize;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

const EVENTS: [&str; 13] = [
    "on_session_open", "on_session_start", "pre_llm_call", "pre_tool_call", "post_tool_call",
    "on_human_input_request", "on_human_input_resolved", "on_session_end", "on_session_finalize",
    "on_session_delete", "subagent_start", "subagent_stop", "post_llm_call",
];
const BEGIN: &str = "# >>> perch";
const END: &str = "# <<< perch";

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub home: String,
    pub exe: Option<String>,
    pub connected: bool,
    pub hook_path: String,
    /// a Perch block is there but not current: events missing/extra, or a command that is not this app's hook
    pub outdated: bool,
    /// this app run rewrote the block on its own (Hermes reads hooks at start, so it needs a restart); reported once
    pub auto_updated: bool,
}

static AUTO_UPDATED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn home_from(env_home: Option<String>, windows: bool, local_app: Option<String>, user_home: Option<String>) -> PathBuf {
    if let Some(h) = env_home.filter(|h| !h.is_empty()) {
        return h.into();
    }
    match (windows, local_app, user_home) {
        (true, Some(l), _) => PathBuf::from(l).join("hermes"),
        (_, _, Some(u)) => PathBuf::from(u).join(if windows { "AppData/Local/hermes" } else { ".hermes" }),
        _ => PathBuf::from(".hermes"),
    }
}

pub fn home() -> PathBuf {
    let e = |k: &str| std::env::var(k).ok();
    home_from(e("HERMES_HOME"), cfg!(windows), e("LOCALAPPDATA"), e("USERPROFILE").or_else(|| e("HOME")))
}

#[cfg(any(target_os = "macos", test))]
const PATH_START: &str = "__PERCH_PATH_START__";
#[cfg(any(target_os = "macos", test))]
const PATH_END: &str = "__PERCH_PATH_END__";

/// The PATH printed between the markers (rc files may print around them), followed by the old entries it lacks.
#[cfg(any(target_os = "macos", test))]
fn merged_path(output: &str, old: &str) -> Option<String> {
    let (found, _) = output.split_once(PATH_START)?.1.split_once(PATH_END)?;
    if found.is_empty() {
        return None;
    }
    let mut all: Vec<&str> = Vec::new();
    for d in found.split(':').chain(old.split(':')) {
        if !d.is_empty() && !all.contains(&d) {
            all.push(d);
        }
    }
    Some(all.join(":"))
}

/// An app opened from Finder only has the system PATH, so hermes, omp and opencode are not found: take the login
/// shell's. Must run before any other thread exists. A slow or hanging rc file costs at most 3s.
#[cfg(target_os = "macos")]
pub fn fix_path() {
    use std::io::Read;
    use std::process::{Command, Stdio};
    if std::env::var_os("TERM").is_some_and(|t| !t.is_empty()) {
        return; // started from a terminal: PATH is already right
    }
    let shell = std::env::var_os("SHELL").filter(|s| !s.is_empty()).unwrap_or_else(|| "/bin/zsh".into());
    let print = format!("printf '%s%s%s' {PATH_START} \"$PATH\" {PATH_END}");
    let Ok(mut child) = Command::new(shell).args(["-ilc", &print])
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn() else { return };
    let Some(mut out) = child.stdout.take() else { return };
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        // stop at the end marker, not at EOF: something the rc file left running may keep the pipe open
        let (mut all, mut buf) = (Vec::new(), [0u8; 4096]);
        while let Ok(n @ 1..) = out.read(&mut buf) {
            all.extend_from_slice(&buf[..n]);
            if String::from_utf8_lossy(&all).contains(PATH_END) {
                break;
            }
        }
        let _ = tx.send(String::from_utf8_lossy(&all).into_owned());
    });
    let printed = rx.recv_timeout(std::time::Duration::from_secs(3));
    let _ = child.kill();
    let _ = child.wait();
    let old = std::env::var("PATH").unwrap_or_default();
    if let Some(path) = printed.ok().and_then(|p| merged_path(&p, &old)) {
        // SAFETY: called first thing in run(); the only other thread reads a pipe and never touches the environment.
        unsafe { std::env::set_var("PATH", path) };
    }
}

/// PATH's `hermes` first, then `<home>/bin/hermes`, then `<user home>/.local/bin/hermes`.
// ponytail: only the real executable is looked up (no .cmd/.bat shims, they cannot be spawned directly).
pub fn find_exe(home: &Path, user_home: Option<&Path>, path_var: Option<&OsStr>, windows: bool) -> Option<PathBuf> {
    let name = if windows { "hermes.exe" } else { "hermes" };
    let from_path = path_var.into_iter().flat_map(std::env::split_paths).map(|d| d.join(name));
    let local = user_home.map(|u| u.join(".local").join("bin").join(name));
    from_path.chain([home.join("bin").join(name)]).chain(local).find(|p| p.is_file())
}

pub fn exe() -> Option<PathBuf> {
    let user = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
    find_exe(&home(), user.as_deref(), std::env::var_os("PATH").as_deref(), cfg!(windows))
}

pub fn hook_path() -> PathBuf {
    let dir = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)).unwrap_or_default();
    dir.join(if cfg!(windows) { "perch-hook.exe" } else { "perch-hook" })
}

pub fn status() -> Status {
    status_of(&home(), &hook_path(), exe().as_deref())
}

pub fn status_of(home: &Path, hook: &Path, exe: Option<&Path>) -> Status {
    let text = std::fs::read_to_string(home.join("config.yaml")).unwrap_or_default();
    let blk = block_text(&text);
    let connected = hook.is_file() && blk.is_some_and(|b| b.contains(&quoted(hook)));
    // a block exists (the user pressed Connect once) but registers other events or another executable
    let outdated = hook.is_file() && blk.is_some_and(|b| {
        let mut ev = block_events(b);
        ev.sort();
        let mut want = EVENTS.to_vec();
        want.sort();
        !connected || ev != want || block_commands(b).iter().any(|c| *c != command(hook))
    });
    Status {
        home: home.to_string_lossy().into_owned(),
        exe: exe.map(|e| e.to_string_lossy().into_owned()),
        connected,
        hook_path: hook.to_string_lossy().into_owned(),
        outdated,
        auto_updated: false,
    }
}

/// The command string Hermes sees after YAML decoding: `"<hook>" hermes`.
fn command(hook: &Path) -> String {
    format!("\"{}\" hermes", hook.display())
}

/// The command as written inside the YAML single-quoted scalar.
fn quoted(hook: &Path) -> String {
    command(hook).replace('\'', "''")
}

/// The marked block (markers included), if present.
fn block_text(text: &str) -> Option<&str> {
    let a = text.find(BEGIN)?;
    let b = a + text[a..].find(END)? + END.len(); // no end marker: not a block (never treat the rest of the file as one)
    Some(&text[a..b])
}

/// Commands listed in a marked block, YAML-unquoted.
fn block_commands(blk: &str) -> Vec<String> {
    blk.lines().filter_map(|l| l.trim().strip_prefix("- command: '")).filter_map(|r| r.trim_end().strip_suffix('\''))
        .map(|c| c.replace("''", "'")).collect()
}

/// Event names registered in a marked block (`  <event>:` lines under `hooks:`).
fn block_events(blk: &str) -> Vec<&str> {
    blk.lines().filter(|l| l.starts_with("  ") && !l.starts_with("   "))
        .filter_map(|l| l.trim().strip_suffix(':')).filter(|e| !e.is_empty() && !e.contains(' ')).collect()
}

/// App start: a block left by an older Perch is brought up to date on its own. Fails quietly (e.g. the user has
/// other hooks outside the block); the settings panel then offers the Update button.
pub fn auto_update() {
    if status().outdated && connect(&home(), &hook_path()).is_ok() {
        AUTO_UPDATED.store(true, std::sync::atomic::Ordering::Relaxed);
    }
}

fn block(hook: &Path, nl: &str) -> String {
    // The command goes into a YAML single-quoted scalar: there a backslash is a plain character (no escapes),
    // so Windows paths survive unchanged; only `'` must be doubled. Hermes splits the decoded string with its
    // own split_command_line (not shlex), which keeps backslashes; the inner double quotes protect spaces.
    let cmd = quoted(hook);
    let mut s = format!("{BEGIN}{nl}hooks:{nl}");
    for ev in EVENTS {
        s += &format!("  {ev}:{nl}    - command: '{cmd}'{nl}      timeout: 5{nl}");
    }
    s + END + nl
}

/// (text without the marked block, whether a block was present). A start marker without an end marker is an error:
/// the rest of the file is the user's, so nothing is removed.
fn split_block(text: &str) -> Result<(String, bool), String> {
    let (mut out, mut inside, mut found) = (String::new(), false, false);
    for line in text.split_inclusive('\n') {
        let t = line.trim_end();
        if !inside && t == BEGIN {
            inside = true;
            found = true;
        } else if inside {
            inside = t != END;
        } else {
            out += line;
        }
    }
    if inside {
        return Err(format!("perch 블록의 끝 표시({END})가 없습니다. config.yaml을 직접 확인하세요"));
    }
    Ok((out, found))
}

fn write_atomic(path: &Path, data: &str) -> Result<(), String> {
    // a symlinked config (dotfiles) stays a link: what it points at is replaced
    let target = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let tmp = target.with_extension("perch-tmp");
    let write = || -> std::io::Result<()> {
        let mut f = std::fs::File::create(&tmp)?;
        // permissions first: a private file's content is never readable by others, not even in the temp file
        if let Ok(m) = std::fs::metadata(&target) {
            f.set_permissions(m.permissions())?;
        }
        std::io::Write::write_all(&mut f, data.as_bytes())?;
        drop(f);
        std::fs::rename(&tmp, &target)
    };
    write().map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("{}: {e}", path.display())
    })
}

/// Seconds since epoch -> `YYYY-MM-DDTHH:MM:SSZ` (days-to-civil algorithm).
fn iso_utc(secs: u64) -> String {
    let (days, rem) = ((secs / 86400) as i64, secs % 86400);
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + (m <= 2) as i64;
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn read_allowlist(path: &Path) -> Result<serde_json::Value, String> {
    match std::fs::read_to_string(path) {
        Ok(t) => serde_json::from_str(&t).map_err(|e| format!("승인 목록을 읽을 수 없습니다: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(serde_json::json!({})),
        Err(e) => Err(format!("승인 목록을 읽을 수 없습니다: {e}")),
    }
}

pub fn connect(home: &Path, hook: &Path) -> Result<(), String> {
    let cfg = home.join("config.yaml");
    let old = match std::fs::read_to_string(&cfg) {
        Ok(t) => Some(t),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(format!("config.yaml을 읽을 수 없습니다: {e}")),
    };
    let nl = if old.as_deref().is_some_and(|t| t.contains("\r\n")) { "\r\n" } else { "\n" };
    let (base, had_block) = split_block(old.as_deref().unwrap_or(""))?;
    let blk = block(hook, nl);
    if base.lines().any(|l| l.starts_with("hooks:")) {
        return Err(format!("기존 hooks가 있어 자동으로 합치지 않습니다. config.yaml의 hooks에 직접 넣을 내용:\n{blk}"));
    }
    let list_path = home.join("shell-hooks-allowlist.json");
    let mut list = read_allowlist(&list_path)?;

    let mut text = base.clone();
    if !text.is_empty() && !text.ends_with('\n') {
        text += nl;
    }
    text += &blk;

    let cmd = command(hook);
    let mtime = std::fs::metadata(hook).and_then(|m| m.modified()).ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| iso_utc(d.as_secs()));
    let approvals = list.as_object_mut().ok_or("승인 목록 형식이 올바르지 않습니다")?
        .entry("approvals").or_insert_with(|| serde_json::json!([]))
        .as_array_mut().ok_or("승인 목록 형식이 올바르지 않습니다")?;
    // an earlier perch block (maybe another hook path) is being replaced: drop its approvals
    let stale = block_text(old.as_deref().unwrap_or("")).map(block_commands).unwrap_or_default();
    approvals.retain(|e| !e["command"].as_str().is_some_and(|c| c != cmd && stale.iter().any(|s| s == c)));
    for ev in EVENTS {
        let same = |e: &serde_json::Value| e["event"] == ev && e["command"] == cmd.as_str();
        if !approvals.iter().any(same) {
            approvals.push(serde_json::json!({
                "event": ev, "command": cmd, "approved_at": iso_utc(now()), "script_mtime_at_approval": mtime,
            }));
        }
    }

    std::fs::create_dir_all(home).map_err(|e| e.to_string())?;
    if old.is_some() && !had_block {
        // only an original (block-free) config becomes the backup
        std::fs::copy(&cfg, home.join("config.yaml.perch-backup")).map_err(|e| format!("백업 실패: {e}"))?;
    }
    write_atomic(&cfg, &text)?;
    write_atomic(&list_path, &serde_json::to_string_pretty(&list).map_err(|e| e.to_string())?)
}

pub fn disconnect(home: &Path, hook: &Path) -> Result<(), String> {
    let cfg = home.join("config.yaml");
    if let Ok(t) = std::fs::read_to_string(&cfg) {
        let (rest, found) = split_block(&t)?;
        if found {
            write_atomic(&cfg, &rest)?;
        }
    }
    let list_path = home.join("shell-hooks-allowlist.json");
    let mut list = read_allowlist(&list_path)?;
    let cmd = command(hook);
    if let Some(a) = list.get_mut("approvals").and_then(|a| a.as_array_mut()) {
        let before = a.len();
        a.retain(|e| e["command"] != cmd.as_str());
        if a.len() != before {
            write_atomic(&list_path, &serde_json::to_string_pretty(&list).map_err(|e| e.to_string())?)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn hermes_gateway_stop() -> Result<(), String> {
    let exe = exe().ok_or("hermes 실행 파일을 찾지 못했습니다.")?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut c = std::process::Command::new(exe);
        c.args(["gateway", "stop"]).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut c, 0x0800_0000); // CREATE_NO_WINDOW
        let mut child = c.spawn().map_err(|e| format!("gateway를 멈추지 못했습니다: {e}"))?;
        let end = std::time::Instant::now() + std::time::Duration::from_secs(30);
        loop {
            match child.try_wait() {
                Ok(Some(st)) if st.success() => return Ok(()),
                Ok(Some(st)) => return Err(format!("gateway를 멈추지 못했습니다 (종료 코드 {}).", st.code().map_or("?".into(), |c| c.to_string()))),
                Ok(None) if std::time::Instant::now() < end => std::thread::sleep(std::time::Duration::from_millis(100)),
                Ok(None) => {
                    let _ = child.kill();
                    return Err("gateway를 멈추지 못했습니다: 30초 안에 끝나지 않았습니다.".into());
                }
                Err(e) => return Err(format!("gateway를 멈추지 못했습니다: {e}")),
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn hermes_status() -> Result<Status, String> {
    let mut s = status();
    s.auto_updated = AUTO_UPDATED.swap(false, std::sync::atomic::Ordering::Relaxed);
    Ok(s)
}

#[tauri::command]
pub async fn hermes_connect() -> Result<Status, String> {
    connect(&home(), &hook_path())?;
    Ok(status())
}

#[tauri::command]
pub async fn hermes_disconnect() -> Result<Status, String> {
    disconnect(&home(), &hook_path())?;
    Ok(status())
}

fn has_image_ext(path: &Path) -> bool {
    let ext = path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).unwrap_or_default();
    ["png", "jpg", "jpeg", "gif", "webp"].contains(&ext.as_str())
}

/// Canonical path of an image file under `home`, or an error: only image extensions, only inside the Hermes home.
pub fn image_under(path: &Path, home: &Path) -> Result<PathBuf, String> {
    if !has_image_ext(path) {
        return Err("이미지 파일이 아닙니다".into());
    }
    let p = path.canonicalize().map_err(|e| e.to_string())?;
    let h = home.canonicalize().map_err(|e| e.to_string())?;
    if !p.starts_with(&h) || !p.is_file() {
        return Err("허용되지 않는 경로입니다".into());
    }
    Ok(p)
}

const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;

/// Bytes of an image under `home`, at most 20 MB (checked before reading).
pub fn read_image_in(path: &Path, home: &Path) -> Result<Vec<u8>, String> {
    let p = image_under(path, home)?;
    if std::fs::metadata(&p).map_err(|e| e.to_string())?.len() > MAX_IMAGE_BYTES {
        return Err("이미지가 너무 큽니다 (20MB 제한)".into());
    }
    std::fs::read(p).map_err(|e| e.to_string())
}

/// Raw bytes of an earlier attached image (kept when a message is edited, then re-uploaded to the gateway).
#[tauri::command]
pub async fn read_image(path: String) -> Result<tauri::ipc::Response, String> {
    read_image_in(Path::new(&path), &home()).map(tauri::ipc::Response::new)
}

/// Bytes of an image file the user dropped from anywhere: absolute path, image extension and content, at most 20 MB.
pub fn read_dropped_image_in(path: &Path) -> Result<Vec<u8>, String> {
    if !path.is_absolute() {
        return Err("허용되지 않는 경로입니다".into());
    }
    if !has_image_ext(path) {
        return Err("이미지 파일이 아닙니다".into());
    }
    let m = std::fs::metadata(path).map_err(|e| e.to_string())?;
    if !m.is_file() {
        return Err("허용되지 않는 경로입니다".into());
    }
    if m.len() > MAX_IMAGE_BYTES {
        return Err("이미지가 너무 큽니다 (20MB 제한)".into());
    }
    let b = std::fs::read(path).map_err(|e| e.to_string())?;
    let magic = b.starts_with(b"\x89PNG\r\n\x1a\n") || b.starts_with(b"\xff\xd8\xff") || b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a")
        || (b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP".as_slice()));
    if !magic {
        return Err("이미지 파일이 아닙니다".into());
    }
    Ok(b)
}

#[tauri::command]
pub async fn read_dropped_image(path: String) -> Result<tauri::ipc::Response, String> {
    read_dropped_image_in(Path::new(&path)).map(tauri::ipc::Response::new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn setup() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let t = tempfile::tempdir().unwrap();
        let home = t.path().join("hermes home");
        fs::create_dir(&home).unwrap();
        let hook = t.path().join("Program Files").join("perch-hook.exe");
        fs::create_dir_all(hook.parent().unwrap()).unwrap();
        fs::write(&hook, "x").unwrap();
        (t, home, hook)
    }

    #[test]
    fn connect_disconnect_roundtrip() {
        let (_t, home, hook) = setup();
        let orig = "model: x\nagent:\n  a: 1\n";
        fs::write(home.join("config.yaml"), orig).unwrap();
        fs::write(home.join("shell-hooks-allowlist.json"), r#"{"approvals":[{"event":"e","command":"other"}]}"#).unwrap();

        connect(&home, &hook).unwrap();
        let once = fs::read_to_string(home.join("config.yaml")).unwrap();
        assert!(once.starts_with(orig) && once.contains(BEGIN) && once.contains("on_session_open:"));
        assert!(once.contains(&format!("'\"{}\" hermes'", hook.display())));
        assert_eq!(fs::read_to_string(home.join("config.yaml.perch-backup")).unwrap(), orig);
        let list: serde_json::Value = serde_json::from_str(&fs::read_to_string(home.join("shell-hooks-allowlist.json")).unwrap()).unwrap();
        assert_eq!(list["approvals"].as_array().unwrap().len(), 1 + EVENTS.len());
        assert!(status_of(&home, &hook, None).connected);

        connect(&home, &hook).unwrap();
        assert_eq!(fs::read_to_string(home.join("config.yaml")).unwrap(), once);
        assert_eq!(fs::read_to_string(home.join("config.yaml.perch-backup")).unwrap(), orig);
        let list: serde_json::Value = serde_json::from_str(&fs::read_to_string(home.join("shell-hooks-allowlist.json")).unwrap()).unwrap();
        assert_eq!(list["approvals"].as_array().unwrap().len(), 1 + EVENTS.len());

        disconnect(&home, &hook).unwrap();
        assert_eq!(fs::read_to_string(home.join("config.yaml")).unwrap(), orig);
        let list: serde_json::Value = serde_json::from_str(&fs::read_to_string(home.join("shell-hooks-allowlist.json")).unwrap()).unwrap();
        assert_eq!(list["approvals"].as_array().unwrap().len(), 1);
        assert!(!status_of(&home, &hook, None).connected);
    }

    #[test]
    fn connect_without_files_and_crlf() {
        let (_t, home, hook) = setup();
        connect(&home, &hook).unwrap();
        assert!(home.join("shell-hooks-allowlist.json").is_file() && !home.join("config.yaml.perch-backup").exists());
        disconnect(&home, &hook).unwrap();
        assert_eq!(fs::read_to_string(home.join("config.yaml")).unwrap(), "");
        fs::write(home.join("config.yaml"), "a: 1\r\n").unwrap();
        connect(&home, &hook).unwrap();
        assert!(fs::read_to_string(home.join("config.yaml")).unwrap().contains("hooks:\r\n"));
        disconnect(&home, &hook).unwrap();
        assert_eq!(fs::read_to_string(home.join("config.yaml")).unwrap(), "a: 1\r\n");
    }

    #[test]
    fn missing_end_marker_leaves_config_alone() {
        let (_t, home, hook) = setup();
        let orig = format!("{BEGIN}\nhooks:\n  on_session_open:\n    - command: 'x'\nmodel: x\n");
        fs::write(home.join("config.yaml"), &orig).unwrap();
        assert!(connect(&home, &hook).unwrap_err().contains("끝 표시"));
        assert!(disconnect(&home, &hook).unwrap_err().contains("끝 표시"));
        assert_eq!(fs::read_to_string(home.join("config.yaml")).unwrap(), orig);
        let s = status_of(&home, &hook, None);
        assert!(!s.outdated && !s.connected);
        assert!(!home.join("config.yaml.perch-backup").exists() && !home.join("shell-hooks-allowlist.json").exists());
    }

    #[test]
    fn existing_hooks_errs_and_leaves_files() {
        let (_t, home, hook) = setup();
        let orig = "hooks:\n  pre_tool_call: []\n";
        fs::write(home.join("config.yaml"), orig).unwrap();
        let err = connect(&home, &hook).unwrap_err();
        assert!(err.contains("기존 hooks가 있어 자동으로 합치지 않습니다") && err.contains("on_session_open"));
        assert_eq!(fs::read_to_string(home.join("config.yaml")).unwrap(), orig);
        assert!(!home.join("shell-hooks-allowlist.json").exists() && !home.join("config.yaml.perch-backup").exists());
        // `hooks:` inside the perch block does not count
        fs::write(home.join("config.yaml"), "a: 1\n").unwrap();
        connect(&home, &hook).unwrap();
        connect(&home, &hook).unwrap();
    }

    #[test]
    fn moved_hook_is_not_connected_and_connect_replaces() {
        let (t, home, hook) = setup();
        let hook2 = t.path().join("new dir").join("perch-hook.exe");
        fs::create_dir_all(hook2.parent().unwrap()).unwrap();
        fs::write(&hook2, "x").unwrap();
        connect(&home, &hook).unwrap();
        assert!(status_of(&home, &hook, None).connected);
        assert!(!status_of(&home, &hook2, None).connected);
        connect(&home, &hook2).unwrap();
        let cfg = fs::read_to_string(home.join("config.yaml")).unwrap();
        assert_eq!(cfg.matches(BEGIN).count(), 1);
        assert!(status_of(&home, &hook2, None).connected && !status_of(&home, &hook, None).connected);
        let list: serde_json::Value = serde_json::from_str(&fs::read_to_string(home.join("shell-hooks-allowlist.json")).unwrap()).unwrap();
        let a = list["approvals"].as_array().unwrap();
        assert_eq!(a.len(), EVENTS.len());
        assert!(a.iter().all(|e| e["command"] == command(&hook2).as_str()));
        // hook file missing -> not connected
        fs::remove_file(&hook2).unwrap();
        assert!(!status_of(&home, &hook2, None).connected);
    }

    #[test]
    fn outdated_detection() {
        let (t, home, hook) = setup();
        connect(&home, &hook).unwrap();
        let cfg = home.join("config.yaml");
        let full = fs::read_to_string(&cfg).unwrap();
        let s = status_of(&home, &hook, None);
        assert!(s.connected && !s.outdated, "up to date");
        assert_eq!(block_events(block_text(&full).unwrap()).len(), EVENTS.len());
        // an older Perch: post_llm_call missing
        let missing: String = full.lines().filter(|l| !l.contains("post_llm_call")).collect::<Vec<_>>().join("
");
        let old = missing.replace("
    - command", "
    - command"); // keep shape
        fs::write(&cfg, &old).unwrap();
        assert!(status_of(&home, &hook, None).outdated);
        // another executable path in the block
        let hook2 = t.path().join("other").join("perch-hook.exe");
        fs::create_dir_all(hook2.parent().unwrap()).unwrap();
        fs::write(&hook2, "x").unwrap();
        fs::write(&cfg, &full).unwrap();
        let s = status_of(&home, &hook2, None);
        assert!(!s.connected && s.outdated);
        // no block at all: never connected, not outdated
        fs::write(&cfg, "a: 1
").unwrap();
        let s = status_of(&home, &hook, None);
        assert!(!s.connected && !s.outdated);
        // reconnecting fixes it
        fs::write(&cfg, &old).unwrap();
        connect(&home, &hook).unwrap();
        assert!(!status_of(&home, &hook, None).outdated);
    }

    #[test]
    fn quote_in_path_is_doubled() {
        let b = block(Path::new("/o'k/perch-hook"), "\n");
        assert!(b.contains("'\"/o''k/perch-hook\" hermes'"));
    }

    #[test]
    fn iso() {
        assert_eq!(iso_utc(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso_utc(1794925073), "2026-11-17T14:17:53Z");
        assert_eq!(iso_utc(951782400), "2000-02-29T00:00:00Z");
    }

    #[test]
    fn exe_lookup() {
        let t = tempfile::tempdir().unwrap();
        let name = if cfg!(windows) { "hermes.exe" } else { "hermes" };
        let home = t.path().join("home");
        let bin = t.path().join("onpath");
        fs::create_dir_all(home.join("bin")).unwrap();
        fs::create_dir_all(&bin).unwrap();
        let path = std::env::join_paths([&bin]).unwrap();
        // none
        let user = t.path().join("user");
        let local = user.join(".local").join("bin");
        fs::create_dir_all(&local).unwrap();
        let find = || find_exe(&home, Some(&user), Some(&path), cfg!(windows));
        assert_eq!(find(), None);
        // ~/.local/bin is the last resort
        fs::write(local.join(name), "").unwrap();
        assert_eq!(find(), Some(local.join(name)));
        // under <home>/bin
        fs::write(home.join("bin").join(name), "").unwrap();
        assert_eq!(find(), Some(home.join("bin").join(name)));
        // PATH wins
        fs::write(bin.join(name), "").unwrap();
        assert_eq!(find(), Some(bin.join(name)));
    }

    #[test]
    fn shell_path_merge() {
        let out = format!("motd\n{PATH_START}/a:/usr/bin:/a{PATH_END}bye\n");
        assert_eq!(merged_path(&out, "/usr/bin:/bin").as_deref(), Some("/a:/usr/bin:/bin"));
        assert_eq!(merged_path("/a:/b", "/bin"), None);
        assert_eq!(merged_path(&format!("{PATH_START}/a"), "/bin"), None, "cut off");
        assert_eq!(merged_path(&format!("{PATH_START}{PATH_END}"), "/bin"), None);
    }

    #[cfg(unix)]
    #[test]
    fn connect_keeps_symlinked_private_config() {
        use std::os::unix::fs::PermissionsExt;
        let (t, home, hook) = setup();
        let real = t.path().join("dotfiles.yaml");
        fs::write(&real, "a: 1\n").unwrap();
        fs::set_permissions(&real, fs::Permissions::from_mode(0o600)).unwrap();
        std::os::unix::fs::symlink(&real, home.join("config.yaml")).unwrap();
        connect(&home, &hook).unwrap();
        assert!(fs::symlink_metadata(home.join("config.yaml")).unwrap().file_type().is_symlink());
        assert!(fs::read_to_string(&real).unwrap().contains(BEGIN));
        assert_eq!(fs::metadata(&real).unwrap().permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn home_resolution() {
        assert_eq!(home_from(Some("X".into()), true, None, None), PathBuf::from("X"));
        assert_eq!(home_from(None, true, Some("L".into()), Some("U".into())), PathBuf::from("L").join("hermes"));
        assert_eq!(home_from(None, false, None, Some("U".into())), PathBuf::from("U").join(".hermes"));
    }

    #[test]
    fn image_under_guards_extension_and_home() {
        let home = tempfile::tempdir().unwrap();
        let out = tempfile::tempdir().unwrap();
        let ok = home.path().join("a.PNG");
        std::fs::write(&ok, b"x").unwrap();
        std::fs::write(home.path().join("a.txt"), b"x").unwrap();
        std::fs::write(out.path().join("b.png"), b"x").unwrap();
        assert!(image_under(&ok, home.path()).is_ok());
        assert!(image_under(&home.path().join("a.txt"), home.path()).is_err());
        assert!(image_under(&out.path().join("b.png"), home.path()).is_err());
        assert!(image_under(&home.path().join("missing.png"), home.path()).is_err());
        assert!(image_under(&home.path().join("../x.png"), home.path()).is_err());
    }

    #[test]
    fn read_dropped_image_checks_path_and_content() {
        let d = tempfile::tempdir().unwrap();
        let file = |name: &str, body: &[u8]| {
            let p = d.path().join(name);
            std::fs::write(&p, body).unwrap();
            p
        };
        for (name, body) in [("a.PNG", &b"\x89PNG\r\n\x1a\n"[..]), ("a.jpg", b"\xff\xd8\xff\xe0"), ("a.gif", b"GIF89a"), ("a.webp", b"RIFF\0\0\0\0WEBP")] {
            assert_eq!(read_dropped_image_in(&file(name, body)).unwrap(), body);
        }
        assert!(read_dropped_image_in(&file("fake.png", b"secret")).is_err());
        assert!(read_dropped_image_in(&file("a.txt", b"GIF89a")).is_err());
        assert!(read_dropped_image_in(Path::new("a.png")).is_err());
        std::fs::create_dir(d.path().join("dir.png")).unwrap();
        assert!(read_dropped_image_in(&d.path().join("dir.png")).is_err());
        let big = file("big.png", b"\x89PNG\r\n\x1a\n");
        std::fs::File::options().write(true).open(&big).unwrap().set_len(MAX_IMAGE_BYTES + 1).unwrap();
        assert!(read_dropped_image_in(&big).is_err());
    }

    #[test]
    fn read_image_refuses_over_20mb() {
        let home = tempfile::tempdir().unwrap();
        let big = home.path().join("big.png");
        std::fs::File::create(&big).unwrap().set_len(MAX_IMAGE_BYTES + 1).unwrap();
        let small = home.path().join("s.png");
        std::fs::write(&small, b"abc").unwrap();
        assert!(read_image_in(&big, home.path()).is_err());
        assert_eq!(read_image_in(&small, home.path()).unwrap(), b"abc");
    }
}
