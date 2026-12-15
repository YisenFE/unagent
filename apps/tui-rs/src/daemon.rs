//! Bootstraps the headless Node daemon from the native TUI.
//!
//! The TypeScript launcher used to own daemon discovery/start; the Rust client
//! now does the minimum needed to be self-contained: if no endpoint accepts
//! connections it spawns the daemon entry (the same apps/daemon the Node
//! launcher started) detached, appends output to home/daemon.log, and waits
//! for the socket/pipe to accept connections.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[cfg(windows)]
use sha2::{Digest, Sha256};

use crate::transport;

/// Per-user data directory, matching the TypeScript unagentHome:
/// UNAGENT_HOME when set, otherwise home/.unAgent.
pub fn home_dir() -> PathBuf {
    if let Ok(home) = std::env::var("UNAGENT_HOME") {
        if !home.trim().is_empty() {
            return PathBuf::from(home);
        }
    }
    #[cfg(windows)]
    let base = std::env::var("USERPROFILE").ok();
    #[cfg(not(windows))]
    let base = std::env::var("HOME").ok();
    let base = base
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    base.join(".unAgent")
}

/// Stable RPC endpoint for a data directory, mirroring
/// packages/protocol/src/paths.ts socketEndpoint.
pub fn socket_for_data_dir(data_dir: &Path) -> String {
    #[cfg(windows)]
    {
        // The TS side hashes resolve(dataDir) as UTF-8; home_dir is absolute.
        let mut hasher = Sha256::new();
        hasher.update(data_dir.to_string_lossy().as_bytes());
        let digest = hasher.finalize();
        let short: String = digest.iter().take(8).map(|b| format!("{b:02x}")).collect();
        // Build the Win32 pipe prefix without backslash literals in this source.
        let bs = char::from(92);
        format!("{bs}{bs}.{bs}pipe{bs}unagent-daemon-{short}")
    }
    #[cfg(not(windows))]
    {
        data_dir.join("daemon.sock").to_string_lossy().into_owned()
    }
}

/// The default endpoint for this client invocation.
pub fn default_socket() -> String {
    socket_for_data_dir(&home_dir())
}

/// True when something accepts a connection on the endpoint.
pub fn can_connect(socket_path: &str) -> bool {
    transport::connect_endpoint(socket_path).is_ok()
}

/// Candidate locations of the TypeScript daemon entry, in priority order.
pub fn daemon_entry_candidates(exe: &Path, cwd: &Path) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(entry) = std::env::var("UNAGENT_DAEMON_ENTRY") {
        if !entry.trim().is_empty() {
            candidates.push(PathBuf::from(entry));
        }
    }
    // Most reliable under cargo run: CARGO_MANIFEST_DIR is apps/tui-rs, so the
    // sibling daemon entry is ../daemon/src/main.ts. This compile-time absolute
    // path is only embedded in debug builds; release artifacts rely on the
    // executable-relative candidates below (and the packaged launcher sets
    // UNAGENT_DAEMON_ENTRY), so no build-machine path ships in the binary.
    #[cfg(debug_assertions)]
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../daemon/src/main.ts"));
    let exe_dir = exe
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));
    // target/{debug,release}/unagent-tui -> <repo>/apps/daemon/src/main.ts
    candidates.push(exe_dir.join("../../../daemon/src/main.ts"));
    candidates.push(exe_dir.join("../../daemon/src/main.ts"));
    candidates.push(exe_dir.join("../daemon/src/main.ts"));
    // Running from a checkout root.
    candidates.push(cwd.join("apps/daemon/src/main.ts"));
    candidates.push(PathBuf::from("apps/daemon/src/main.ts"));
    candidates
}

fn find_entry(exe: &Path, cwd: &Path) -> Option<PathBuf> {
    daemon_entry_candidates(exe, cwd)
        .into_iter()
        .find(|p| p.is_file())
}

/// Ensure a daemon is listening on socket_path, starting one if needed.
pub fn ensure_daemon(socket_path: &str) -> Result<(), String> {
    if can_connect(socket_path) {
        return Ok(());
    }

    let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("unagent-tui"));
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let entry = find_entry(&exe, &cwd).ok_or_else(|| {
        "could not locate apps/daemon/src/main.ts; start the daemon with pnpm daemon or set UNAGENT_DAEMON_ENTRY".to_string()
    })?;

    let home = home_dir();
    std::fs::create_dir_all(&home).map_err(|e| format!("cannot create {}: {e}", home.display()))?;
    let log_path = home.join("daemon.log");
    let log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|e| format!("cannot open {}: {e}", log_path.display()))?;
    let log_err = log
        .try_clone()
        .map_err(|e| format!("cannot clone log handle: {e}"))?;

    let node = std::env::var("UNAGENT_NODE").unwrap_or_else(|_| "node".to_string());
    let mut cmd = Command::new(node);
    cmd.arg(&entry).arg("--socket").arg(socket_path);
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::from(log));
    cmd.stderr(Stdio::from(log_err));
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd.spawn().map_err(|e| {
        format!("failed to start daemon via node (is Node >=22.18 installed?): {e}")
    })?;

    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if can_connect(socket_path) {
            // Dropping the Child handle does not stop the detached process.
            return Ok(());
        }
        if let Ok(Some(status)) = child.try_wait() {
            return Err(format!(
                "daemon exited early with {status}; see {}",
                log_path.display()
            ));
        }
        if Instant::now() >= deadline {
            return Err(format!(
                "daemon did not accept connections within 10s; see {}",
                log_path.display()
            ));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unix_socket_is_inside_data_dir() {
        let p = socket_for_data_dir(Path::new("/Users/me/.unAgent"));
        #[cfg(not(windows))]
        assert_eq!(p, "/Users/me/.unAgent/daemon.sock");
    }

    #[test]
    fn entry_candidates_cover_cargo_layout() {
        let exe = Path::new("/repo/apps/tui-rs/target/debug/unagent-tui");
        let cwd = Path::new("/repo");
        let candidates = daemon_entry_candidates(exe, cwd);
        assert!(candidates
            .iter()
            .any(|p| p.ends_with("apps/daemon/src/main.ts")));
    }
}
