//! Minimal pre-TUI session chooser for `--pick-session` / `unagent resume`.
//!
//! The TypeScript entry owned the interactive readline picker. The Rust client
//! provides a small numbered menu before entering the alternate screen; the full
//! in-app picker can live in the ratatui UI later.

use std::io::{self, BufRead, Write};

use serde_json::{json, Value};

use crate::rpc;

struct Summary {
    id: String,
    preview: String,
    cwd: String,
}

fn truncate(text: &str, max: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max {
        return text.to_string();
    }
    chars[..max].iter().collect::<String>() + "…"
}

fn parse_sessions(result: Value) -> Vec<Summary> {
    let Some(items) = result.get("sessions").and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            let id = item.get("id").and_then(Value::as_str)?.to_string();
            Some(Summary {
                id,
                preview: item
                    .get("preview")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                cwd: item
                    .get("cwd")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
            })
        })
        .collect()
}

/// Resolve a typed choice: 1-based index, exact/prefix id, or empty (newest).
fn resolve_choice(input: &str, sessions: &[Summary]) -> Option<String> {
    let input = input.trim();
    if input.is_empty() {
        return sessions.first().map(|s| s.id.clone());
    }
    if let Ok(index) = input.parse::<usize>() {
        return sessions.get(index.saturating_sub(1)).map(|s| s.id.clone());
    }
    sessions
        .iter()
        .find(|s| s.id == input || s.id.starts_with(input))
        .map(|s| s.id.clone())
}

/// Fetch sessions for `cwd` and ask the user to choose. Returns None when the
/// daemon is unreachable, there are no sessions, or stdin is not interactive.
pub fn pick(socket_path: &str, cwd: &str) -> Option<String> {
    let (mut reader, mut writer) = rpc::connect(socket_path).ok()?;
    rpc::initialize(&mut reader, &mut writer).ok()?;
    let (result, _notifications) = rpc::request(
        &mut reader,
        &mut writer,
        2,
        "session.list",
        json!({ "cwd": cwd }),
    )
    .ok()?;
    let sessions = parse_sessions(result);
    if sessions.is_empty() {
        eprintln!("unagent: no resumable sessions for {cwd}");
        return None;
    }

    let mut out = io::stdout();
    let _ = writeln!(out, "Resumable sessions in {cwd}:");
    for (index, session) in sessions.iter().enumerate() {
        let short_id: String = session.id.chars().take(8).collect();
        let preview = truncate(&session.preview.replace('\n', " "), 64);
        let cwd = truncate(&session.cwd, 48);
        let _ = writeln!(
            out,
            "  [{:>2}] {}  {}  ({})",
            index + 1,
            short_id,
            preview,
            cwd
        );
    }
    let _ = write!(
        out,
        "Choose [1-{}] or a session id prefix (Enter = newest): ",
        sessions.len()
    );
    let _ = out.flush();

    let mut line = String::new();
    if io::stdin().lock().read_line(&mut line).is_err() {
        return None;
    }
    resolve_choice(&line, &sessions)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sessions() -> Vec<Summary> {
        vec![
            Summary {
                id: "aaaaaaaa-1111".into(),
                preview: "first".into(),
                cwd: "/p".into(),
            },
            Summary {
                id: "bbbbbbbb-2222".into(),
                preview: "second".into(),
                cwd: "/p".into(),
            },
        ]
    }

    #[test]
    fn empty_choice_picks_newest() {
        assert_eq!(
            resolve_choice("", &sessions()).as_deref(),
            Some("aaaaaaaa-1111")
        );
    }

    #[test]
    fn numeric_choice_is_one_based() {
        assert_eq!(
            resolve_choice("2", &sessions()).as_deref(),
            Some("bbbbbbbb-2222")
        );
        assert_eq!(resolve_choice("9", &sessions()), None);
    }

    #[test]
    fn id_prefix_choice() {
        assert_eq!(
            resolve_choice("bbbb", &sessions()).as_deref(),
            Some("bbbbbbbb-2222")
        );
    }
}
