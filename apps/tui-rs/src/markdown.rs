use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use ratatui::prelude::*;
use syntect::highlighting::{Style as SynStyle, Theme, ThemeSet};
use syntect::parsing::{SyntaxReference, SyntaxSet};
use unicode_width::UnicodeWidthStr;

const CODE_BG: Color = Color::Rgb(15, 23, 42);
const CODE_FG: Color = Color::Rgb(226, 232, 240);

struct HighlightResources {
    syntaxes: SyntaxSet,
    theme: Theme,
}

fn resources() -> &'static HighlightResources {
    static RESOURCES: OnceLock<HighlightResources> = OnceLock::new();
    RESOURCES.get_or_init(|| HighlightResources {
        syntaxes: SyntaxSet::load_defaults_newlines(),
        theme: ThemeSet::load_defaults()
            .themes
            .get("base16-ocean.dark")
            .cloned()
            .unwrap_or_else(Theme::default),
    })
}

fn syntect_color(color: syntect::highlighting::Color) -> Color {
    Color::Rgb(color.r, color.g, color.b)
}

fn highlight_code(code: &str, language: Option<&str>, width: usize) -> Vec<Line<'static>> {
    let res = resources();
    let syntax: &SyntaxReference = language
        .and_then(|lang| res.syntaxes.find_syntax_by_token(lang))
        .unwrap_or_else(|| res.syntaxes.find_syntax_plain_text());
    let mut highlighter = syntect::easy::HighlightLines::new(syntax, &res.theme);

    code.lines()
        .map(|line| {
            let ranges = highlighter
                .highlight_line(line, &res.syntaxes)
                .unwrap_or_default();
            let mut spans = ranges
                .into_iter()
                .map(|(style, text)| Span::styled(text.to_string(), ratatui_style(style)))
                .collect::<Vec<_>>();
            let used = UnicodeWidthStr::width(line);
            if used < width {
                spans.push(Span::styled(
                    " ".repeat(width.saturating_sub(used)),
                    Style::default().bg(CODE_BG),
                ));
            }
            Line::from(spans)
        })
        .collect()
}

fn ratatui_style(style: SynStyle) -> Style {
    let fg = syntect_color(style.foreground);
    Style::default().fg(fg).bg(CODE_BG)
}

struct CachedRender {
    lines: Vec<Line<'static>>,
    touched: u64,
}

// Long resumed sessions can contain more than a thousand finalized Markdown rows.
// A scan-based LRU smaller than that working set thrashes and re-runs syntect on
// most rows during every frame; keep enough entries for the retained transcript.
const RENDER_CACHE_LIMIT: usize = 4_096;
static RENDER_CACHE: OnceLock<Mutex<HashMap<u64, CachedRender>>> = OnceLock::new();
static CACHE_CLOCK: AtomicU64 = AtomicU64::new(0);

pub fn render(input: &str, width: usize, dim: bool) -> Vec<Line<'static>> {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    input.hash(&mut hasher);
    width.hash(&mut hasher);
    dim.hash(&mut hasher);
    let key = hasher.finish();
    let cache = RENDER_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut guard) = cache.lock() {
        if let Some(entry) = guard.get_mut(&key) {
            entry.touched = CACHE_CLOCK.fetch_add(1, Ordering::Relaxed);
            return entry.lines.clone();
        }
    }
    let lines = render_uncached(input, width, dim);
    if let Ok(mut guard) = cache.lock() {
        if guard.len() >= RENDER_CACHE_LIMIT {
            let oldest = guard
                .iter()
                .min_by_key(|(_, entry)| entry.touched)
                .map(|(key, _)| *key);
            if let Some(oldest) = oldest {
                guard.remove(&oldest);
            }
        }
        let touched = CACHE_CLOCK.fetch_add(1, Ordering::Relaxed);
        guard.insert(
            key,
            CachedRender {
                lines: lines.clone(),
                touched,
            },
        );
    }
    lines
}

fn render_uncached(input: &str, width: usize, dim: bool) -> Vec<Line<'static>> {
    let width = width.max(20);
    let mut out = Vec::new();
    let mut lines = input.lines().peekable();

    while let Some(line) = lines.next() {
        let trimmed = line.trim_start();
        if let Some(lang) = trimmed.strip_prefix("```") {
            let language = lang.trim();
            let mut code = String::new();
            for code_line in lines.by_ref() {
                if code_line.trim_start().starts_with("```") {
                    break;
                }
                code.push_str(code_line);
                code.push('\n');
            }
            out.push(code_divider(language, width, true));
            out.extend(highlight_code(
                code.trim_end_matches('\n'),
                Some(language),
                width,
            ));
            out.push(code_divider("", width, false));
            continue;
        }

        if is_table_header(line) && lines.peek().is_some_and(|next| is_table_separator(next)) {
            let separator = lines.next().unwrap_or_default();
            let mut table_lines = vec![line.to_string(), separator.to_string()];
            while let Some(next) = lines.peek() {
                if !next.trim().starts_with('|') {
                    break;
                }
                table_lines.push(lines.next().unwrap().to_string());
            }
            out.extend(render_table(&table_lines, width, dim));
            continue;
        }

        out.push(render_inline_line(line, width, dim));
    }

    if out.is_empty() {
        out.push(Line::from(""));
    }
    out
}

fn code_divider(label: &str, width: usize, top: bool) -> Line<'static> {
    let label = label.trim();
    let text = if top && !label.is_empty() {
        let head = format!("─ {label} ");
        let fill = "─".repeat(width.saturating_sub(head.chars().count()));
        format!("{head}{fill}")
    } else {
        "─".repeat(width)
    };
    Line::from(Span::styled(
        text,
        Style::default().fg(Color::Rgb(34, 211, 238)).bg(CODE_BG),
    ))
}

fn is_table_header(line: &str) -> bool {
    line.trim().starts_with('|') && line.contains('|')
}

fn is_table_separator(line: &str) -> bool {
    let trimmed = line.trim();
    trimmed.starts_with('|')
        && trimmed.ends_with('|')
        && trimmed.trim_matches('|').split('|').all(|cell| {
            cell.trim()
                .chars()
                .all(|c| c == '-' || c == ':' || c.is_whitespace())
                && cell.contains('-')
        })
}

fn split_table_row(row: &str) -> Vec<String> {
    row.trim()
        .trim_start_matches('|')
        .trim_end_matches('|')
        .split('|')
        .map(|cell| cell.trim().to_string())
        .collect()
}

fn render_table(rows: &[String], width: usize, dim: bool) -> Vec<Line<'static>> {
    let parsed = rows
        .iter()
        .map(|row| split_table_row(row))
        .collect::<Vec<_>>();
    let cols = parsed.first().map(Vec::len).unwrap_or(1).max(1);
    let col_width = (width.saturating_sub(cols + 1)) / cols;
    let mut out = Vec::new();
    for (index, row) in parsed.iter().enumerate() {
        let mut text = String::from("|");
        for cell in row.iter().take(cols) {
            let clipped = truncate_width(cell, col_width);
            text.push(' ');
            text.push_str(&clipped);
            text.push_str(
                &" ".repeat(col_width.saturating_sub(UnicodeWidthStr::width(clipped.as_str()))),
            );
            text.push('|');
        }
        let style = if index <= 1 {
            Style::default().bold().fg(Color::Cyan)
        } else if dim {
            Style::default().fg(Color::Rgb(148, 163, 184)).italic()
        } else {
            Style::default().fg(CODE_FG)
        };
        out.push(Line::from(Span::styled(text, style)));
    }
    out.push(Line::from(""));
    out
}

fn truncate_width(text: &str, max_width: usize) -> String {
    let mut width = 0;
    let mut out = String::new();
    for ch in text.chars() {
        let w = unicode_width::UnicodeWidthChar::width(ch).unwrap_or(0);
        if width + w > max_width {
            break;
        }
        width += w;
        out.push(ch);
    }
    out
}

fn render_inline_line(mut line: &str, _width: usize, dim: bool) -> Line<'static> {
    let mut base = if dim {
        Style::default().fg(Color::Rgb(148, 163, 184)).italic()
    } else {
        Style::default()
    };

    let trimmed = line.trim_start();
    let hashes = trimmed.chars().take_while(|ch| *ch == '#').count();
    if (1..=6).contains(&hashes) && trimmed.chars().nth(hashes).is_some_and(|ch| ch == ' ') {
        line = &trimmed[hashes + 1..];
        base = Style::default().bold().fg(if hashes <= 2 {
            Color::Rgb(34, 211, 238)
        } else {
            Color::Rgb(250, 204, 21)
        });
    }

    let mut spans = Vec::new();
    let chars = line.chars().collect::<Vec<_>>();
    let mut index = 0;
    while index < chars.len() {
        if chars[index] == '`' {
            if let Some(end) = chars[index + 1..].iter().position(|ch| *ch == '`') {
                let code: String = chars[index + 1..index + 1 + end].iter().collect();
                spans.push(Span::styled(code, Style::default().cyan()));
                index += end + 2;
                continue;
            }
        }
        if index + 1 < chars.len() && chars[index] == '*' && chars[index + 1] == '*' {
            if let Some(end) = find_subslice(&chars[index + 2..], &['*', '*']) {
                let text: String = chars[index + 2..index + 2 + end].iter().collect();
                spans.push(Span::styled(text, base.add_modifier(Modifier::BOLD)));
                index += end + 4;
                continue;
            }
        }
        if chars[index] == '*' || chars[index] == '_' {
            let marker = chars[index];
            if let Some(end) = chars[index + 1..].iter().position(|ch| *ch == marker) {
                let text: String = chars[index + 1..index + 1 + end].iter().collect();
                spans.push(Span::styled(text, base.add_modifier(Modifier::ITALIC)));
                index += end + 2;
                continue;
            }
        }
        let mut end = index + 1;
        while end < chars.len() && !"*_`".contains(chars[end]) {
            end += 1;
        }
        let text: String = chars[index..end].iter().collect();
        spans.push(Span::styled(text, base));
        index = end;
    }
    Line::from(spans)
}

fn find_subslice(haystack: &[char], needle: &[char; 2]) -> Option<usize> {
    haystack.windows(2).position(|window| window == needle)
}
