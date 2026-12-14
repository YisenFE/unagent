use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use ratatui::prelude::*;
use syntect::highlighting::{Style as SynStyle, Theme, ThemeSet};
use syntect::parsing::{SyntaxReference, SyntaxSet};
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

const CODE_BG: Color = Color::Rgb(15, 23, 42);
const CODE_FG: Color = Color::Rgb(226, 232, 240);
const INLINE_CODE_FG: Color = Color::Rgb(125, 211, 252);
const COPY_FG: Color = Color::Rgb(125, 211, 252);
/// Hyperlink foreground (Tailwind blue-400), paired with an underline.
const LINK_FG: Color = Color::Rgb(96, 165, 250);
const TABLE_BORDER: Color = Color::Rgb(71, 85, 105);
const TABLE_STRONG_BORDER: Color = Color::Rgb(100, 116, 139);
const TABLE_HEADER_FG: Color = Color::Rgb(143, 173, 153);
const TABLE_BODY_FG: Color = Color::Rgb(203, 213, 225);
const REASONING_DIM_FG: Color = Color::Rgb(148, 163, 184);
const COPY_LABEL: &str = "[copy]";
const COPY_LABEL_WIDTH: usize = 6;
const COPY_DONE_LABEL: &str = "[copied ✅]";
const COPY_RIGHT_MARGIN: usize = 2;
const COPY_DONE_FG: Color = Color::Rgb(134, 239, 172);
/// Major headings (h1/h2): soft lavender, distinct from the sky inline-code
/// color and the cyan used for live status elements.
const HEADING_MAJOR_FG: Color = Color::Rgb(196, 181, 253);
/// Minor headings (h3-h6): soft amber that stays warm but muted.
const HEADING_MINOR_FG: Color = Color::Rgb(252, 211, 77);
/// Nested bold runs inside a heading use near-white so emphasis survives
/// although the whole heading is already bold.
const HEADING_EMPHASIS_FG: Color = Color::Rgb(248, 250, 252);
/// Subtle chip background for inline code that appears inside a heading.
const HEADING_CODE_BG: Color = Color::Rgb(30, 41, 59);

struct HighlightResources {
    syntaxes: SyntaxSet,
    theme: Theme,
}

fn resources() -> &'static HighlightResources {
    static RESOURCES: OnceLock<HighlightResources> = OnceLock::new();
    RESOURCES.get_or_init(|| HighlightResources {
        syntaxes: two_face::syntax::extra_no_newlines(),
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

fn dim_reasoning_color(color: Option<Color>) -> Color {
    let Some((red, green, blue)) = color.and_then(color_to_rgb) else {
        return REASONING_DIM_FG;
    };
    let luminance = (u16::from(red) * 54 + u16::from(green) * 183 + u16::from(blue) * 19) >> 8;
    let mute = |channel: u8, background: u8| {
        let desaturated = (u16::from(channel) * 55 + luminance * 45) / 100;
        let darkened = (desaturated * 78 + u16::from(background) * 22) / 100;
        darkened as u8
    };
    Color::Rgb(mute(red, 15), mute(green, 23), mute(blue, 42))
}

fn color_to_rgb(color: Color) -> Option<(u8, u8, u8)> {
    match color {
        Color::Reset => None,
        Color::Black => Some((0, 0, 0)),
        Color::Red => Some((205, 0, 0)),
        Color::Green => Some((0, 205, 0)),
        Color::Yellow => Some((205, 205, 0)),
        Color::Blue => Some((0, 0, 238)),
        Color::Magenta => Some((205, 0, 205)),
        Color::Cyan => Some((0, 205, 205)),
        Color::Gray => Some((229, 229, 229)),
        Color::DarkGray => Some((127, 127, 127)),
        Color::LightRed => Some((255, 0, 0)),
        Color::LightGreen => Some((0, 255, 0)),
        Color::LightYellow => Some((255, 255, 0)),
        Color::LightBlue => Some((92, 92, 255)),
        Color::LightMagenta => Some((255, 0, 255)),
        Color::LightCyan => Some((0, 255, 255)),
        Color::White => Some((255, 255, 255)),
        Color::Rgb(red, green, blue) => Some((red, green, blue)),
        Color::Indexed(index) => Some(indexed_color_rgb(index)),
    }
}

fn indexed_color_rgb(index: u8) -> (u8, u8, u8) {
    const LEVELS: [u8; 6] = [0, 95, 135, 175, 215, 255];
    match index {
        0 => (0, 0, 0),
        1 => (205, 0, 0),
        2 => (0, 205, 0),
        3 => (205, 205, 0),
        4 => (0, 0, 238),
        5 => (205, 0, 205),
        6 => (0, 205, 205),
        7 => (229, 229, 229),
        8 => (127, 127, 127),
        9 => (255, 0, 0),
        10 => (0, 255, 0),
        11 => (255, 255, 0),
        12 => (92, 92, 255),
        13 => (255, 0, 255),
        14 => (0, 255, 255),
        15 => (255, 255, 255),
        16..=231 => {
            let value = index - 16;
            let red = value / 36;
            let green = (value / 6) % 6;
            let blue = value % 6;
            (
                LEVELS[red as usize],
                LEVELS[green as usize],
                LEVELS[blue as usize],
            )
        }
        232..=255 => {
            let gray = 8u16 + u16::from(index - 232) * 10;
            (gray as u8, gray as u8, gray as u8)
        }
    }
}

fn highlight_code(code: &str, language: Option<&str>, width: usize) -> Vec<Line<'static>> {
    let res = resources();
    let syntax = resolve_syntax(&res.syntaxes, language, code.lines().next().unwrap_or(""));
    let mut highlighter = syntect::easy::HighlightLines::new(syntax, &res.theme);
    let padding_style = Style::default().bg(CODE_BG).bold();
    let plain_style = Style::default().fg(CODE_FG).bg(CODE_BG).bold();

    let mut lines = code
        .lines()
        .map(|line| {
            let mut spans = vec![Span::styled(" ", padding_style)];
            match highlighter.highlight_line(line, &res.syntaxes) {
                Ok(ranges) => {
                    let mut emitted_text = false;
                    for (style, text) in ranges {
                        if text.is_empty() {
                            continue;
                        }
                        emitted_text = true;
                        spans.push(Span::styled(text.to_string(), ratatui_style(style)));
                    }
                    if !emitted_text && !line.is_empty() {
                        spans.push(Span::styled(line.to_string(), plain_style));
                    }
                }
                Err(_) => {
                    // A malformed grammar/regex must never make source text
                    // disappear; keep the line readable as plain code.
                    spans.push(Span::styled(line.to_string(), plain_style));
                }
            }
            let used = UnicodeWidthStr::width(line).saturating_add(1);
            if used < width {
                spans.push(Span::styled(
                    " ".repeat(width.saturating_sub(used)),
                    padding_style,
                ));
            }
            Line::from(spans)
        })
        .collect::<Vec<_>>();

    if lines.is_empty() {
        lines.push(Line::from(Span::styled(" ".repeat(width), padding_style)));
    }
    lines
}

fn resolve_syntax<'a>(
    syntaxes: &'a SyntaxSet,
    language: Option<&str>,
    first_line: &str,
) -> &'a SyntaxReference {
    let raw = language.unwrap_or("").trim();
    let token = raw
        .split(|ch: char| ch.is_whitespace() || ch == ',' || ch == '{')
        .next()
        .unwrap_or("")
        .trim_matches(['.', ':', ';'])
        .to_ascii_lowercase();
    let explicit_plain = matches!(
        token.as_str(),
        "text" | "txt" | "plain" | "plaintext" | "output" | "console" | "result"
    );

    if !explicit_plain {
        let canonical = match token.as_str() {
            "js" | "node" => "javascript",
            "ts" => "typescript",
            "tsx" => "typescriptreact",
            "jsx" => "javascript",
            "py" => "python",
            "sh" | "shell" | "zsh" => "bash",
            "md" => "markdown",
            "yml" => "yaml",
            "rs" => "rust",
            "c++" => "c++",
            "cpp" => "c++",
            "cs" | "csharp" => "c#",
            "ps" | "ps1" => "powershell",
            "jsonc" => "json",
            "docker" => "dockerfile",
            other => other,
        };
        if let Some(syntax) = syntaxes.find_syntax_by_token(canonical) {
            return syntax;
        }
        if let Some(syntax) = syntaxes.find_syntax_by_extension(canonical) {
            return syntax;
        }
    }

    if let Some(syntax) = syntaxes.find_syntax_by_first_line(first_line) {
        return syntax;
    }
    syntaxes.find_syntax_plain_text()
}

fn ratatui_style(style: SynStyle) -> Style {
    let fg = syntect_color(style.foreground);
    Style::default().fg(fg).bg(CODE_BG).bold()
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct CopyTarget {
    pub source_id: u64,
    /// Zero-based line within this Markdown fragment.
    pub line: usize,
    /// Zero-based display column within the line.
    pub column: usize,
    pub width: usize,
    /// Original Markdown source for the copied block.
    pub source: String,
}
impl CopyTarget {
    fn new(line: usize, column: usize, source: String) -> Self {
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        source.hash(&mut hasher);
        Self {
            source_id: hasher.finish(),
            line,
            column,
            width: COPY_LABEL_WIDTH,
            source,
        }
    }
}

/// A clickable inline link positioned on a rendered Markdown fragment.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct LinkTarget {
    /// Zero-based visual line within this Markdown fragment.
    pub line: usize,
    /// Zero-based display column of the link label start.
    pub column: usize,
    /// Display width (cells) of the link label.
    pub width: usize,
    /// Resolved destination URL.
    pub url: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum LineJoin {
    /// A real line break (source newline, block boundary, blank line): copy inserts `\n`.
    #[default]
    Hard,
    /// A soft wrap that broke at a consumed space: reconstruct with one space.
    SoftSpace,
    /// A soft wrap with no separator (mid-word or CJK character break): glue directly.
    SoftGlue,
}

/// Per-rendered-line metadata used to reconstruct copy text from a visual selection.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct TranscriptLineMeta {
    /// How this line joins to the next rendered line.
    pub join: LineJoin,
    /// A code-body line carrying the one-cell leading background padding.
    pub code: bool,
}

#[derive(Clone)]
pub(crate) struct MarkdownRender {
    pub lines: Vec<Line<'static>>,
    pub copies: Vec<CopyTarget>,
    /// Clickable links, parallel geometry to `lines`.
    pub links: Vec<LinkTarget>,
    /// Parallel to `lines`: copy-reconstruction metadata for each rendered line.
    pub meta: Vec<TranscriptLineMeta>,
}

struct CachedRender {
    rendered: MarkdownRender,
    touched: u64,
}

// Long resumed sessions can contain more than a thousand finalized Markdown rows.
// A scan-based LRU smaller than that working set thrashes and re-runs syntect on
// most rows during every frame; keep enough entries for the retained transcript.
const RENDER_CACHE_LIMIT: usize = 4_096;
static RENDER_CACHE: OnceLock<Mutex<HashMap<u64, CachedRender>>> = OnceLock::new();
static CACHE_CLOCK: AtomicU64 = AtomicU64::new(0);

#[cfg(test)]
pub fn render(input: &str, width: usize, dim: bool) -> Vec<Line<'static>> {
    render_cached(input, width, dim).lines
}

pub(crate) fn render_with_copies(input: &str, width: usize, dim: bool) -> MarkdownRender {
    render_cached(input, width, dim)
}

fn render_cached(input: &str, width: usize, dim: bool) -> MarkdownRender {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    input.hash(&mut hasher);
    width.hash(&mut hasher);
    dim.hash(&mut hasher);
    let key = hasher.finish();
    let cache = RENDER_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut guard) = cache.lock() {
        if let Some(entry) = guard.get_mut(&key) {
            entry.touched = CACHE_CLOCK.fetch_add(1, Ordering::Relaxed);
            return entry.rendered.clone();
        }
    }
    let rendered = render_uncached(input, width, dim);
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
                rendered: rendered.clone(),
                touched,
            },
        );
    }
    rendered
}

fn render_uncached(input: &str, width: usize, dim: bool) -> MarkdownRender {
    let width = width.max(1);
    let mut out = Vec::new();
    let mut out_meta = Vec::new();
    let mut copies = Vec::new();
    let mut out_links = Vec::new();
    let mut lines = input.lines().peekable();
    let hard = TranscriptLineMeta::default();
    let code_meta = TranscriptLineMeta {
        join: LineJoin::Hard,
        code: true,
    };

    while let Some(line) = lines.next() {
        let trimmed = line.trim_start();
        if let Some(lang) = trimmed.strip_prefix("```") {
            let language = lang.trim();
            let mut code = String::new();
            let mut source_lines = vec![line.to_string()];
            for code_line in lines.by_ref() {
                source_lines.push(code_line.to_string());
                if code_line.trim_start().starts_with("```") {
                    break;
                }
                code.push_str(code_line);
                code.push('\n');
            }
            let top_line = out.len();
            let (divider, copy_column) = code_divider(language, width, true);
            out.push(divider);
            out_meta.push(hard);
            if let Some(column) = copy_column {
                copies.push(CopyTarget::new(top_line, column, source_lines.join("\n")));
            }
            let code_lines = highlight_code(code.trim_end_matches('\n'), Some(language), width);
            let code_count = code_lines.len();
            out.extend(code_lines);
            out_meta.extend(vec![code_meta; code_count]);
            out.push(code_divider("", width, false).0);
            out_meta.push(hard);
            continue;
        }

        if line.contains('|') {
            let separator = lines.peek().copied().and_then(parse_table_separator);
            if let Some(alignments) = separator {
                let separator_line = lines.next().unwrap_or_default();
                let mut source_lines = vec![line.to_string(), separator_line.to_string()];
                let header = split_table_row(line);
                let mut body = Vec::new();
                while lines.peek().is_some_and(|next| looks_like_table_row(next)) {
                    let row = lines.next().unwrap_or_default();
                    source_lines.push(row.to_string());
                    body.push(split_table_row(row));
                }
                let top_line = out.len();
                let table = render_table(&header, &body, &alignments, width, dim);
                let copy_column = table.copy_column;
                let table_count = table.lines.len();
                out.extend(table.lines);
                out_meta.extend(vec![hard; table_count]);
                if let Some(column) = copy_column {
                    copies.push(CopyTarget::new(top_line, column, source_lines.join("\n")));
                }
                out.push(Line::from(""));
                out_meta.push(hard);
                continue;
            }
        }

        let (inline_lines, inline_joins, inline_links) = render_inline_lines(line, width, dim);
        let inline_count = inline_lines.len();
        let line_offset = out.len();
        out.extend(inline_lines);
        debug_assert_eq!(inline_joins.len(), inline_count);
        out_meta.extend(
            inline_joins
                .into_iter()
                .map(|join| TranscriptLineMeta { join, code: false }),
        );
        for mut link in inline_links {
            link.line += line_offset;
            out_links.push(link);
        }
    }

    if out.is_empty() {
        out.push(Line::from(""));
        out_meta.push(hard);
    }
    debug_assert_eq!(out.len(), out_meta.len());
    if dim {
        // Preserve hue and syntax-color variation while reducing saturation
        // and brightness enough to sit behind the final answer.
        for line in &mut out {
            for span in &mut line.spans {
                span.style.fg = Some(dim_reasoning_color(span.style.fg));
            }
        }
    }
    MarkdownRender {
        lines: out,
        copies,
        links: out_links,
        meta: out_meta,
    }
}

fn code_divider(label: &str, width: usize, top: bool) -> (Line<'static>, Option<usize>) {
    let label = label.trim();
    let style = Style::default()
        .fg(Color::Rgb(34, 211, 238))
        .bg(CODE_BG)
        .bold();

    let can_copy = top && width >= COPY_LABEL_WIDTH + COPY_RIGHT_MARGIN + 4;
    if can_copy {
        let copy_column = width - COPY_LABEL_WIDTH - COPY_RIGHT_MARGIN;
        let head = if label.is_empty() {
            String::new()
        } else {
            truncate_width(&format!("─ {label} "), copy_column)
        };
        let fill = copy_column.saturating_sub(UnicodeWidthStr::width(head.as_str()));
        let mut spans = vec![Span::styled(format!("{head}{}", "─".repeat(fill)), style)];
        spans.push(copy_button_span(Some(CODE_BG)));
        spans.push(Span::styled("─".repeat(COPY_RIGHT_MARGIN), style));
        return (Line::from(spans), Some(copy_column));
    }

    let mut text = if top && !label.is_empty() {
        let head = truncate_width(&format!("─ {label} "), width);
        let fill = width.saturating_sub(UnicodeWidthStr::width(head.as_str()));
        format!("{head}{}", "─".repeat(fill))
    } else {
        "─".repeat(width)
    };
    let used = UnicodeWidthStr::width(text.as_str());
    if used < width {
        text.push_str(&" ".repeat(width - used));
    }
    (Line::from(Span::styled(text, style)), None)
}

fn copy_button_span(background: Option<Color>) -> Span<'static> {
    let mut style = Style::default()
        .fg(COPY_FG)
        .bold()
        .add_modifier(Modifier::UNDERLINED);
    if let Some(background) = background {
        style = style.bg(background);
    }
    Span::styled(COPY_LABEL, style)
}

pub(crate) fn copy_feedback_extra_width() -> usize {
    UnicodeWidthStr::width(COPY_DONE_LABEL).saturating_sub(COPY_LABEL_WIDTH)
}

/// Replaces `[copy]` with its confirmation label in an already-rendered top
/// rule. The extra columns are consumed from the surrounding rule so the line
/// keeps its exact terminal width.
pub(crate) fn show_copied_feedback(line: &mut Line<'static>) {
    let Some(index) = line
        .spans
        .iter()
        .position(|span| span.content == COPY_LABEL)
    else {
        return;
    };
    let extra = copy_feedback_extra_width();

    let mut removed = 0usize;
    if extra > 0 && index > 0 {
        removed = truncate_suffix_display(line.spans[index - 1].content.to_mut(), extra);
    }
    if removed < extra && index + 1 < line.spans.len() {
        remove_prefix_display(line.spans[index + 1].content.to_mut(), extra - removed);
    }

    let mut style = line.spans[index].style;
    style.fg = Some(COPY_DONE_FG);
    line.spans[index] = Span::styled(COPY_DONE_LABEL, style);
}

fn truncate_suffix_display(text: &mut String, max_width: usize) -> usize {
    let mut removed = 0usize;
    let mut cut = text.len();
    for (index, ch) in text.char_indices().rev() {
        let width = UnicodeWidthChar::width(ch).unwrap_or(0);
        if removed + width > max_width {
            break;
        }
        removed += width;
        cut = index;
        if removed >= max_width {
            break;
        }
    }
    text.truncate(cut);
    removed
}

fn remove_prefix_display(text: &mut String, max_width: usize) {
    let mut removed = 0usize;
    let mut cut = 0usize;
    for (index, ch) in text.char_indices() {
        let width = UnicodeWidthChar::width(ch).unwrap_or(0);
        if removed + width > max_width {
            break;
        }
        removed += width;
        cut = index + ch.len_utf8();
        if removed >= max_width {
            break;
        }
    }
    text.drain(..cut);
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum CellAlignment {
    Left,
    Center,
    Right,
}

fn looks_like_table_row(line: &str) -> bool {
    !line.trim().is_empty() && line.contains('|')
}

fn parse_table_separator(line: &str) -> Option<Vec<CellAlignment>> {
    if !line.contains('|') {
        return None;
    }
    let cells = split_table_row(line);
    if cells.is_empty() || !cells.iter().all(|cell| is_separator_cell(cell)) {
        return None;
    }
    Some(
        cells
            .iter()
            .map(|cell| {
                let cell = cell.trim();
                match (cell.starts_with(':'), cell.ends_with(':')) {
                    (true, true) => CellAlignment::Center,
                    (false, true) => CellAlignment::Right,
                    _ => CellAlignment::Left,
                }
            })
            .collect(),
    )
}

fn is_separator_cell(cell: &str) -> bool {
    let cell = cell.trim();
    cell.contains('-')
        && cell
            .chars()
            .all(|ch| ch == '-' || ch == ':' || ch.is_whitespace())
}

/// Splits on unescaped pipes outside inline-code spans and removes the
/// optional outer pipes. Backslashes are retained for the inline parser.
fn split_table_row(row: &str) -> Vec<String> {
    let chars = row.trim().chars().collect::<Vec<_>>();
    if chars.is_empty() {
        return vec![String::new()];
    }

    let mut cells = Vec::new();
    let mut current = String::new();
    let mut index = 0;
    let mut code_run = 0usize;
    let mut escaped = false;
    let mut trailing_delimiter = false;

    while index < chars.len() {
        let ch = chars[index];
        if escaped {
            current.push(ch);
            escaped = false;
            trailing_delimiter = false;
            index += 1;
            continue;
        }
        if ch == '\\' {
            current.push(ch);
            escaped = true;
            trailing_delimiter = false;
            index += 1;
            continue;
        }
        if ch == '`' {
            let run = chars[index..].iter().take_while(|ch| **ch == '`').count();
            current.extend(std::iter::repeat_n('`', run));
            if code_run == 0 {
                code_run = run;
            } else if code_run == run {
                code_run = 0;
            }
            trailing_delimiter = false;
            index += run;
            continue;
        }
        if ch == '|' && code_run == 0 {
            cells.push(current.trim().to_string());
            current.clear();
            trailing_delimiter = true;
            index += 1;
            continue;
        }

        current.push(ch);
        trailing_delimiter = false;
        index += 1;
    }

    cells.push(current.trim().to_string());
    if chars.first() == Some(&'|') && !cells.is_empty() {
        cells.remove(0);
    }
    if trailing_delimiter && !cells.is_empty() {
        cells.pop();
    }
    if cells.is_empty() {
        vec![String::new()]
    } else {
        cells
    }
}

struct TableRender {
    lines: Vec<Line<'static>>,
    copy_column: Option<usize>,
}

fn render_table(
    header: &[String],
    body: &[Vec<String>],
    alignments: &[CellAlignment],
    width: usize,
    dim: bool,
) -> TableRender {
    let width = width.max(1);
    let cols = header
        .len()
        .max(alignments.len())
        .max(body.iter().map(Vec::len).max().unwrap_or(0))
        .max(1);
    // One outer space on each side and two spaces between adjacent columns.
    let overhead = cols.saturating_mul(2);
    let available = width.saturating_sub(overhead);

    // With too little room for even one character per column, a grid would
    // either clip text or produce meaningless one-character columns.
    if available < cols {
        return render_stacked_table(header, body, alignments, width, dim);
    }

    let min_width = if available >= cols.saturating_mul(6) {
        6
    } else if available >= cols.saturating_mul(4) {
        4
    } else if available >= cols.saturating_mul(2) {
        2
    } else {
        1
    };
    let natural = (0..cols)
        .map(|col| {
            let head = header.get(col).map(String::as_str).unwrap_or("");
            body.iter()
                .map(|row| row.get(col).map(String::as_str).unwrap_or(""))
                .fold(cell_display_width(head), |max, cell| {
                    max.max(cell_display_width(cell))
                })
        })
        .collect::<Vec<_>>();
    let widths = allocate_column_widths(&natural, available, min_width);
    let mut out = Vec::new();
    let border_style = Style::default().fg(TABLE_BORDER);
    let strong_border_style = Style::default().fg(TABLE_STRONG_BORDER);

    let (top, copy_column) = table_top_rule(&widths, width, strong_border_style);
    out.push(top);

    let header_style = Style::default().fg(TABLE_HEADER_FG).bold();
    out.extend(render_table_row(
        header,
        cols,
        &widths,
        alignments,
        header_style,
    ));
    out.push(table_rule(&widths, true, strong_border_style));

    let mut body_style = Style::default().fg(TABLE_BODY_FG);
    if dim {
        body_style = body_style.italic();
    }
    for (index, row) in body.iter().enumerate() {
        if index > 0 {
            out.push(table_rule(&widths, false, border_style));
        }
        out.extend(render_table_row(row, cols, &widths, alignments, body_style));
    }

    out.push(table_rule(&widths, true, strong_border_style));
    TableRender {
        lines: out,
        copy_column,
    }
}

fn cell_display_width(cell: &str) -> usize {
    parse_inline_spans(cell, Style::default())
        .iter()
        .map(|span| UnicodeWidthStr::width(span.content.as_ref()))
        .sum()
}

/// Apportions exactly `available` content columns, giving more room to columns
/// with more text while preserving a readable minimum for narrow terminals.
fn allocate_column_widths(natural: &[usize], available: usize, min_width: usize) -> Vec<usize> {
    let cols = natural.len().max(1);
    let min_width = min_width.max(1);
    let mut widths = vec![0usize; cols];
    let mut active = (0..cols).collect::<Vec<_>>();
    let mut budget = available;

    while !active.is_empty() {
        let total_weight = active
            .iter()
            .map(|index| natural[*index].max(min_width) as u128)
            .sum::<u128>();
        let too_small = active
            .iter()
            .filter(|index| {
                let weight = natural[**index].max(min_width) as u128;
                let share = budget as u128 * weight / total_weight;
                share < min_width as u128
            })
            .copied()
            .collect::<Vec<_>>();

        if too_small.is_empty() {
            let mut assigned = 0usize;
            let mut remainders = Vec::new();
            for index in &active {
                let weight = natural[*index].max(min_width) as u128;
                let numerator = budget as u128 * weight;
                let share = numerator / total_weight;
                widths[*index] = share as usize;
                assigned += widths[*index];
                remainders.push((numerator % total_weight, *index));
            }

            let mut leftover = budget.saturating_sub(assigned);
            remainders.sort_by(|(a, _), (b, _)| b.cmp(a));
            for (_, index) in remainders {
                if leftover == 0 {
                    break;
                }
                widths[index] += 1;
                leftover -= 1;
            }
            let mut index = 0;
            while leftover > 0 {
                widths[index % cols] += 1;
                index += 1;
                leftover -= 1;
            }
            budget = 0;
            break;
        }

        for index in &too_small {
            widths[*index] = min_width;
            budget = budget.saturating_sub(min_width);
        }
        active.retain(|index| !too_small.contains(index));
    }

    let mut index = 0;
    while budget > 0 {
        widths[index % cols] += 1;
        index += 1;
        budget -= 1;
    }
    widths
}

fn table_rule_text(widths: &[usize], heavy: bool) -> String {
    let fill = if heavy { '━' } else { '─' };
    let mut text = String::from(" ");
    for (index, width) in widths.iter().enumerate() {
        text.extend(std::iter::repeat_n(fill, *width));
        if index + 1 < widths.len() {
            text.push_str("  ");
        }
    }
    text.push(' ');
    text
}

fn table_rule(widths: &[usize], heavy: bool, style: Style) -> Line<'static> {
    Line::from(Span::styled(table_rule_text(widths, heavy), style))
}

fn table_top_rule(widths: &[usize], width: usize, style: Style) -> (Line<'static>, Option<usize>) {
    if width < COPY_LABEL_WIDTH + COPY_RIGHT_MARGIN + 4 {
        return (table_rule(widths, true, style), None);
    }

    let copy_column = width - COPY_LABEL_WIDTH - COPY_RIGHT_MARGIN;
    let chars = table_rule_text(widths, true).chars().collect::<Vec<_>>();
    let prefix = chars[..copy_column].iter().collect::<String>();
    let suffix = chars[copy_column + COPY_LABEL_WIDTH..]
        .iter()
        .collect::<String>();
    let line = Line::from(vec![
        Span::styled(prefix, style),
        copy_button_span(None),
        Span::styled(suffix, style),
    ]);
    (line, Some(copy_column))
}

fn render_table_row(
    row: &[String],
    cols: usize,
    widths: &[usize],
    alignments: &[CellAlignment],
    base: Style,
) -> Vec<Line<'static>> {
    let wrapped = (0..cols)
        .map(|col| {
            let cell = row.get(col).map(String::as_str).unwrap_or("");
            wrap_cell(cell, widths[col], base)
        })
        .collect::<Vec<_>>();
    let height = wrapped.iter().map(|lines| lines.len()).max().unwrap_or(1);
    let mut out = Vec::with_capacity(height);

    for line_index in 0..height {
        let mut spans = vec![Span::styled(" ", base)];
        for col in 0..cols {
            let cell_lines = &wrapped[col];
            let extra = height.saturating_sub(cell_lines.len());
            let top_padding = extra / 2;
            let content_index = line_index
                .checked_sub(top_padding)
                .filter(|index| *index < cell_lines.len());
            let cell_line = content_index
                .map(|index| cell_lines[index].as_slice())
                .unwrap_or(&[]);
            let used = styled_line_width(cell_line);
            let padding = widths[col].saturating_sub(used);
            let alignment = alignments.get(col).copied().unwrap_or(CellAlignment::Left);
            let (left_padding, right_padding) = match alignment {
                CellAlignment::Left => (0, padding),
                CellAlignment::Right => (padding, 0),
                CellAlignment::Center => (padding / 2, padding - padding / 2),
            };

            if left_padding > 0 {
                spans.push(Span::styled(" ".repeat(left_padding), base));
            }
            spans.extend(chars_to_spans(cell_line));
            if right_padding > 0 {
                spans.push(Span::styled(" ".repeat(right_padding), base));
            }
            if col + 1 < cols {
                spans.push(Span::styled("  ", base));
            }
        }
        spans.push(Span::styled(" ", base));
        out.push(Line::from(spans));
    }
    out
}

#[derive(Clone, Copy)]
struct StyledChar {
    ch: char,
    style: Style,
    width: usize,
    /// Link id into the render's URL table, when this char is part of a link.
    link: Option<u32>,
}

fn styled_chars_from_spans(spans: &[Span<'static>]) -> Vec<StyledChar> {
    let mut chars = Vec::new();
    for span in spans {
        for ch in span.content.chars() {
            let ch = if ch == '\t' { ' ' } else { ch };
            chars.push(StyledChar {
                ch,
                style: span.style,
                width: UnicodeWidthChar::width(ch).unwrap_or(0),
                link: None,
            });
        }
    }
    chars
}

fn wrap_spans(spans: &[Span<'static>], width: usize) -> Vec<Vec<StyledChar>> {
    wrap_styled_chars(&styled_chars_from_spans(spans), width)
}

fn wrap_cell(cell: &str, width: usize, base: Style) -> Vec<Vec<StyledChar>> {
    wrap_spans(&parse_inline_spans(cell, base), width)
}

fn wrap_styled_chars(chars: &[StyledChar], width: usize) -> Vec<Vec<StyledChar>> {
    wrap_styled_chars_tracked(chars, width)
        .into_iter()
        .map(|line| line.chars)
        .collect()
}

/// A wrapped fragment plus how it rejoins the next fragment when copying.
struct TrackedLine {
    chars: Vec<StyledChar>,
    join: LineJoin,
}

fn wrap_styled_chars_tracked(chars: &[StyledChar], width: usize) -> Vec<TrackedLine> {
    let width = width.max(1);
    if chars.is_empty() {
        return vec![TrackedLine {
            chars: Vec::new(),
            join: LineJoin::Hard,
        }];
    }

    let mut lines = Vec::new();
    let mut start = 0usize;
    while start < chars.len() {
        let mut end = start;
        let mut used = 0usize;
        while end < chars.len() {
            let char_width = chars[end].width;
            if used + char_width > width {
                break;
            }
            used += char_width;
            end += 1;
        }

        if end == chars.len() {
            let mut line = chars[start..].to_vec();
            trim_trailing_whitespace(&mut line);
            if !line.is_empty() || lines.is_empty() {
                lines.push(TrackedLine {
                    chars: line,
                    join: LineJoin::Hard,
                });
            }
            break;
        }

        if end == start {
            // A single wide character can exceed a one-column cell. Emit it
            // rather than looping forever or silently dropping it.
            lines.push(TrackedLine {
                chars: chars[start..=start].to_vec(),
                join: LineJoin::SoftGlue,
            });
            start += 1;
            continue;
        }

        // If the next character is the space between words, include that
        // position as a break opportunity so an exactly-full line can use it.
        let scan_end = end.min(chars.len().saturating_sub(1));
        let break_at = (start + 1..=scan_end)
            .rev()
            .find(|index| chars[*index].ch.is_whitespace());

        if let Some(position) = break_at {
            let mut line = chars[start..position].to_vec();
            trim_trailing_whitespace(&mut line);
            if !line.is_empty() {
                // The whitespace at `position` is consumed by the wrap; restore
                // it as a single space when reconstructing the logical line.
                lines.push(TrackedLine {
                    chars: line,
                    join: LineJoin::SoftSpace,
                });
            }
            start = position;
        } else {
            let mut line = chars[start..end].to_vec();
            trim_trailing_whitespace(&mut line);
            lines.push(TrackedLine {
                chars: line,
                join: LineJoin::SoftGlue,
            });
            start = end;
        }

        while start < chars.len() && chars[start].ch.is_whitespace() {
            start += 1;
        }
    }

    if lines.is_empty() {
        lines.push(TrackedLine {
            chars: Vec::new(),
            join: LineJoin::Hard,
        });
    }
    lines
}

fn trim_trailing_whitespace(line: &mut Vec<StyledChar>) {
    while line.last().is_some_and(|ch| ch.ch.is_whitespace()) {
        line.pop();
    }
}

fn styled_line_width(line: &[StyledChar]) -> usize {
    line.iter().map(|ch| ch.width).sum()
}

fn chars_to_spans(chars: &[StyledChar]) -> Vec<Span<'static>> {
    let mut spans: Vec<Span<'static>> = Vec::new();
    for styled in chars {
        if let Some(last) = spans.last_mut() {
            if last.style == styled.style {
                last.content.to_mut().push(styled.ch);
                continue;
            }
        }
        spans.push(Span::styled(styled.ch.to_string(), styled.style));
    }
    spans
}

fn render_stacked_table(
    header: &[String],
    body: &[Vec<String>],
    _alignments: &[CellAlignment],
    width: usize,
    dim: bool,
) -> TableRender {
    let width = width.max(1);
    let label_style = Style::default().fg(TABLE_HEADER_FG).bold();
    let mut value_style = Style::default().fg(TABLE_BODY_FG);
    if dim {
        value_style = value_style.italic();
    }
    let value_width = width.saturating_sub(2).max(1);
    let cols = header
        .len()
        .max(body.iter().map(Vec::len).max().unwrap_or(0))
        .max(1);
    let mut out = Vec::new();
    let copy_column = (width >= COPY_LABEL_WIDTH).then_some(width - COPY_LABEL_WIDTH);
    if let Some(column) = copy_column {
        out.push(Line::from(vec![
            Span::styled(" ".repeat(column), Style::default()),
            copy_button_span(None),
        ]));
    }

    let rows = if body.is_empty() {
        vec![Vec::<String>::new()]
    } else {
        body.to_vec()
    };
    for (row_index, row) in rows.iter().enumerate() {
        if row_index > 0 {
            out.push(Line::from(""));
        }
        for col in 0..cols {
            let label = header.get(col).map(String::as_str).unwrap_or("");
            if !label.is_empty() {
                let label = format!("{label}:");
                for line in wrap_cell(&label, width, label_style) {
                    out.push(Line::from(chars_to_spans(&line)));
                }
            }
            let value = row.get(col).map(String::as_str).unwrap_or("");
            for line in wrap_cell(value, value_width, value_style) {
                let mut spans = vec![Span::styled("  ", value_style)];
                spans.extend(chars_to_spans(&line));
                out.push(Line::from(spans));
            }
        }
    }
    TableRender {
        lines: out,
        copy_column,
    }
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

/// Renders one markdown source line into terminal rows wrapped at width.
///
/// The transcript line model treats every returned Line as one terminal row
/// (scrolling, selection and copy-target mapping index these lines), so wrapping
/// with East-Asian width awareness happens here. The transcript Paragraph is
/// rendered without Wrap and would otherwise clip long CJK lines at the edge.
fn render_inline_lines(
    line: &str,
    width: usize,
    dim: bool,
) -> (Vec<Line<'static>>, Vec<LineJoin>, Vec<LinkTarget>) {
    let width = width.max(1);
    let trimmed = line.trim_start();
    let hashes = trimmed.chars().take_while(|ch| *ch == '#').count();
    let is_heading =
        (1..=6).contains(&hashes) && trimmed.chars().nth(hashes).is_some_and(|ch| ch == ' ');

    let mut urls = Vec::new();
    let tracked = if is_heading {
        let content = &trimmed[hashes + 1..];
        let heading_fg = if hashes <= 2 {
            HEADING_MAJOR_FG
        } else {
            HEADING_MINOR_FG
        };
        let mut chars = parse_inline_chars(content, Style::default().fg(heading_fg), &mut urls);
        for styled in &mut chars {
            // Mirror heading_spans' retuning on the character stream.
            if styled.style.fg == Some(heading_fg)
                && styled.style.add_modifier.contains(Modifier::BOLD)
            {
                styled.style.fg = Some(HEADING_EMPHASIS_FG);
            } else if styled.style.fg == Some(INLINE_CODE_FG) {
                styled.style.bg = Some(HEADING_CODE_BG);
            }
            styled.style = styled.style.add_modifier(Modifier::BOLD);
        }
        wrap_styled_chars_tracked(&chars, width)
    } else {
        let base = if dim {
            Style::default().italic()
        } else {
            Style::default()
        };
        let chars = parse_inline_chars(line, base, &mut urls);
        wrap_styled_chars_tracked(&chars, width)
    };
    let joins = tracked.iter().map(|line| line.join).collect();
    let links = link_targets_from_tracked(&tracked, &urls);
    let lines = tracked
        .into_iter()
        .map(|line| Line::from(chars_to_spans(&line.chars)))
        .collect();
    (lines, joins, links)
}

fn parse_inline_spans(input: &str, base: Style) -> Vec<Span<'static>> {
    let chars = parse_inline_chars(input, base, &mut Vec::new());
    chars_to_spans(&chars)
}

/// Parses inline Markdown into styled characters. Link label characters are
/// tagged with an id into `links` so the wrapping/layout pass can compute the
/// clickable rectangle after reflow.
fn parse_inline_chars(input: &str, base: Style, links: &mut Vec<String>) -> Vec<StyledChar> {
    let chars = input.chars().collect::<Vec<_>>();
    let mut out = Vec::new();
    let mut index = 0usize;

    while index < chars.len() {
        let ch = chars[index];
        if ch == '\\' && index + 1 < chars.len() && is_inline_escape(chars[index + 1]) {
            emit_text(&mut out, &chars[index + 1].to_string(), base, None);
            index += 2;
            continue;
        }

        if ch == '[' {
            if let Some((label, url, next)) = parse_link_at(&chars, index) {
                let id = u32::try_from(links.len()).unwrap_or(u32::MAX);
                links.push(url);
                let mut label_chars = parse_inline_chars(&label, link_style(base), &mut Vec::new());
                for styled in &mut label_chars {
                    styled.link = Some(id);
                    // Guarantee the hyperlink look even over nested bold/code.
                    styled.style = styled.style.fg(LINK_FG).add_modifier(Modifier::UNDERLINED);
                }
                out.extend(label_chars);
                index = next;
                continue;
            }
        }

        if let Some((url, next)) = parse_bare_url_at(&chars, index) {
            let id = u32::try_from(links.len()).unwrap_or(u32::MAX);
            links.push(url.clone());
            emit_text(&mut out, &url, link_style(base), Some(id));
            index = next;
            continue;
        }

        if ch == '`' {
            let run = chars[index..]
                .iter()
                .take_while(|next| **next == '`')
                .count();
            if let Some(close) = find_code_close(&chars, index + run, run) {
                let code = chars[index + run..close]
                    .iter()
                    .collect::<String>()
                    .replace('\n', " ");
                emit_text(
                    &mut out,
                    &normalize_code_span(code),
                    inline_code_style(),
                    None,
                );
                index = close + run;
                continue;
            }
            emit_text(
                &mut out,
                &std::iter::repeat_n('`', run).collect::<String>(),
                base,
                None,
            );
            index += run;
            continue;
        }

        if (ch == '*' || ch == '_') && index + 1 < chars.len() && chars[index + 1] == ch {
            if let Some(close) = find_matching_marker(&chars, index + 2, ch, 2) {
                let text = chars[index + 2..close].iter().collect::<String>();
                if !text.is_empty() {
                    emit_text(&mut out, &text, base.add_modifier(Modifier::BOLD), None);
                    index = close + 2;
                    continue;
                }
            }
        }

        if ch == '~' && index + 1 < chars.len() && chars[index + 1] == '~' {
            if let Some(close) = find_matching_marker(&chars, index + 2, '~', 2) {
                let text = chars[index + 2..close].iter().collect::<String>();
                if !text.is_empty() {
                    emit_text(
                        &mut out,
                        &text,
                        base.add_modifier(Modifier::CROSSED_OUT),
                        None,
                    );
                    index = close + 2;
                    continue;
                }
            }
        }

        if ch == '*' || ch == '_' {
            if let Some(close) = find_matching_marker(&chars, index + 1, ch, 1) {
                let text = chars[index + 1..close].iter().collect::<String>();
                if !text.is_empty() {
                    emit_text(&mut out, &text, base.add_modifier(Modifier::ITALIC), None);
                    index = close + 1;
                    continue;
                }
            }
        }

        out.push(StyledChar {
            ch,
            style: base,
            width: UnicodeWidthChar::width(ch).unwrap_or(0),
            link: None,
        });
        index += 1;
    }

    out
}

fn emit_text(out: &mut Vec<StyledChar>, text: &str, style: Style, link: Option<u32>) {
    for ch in text.chars() {
        out.push(StyledChar {
            ch,
            style,
            width: UnicodeWidthChar::width(ch).unwrap_or(0),
            link,
        });
    }
}

fn link_style(base: Style) -> Style {
    base.fg(LINK_FG).add_modifier(Modifier::UNDERLINED)
}

/// Parses an inline link starting at `[`. Returns `(label, url, next_char_index)`.
fn parse_link_at(chars: &[char], start: usize) -> Option<(String, String, usize)> {
    debug_assert_eq!(chars[start], '[');
    let mut depth = 1usize;
    let mut index = start + 1;
    while index < chars.len() {
        if chars[index] == '\\' {
            index += 2;
            continue;
        }
        match chars[index] {
            '[' => depth += 1,
            ']' => {
                depth -= 1;
                if depth == 0 {
                    break;
                }
            }
            _ => {}
        }
        index += 1;
    }
    if depth != 0 || index >= chars.len() {
        return None;
    }
    let label_end = index;
    let paren = index + 1;
    if paren >= chars.len() || chars[paren] != '(' {
        return None;
    }
    let mut depth = 1usize;
    let mut close = paren + 1;
    while close < chars.len() && depth > 0 {
        if chars[close] == '\\' {
            close += 2;
            continue;
        }
        match chars[close] {
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    break;
                }
            }
            _ => {}
        }
        close += 1;
    }
    if depth != 0 || close >= chars.len() {
        return None;
    }
    let inner: String = chars[paren + 1..close].iter().collect();
    let destination = split_link_destination(&inner);
    let url = destination
        .trim()
        .strip_prefix('<')
        .and_then(|rest| rest.strip_suffix('>'))
        .unwrap_or(destination.trim())
        .to_string();
    if url.is_empty() {
        return None;
    }
    let label: String = chars[start + 1..label_end].iter().collect();
    Some((label, url, close + 1))
}

/// Splits `destination` from an optional ` "title"`/` 'title'` suffix.
fn split_link_destination(inner: &str) -> &str {
    let trimmed = inner.trim();
    if let Some(rest) = trimmed.strip_prefix('<') {
        if let Some(end) = rest.find('>') {
            return &rest[..end];
        }
    }
    match trimmed.find(char::is_whitespace) {
        Some(pos) => &trimmed[..pos],
        None => trimmed,
    }
}

/// Detects a bare `http://`/`https://` URL starting at `start`. Returns the
/// trimmed URL and the index just past it. Trailing sentence punctuation and
/// unmatched closing brackets are removed.
fn parse_bare_url_at(chars: &[char], start: usize) -> Option<(String, usize)> {
    let rest: String = chars[start..].iter().collect();
    let scheme = if rest.starts_with("https://") {
        "https://"
    } else if rest.starts_with("http://") {
        "http://"
    } else {
        return None;
    };
    let mut end = chars.len();
    let mut i = start + scheme.len();
    while i < chars.len() {
        let ch = chars[i];
        if ch.is_whitespace() || ch.is_control() {
            end = i;
            break;
        }
        i += 1;
    }
    let mut url: String = chars[start..end].iter().collect();
    // Trim trailing punctuation that is unlikely to be part of the URL.
    while let Some(last) = url.chars().next_back() {
        if matches!(
            last,
            '.' | ',' | ';' | ':' | '!' | '?' | '。' | '，' | '；' | '：' | '！' | '？'
        ) {
            url.pop();
        } else if last == ')' || last == ']' || last == '}' {
            let open = match last {
                ')' => '(',
                ']' => '[',
                _ => '{',
            };
            let opens = url.chars().filter(|c| *c == open).count();
            let closes = url.chars().filter(|c| *c == last).count();
            if closes > opens {
                url.pop();
            } else {
                break;
            }
        } else {
            break;
        }
    }
    if url.len() <= scheme.len() {
        return None;
    }
    let next = start + url.chars().count();
    Some((url, next))
}

/// Collects clickable link runs from wrapped visual lines.
fn link_targets_from_tracked(lines: &[TrackedLine], urls: &[String]) -> Vec<LinkTarget> {
    let mut targets = Vec::new();
    for (line, tracked) in lines.iter().enumerate() {
        let mut column = 0usize;
        let mut run_id: Option<u32> = None;
        let mut run_start = 0usize;
        let mut run_width = 0usize;
        let flush = |targets: &mut Vec<LinkTarget>,
                     run_id: Option<u32>,
                     start: usize,
                     width: usize,
                     line: usize,
                     urls: &[String]| {
            if let Some(id) = run_id {
                if let Some(url) = urls.get(id as usize) {
                    targets.push(LinkTarget {
                        line,
                        column: start,
                        width,
                        url: url.clone(),
                    });
                }
            }
        };
        for ch in &tracked.chars {
            if let Some(id) = ch.link {
                if run_id == Some(id) {
                    run_width += ch.width;
                } else {
                    flush(&mut targets, run_id, run_start, run_width, line, urls);
                    run_id = Some(id);
                    run_start = column;
                    run_width = ch.width;
                }
            } else {
                flush(&mut targets, run_id, run_start, run_width, line, urls);
                run_id = None;
                run_width = 0;
            }
            column += ch.width;
        }
        flush(&mut targets, run_id, run_start, run_width, line, urls);
    }
    targets
}

fn inline_code_style() -> Style {
    Style::default().fg(INLINE_CODE_FG).bold()
}

fn is_inline_escape(ch: char) -> bool {
    matches!(
        ch,
        '\\' | '`'
            | '*'
            | '_'
            | '{'
            | '}'
            | '['
            | ']'
            | '('
            | ')'
            | '#'
            | '+'
            | '-'
            | '.'
            | '!'
            | '|'
            | '~'
            | '>'
    )
}

fn find_code_close(chars: &[char], start: usize, run: usize) -> Option<usize> {
    let mut index = start;
    while index < chars.len() {
        if chars[index] != '`' {
            index += 1;
            continue;
        }
        let current = chars[index..].iter().take_while(|ch| **ch == '`').count();
        if current == run {
            return Some(index);
        }
        index += current;
    }
    None
}

fn find_matching_marker(chars: &[char], start: usize, marker: char, run: usize) -> Option<usize> {
    let mut index = start;
    while index + run <= chars.len() {
        if chars[index] == '\\' {
            index += 2;
            continue;
        }
        if chars[index] == marker && chars[index..index + run].iter().all(|ch| *ch == marker) {
            return Some(index);
        }
        index += 1;
    }
    None
}

fn normalize_code_span(code: String) -> String {
    let all_spaces = code.chars().all(char::is_whitespace);
    if code.chars().count() > 1 && !all_spaces && code.starts_with(' ') && code.ends_with(' ') {
        code[1..code.len() - 1].to_string()
    } else {
        code
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line_text(line: &Line<'static>) -> String {
        line.spans
            .iter()
            .map(|span| span.content.as_ref())
            .collect::<String>()
    }

    fn line_width(line: &Line<'static>) -> usize {
        UnicodeWidthStr::width(line_text(line).as_str())
    }

    #[test]
    fn long_cjk_paragraph_wraps_at_display_width_without_losing_text() {
        let paragraph = "优点：架构边界执行得非常严格（契约/内核/协议零依赖 + 插件只依赖 contracts，且有自动化检查）；事件溯源与崩溃恢复是真实的工程核心而非口号，有 SIGKILL 级验收；测试密度高（681 用例）且 testkit/conformance 完备。";
        let width = 48;
        let rendered = render(paragraph, width, false);

        assert!(
            rendered.len() > 1,
            "long CJK paragraph should wrap into multiple rows"
        );
        for line in &rendered {
            assert!(
                line_width(line) <= width,
                "line exceeds {width} columns: {}",
                line_text(line)
            );
        }

        // A break at a space consumes that break space; compare the compact
        // non-whitespace character stream instead.
        let joined: String = rendered.iter().map(line_text).collect();
        let compact = |value: &str| {
            value
                .chars()
                .filter(|ch| !ch.is_whitespace())
                .collect::<String>()
        };
        assert_eq!(compact(&joined), compact(paragraph));
        for fragment in [
            "优点",
            "架构边界",
            "contracts",
            "SIGKILL",
            "681",
            "testkit/conformance",
            "完备",
        ] {
            assert!(
                joined.contains(fragment),
                "missing {fragment:?} in wrapped text: {joined}"
            );
        }
    }

    #[test]
    fn wrapped_cjk_paragraph_preserves_inline_styles() {
        let markdown = format!("**{}** tail", "思".repeat(80));
        let width = 30;
        let rendered = render(&markdown, width, false);

        assert!(rendered.len() > 1, "bold CJK paragraph should wrap");
        for line in &rendered {
            assert!(line_width(line) <= width, "line exceeds {width} columns");
        }
        let bold_chars = rendered
            .iter()
            .flat_map(|line| line.spans.iter())
            .filter(|span| span.style.add_modifier.contains(Modifier::BOLD))
            .map(|span| span.content.chars().count())
            .sum::<usize>();
        assert_eq!(
            bold_chars, 80,
            "all bold CJK characters must survive wrapping"
        );
    }

    #[test]
    fn inline_link_is_styled_and_emits_target() {
        let rendered =
            render_with_copies("See [the docs](https://example.com/docs) now", 80, false);
        let text: String = rendered
            .lines
            .iter()
            .flat_map(|line| line.spans.iter())
            .map(|span| span.content.as_ref())
            .collect();
        assert!(text.contains("the docs"));
        assert!(!text.contains("](https://"));
        let hyperlink = rendered
            .lines
            .iter()
            .flat_map(|line| line.spans.iter())
            .any(|span| {
                span.style.add_modifier.contains(Modifier::UNDERLINED)
                    && span.style.fg == Some(LINK_FG)
            });
        assert!(hyperlink, "link must use the hyperlink style");
        assert_eq!(rendered.links.len(), 1);
        let link = &rendered.links[0];
        assert_eq!(link.url, "https://example.com/docs");
        assert_eq!(link.line, 0);
        assert_eq!(link.column, 4, "4 cells for 'See '");
        assert_eq!(link.width, 8, "'the docs' is 8 cells");
    }

    #[test]
    fn wrapped_link_emits_one_target_per_visual_line() {
        let label = "a".repeat(20);
        let markdown = format!("[{label}](https://example.com)");
        let rendered = render_with_copies(&markdown, 10, false);
        assert!(rendered.links.len() >= 2, "link should wrap into targets");
        let total_width: usize = rendered.links.iter().map(|link| link.width).sum();
        assert_eq!(total_width, 20);
        assert!(rendered
            .links
            .iter()
            .all(|link| link.url == "https://example.com"));
        for link in &rendered.links {
            assert!(link.width <= 10);
        }
    }

    #[test]
    fn bare_url_is_autolinked_and_strips_trailing_punctuation() {
        let rendered = render_with_copies("visit https://example.com/a, then go.", 80, false);
        let urls: Vec<&str> = rendered.links.iter().map(|l| l.url.as_str()).collect();
        assert!(urls.contains(&"https://example.com/a"), "{urls:?}");
        // The comma must not be part of the URL.
        let first = rendered
            .links
            .iter()
            .find(|link| link.url.contains("/a"))
            .unwrap();
        assert!(!first.url.ends_with(','));
    }

    #[test]
    fn link_destination_strips_title_and_keeps_nested_parens() {
        let titled = render_with_copies("[x](https://example.com/a \"Title\")", 80, false);
        assert_eq!(titled.links[0].url, "https://example.com/a");
        let nested = render_with_copies("[x](https://example.com/a_(b))", 80, false);
        assert_eq!(nested.links[0].url, "https://example.com/a_(b)");
        let angle = render_with_copies("[x](<https://example.com/a b>)", 80, false);
        assert_eq!(angle.links[0].url, "https://example.com/a b");
    }

    #[test]
    fn heading_palette_separates_nested_bold_and_code() {
        let backtick = char::from(96);
        let markdown = format!("## Title with **bold** and {backtick}code{backtick}");
        let rendered = render(&markdown, 80, false);
        let spans: Vec<&Span<'static>> =
            rendered.iter().flat_map(|line| line.spans.iter()).collect();

        let plain = spans
            .iter()
            .find(|span| span.content.contains("Title with"))
            .expect("plain heading span");
        assert_eq!(plain.style.fg, Some(HEADING_MAJOR_FG));
        assert!(plain.style.add_modifier.contains(Modifier::BOLD));

        let bold = spans
            .iter()
            .find(|span| span.content.as_ref() == "bold")
            .expect("nested bold span");
        assert_eq!(bold.style.fg, Some(HEADING_EMPHASIS_FG));
        assert!(bold.style.add_modifier.contains(Modifier::BOLD));

        let code = spans
            .iter()
            .find(|span| span.content.as_ref() == "code")
            .expect("heading code span");
        assert_eq!(code.style.fg, Some(INLINE_CODE_FG));
        assert_eq!(code.style.bg, Some(HEADING_CODE_BG));

        let minor = render("### Minor heading", 80, false);
        let minor_span = minor
            .iter()
            .flat_map(|line| line.spans.iter())
            .find(|span| span.content.contains("Minor heading"))
            .expect("minor heading span");
        assert_eq!(minor_span.style.fg, Some(HEADING_MINOR_FG));
    }

    fn table_lines<'a>(rendered: &'a [Line<'static>]) -> Vec<&'a Line<'static>> {
        rendered
            .iter()
            .take_while(|line| !line_text(line).is_empty())
            .collect()
    }

    #[test]
    fn table_fills_width_and_wraps_long_cells_without_losing_words() {
        let markdown = [
            "| Name | Description |",
            "| :--- | ---: |",
            "| alpha | one two three four five six seven eight nine ten eleven twelve |",
            "| beta | short |",
        ]
        .join("\n");
        let width = 64;
        let rendered = render(&markdown, width, false);
        let table = table_lines(&rendered);

        assert!(table.len() > 6, "long description should wrap into rows");
        for line in &table {
            assert_eq!(line_width(line), width, "line: {}", line_text(line));
        }

        let all_text = table
            .iter()
            .map(|line| line_text(line))
            .collect::<Vec<_>>()
            .join("\n");
        for word in [
            "Name",
            "Description",
            "alpha",
            "beta",
            "one",
            "two",
            "three",
            "four",
            "five",
            "six",
            "seven",
            "eight",
            "nine",
            "ten",
            "eleven",
            "twelve",
            "short",
        ] {
            assert!(all_text.contains(word), "missing {word:?} in:\n{all_text}");
        }

        let header = table
            .iter()
            .find(|line| line_text(line).contains("Name"))
            .expect("header row");
        let header_span = header
            .spans
            .iter()
            .find(|span| span.content.contains("Name"))
            .expect("header text span");
        assert!(header_span.style.add_modifier.contains(Modifier::BOLD));
        assert_eq!(header_span.style.bg, None);
        assert_eq!(header_span.style.fg, Some(TABLE_HEADER_FG));
    }

    #[test]
    fn table_keeps_pipes_inside_inline_code_and_escaped_pipes() {
        let markdown = [
            "| Command | Description |",
            "| --- | --- |",
            "| `a|b` | code pipe |",
            "| a\\|b | escaped pipe |",
        ]
        .join("\n");
        let rendered = render(&markdown, 60, false);
        let table = table_lines(&rendered);
        assert!(
            table
                .iter()
                .filter(|line| line_text(line).contains("a|b"))
                .count()
                >= 2
        );
        for line in table {
            let text = line_text(line);
            assert!(
                !text.contains(['│', '┌', '┬', '┐', '├', '┼', '┤', '└', '┴', '┘']),
                "unexpected vertical/corner border: {text}"
            );
            assert_eq!(line_width(line), 60);
        }
    }

    #[test]
    fn table_rules_are_segmented_and_key_rules_are_heavy() {
        let markdown = [
            "| A | B |",
            "| --- | --- |",
            "| one | two |",
            "| three | four |",
        ]
        .join("\n");
        let rendered = render(&markdown, 60, false);
        let table = table_lines(&rendered);

        assert_eq!(table.len(), 7);
        let top = line_text(table[0]);
        assert!(top.contains('━'));
        assert!(top.contains("  "), "columns should have rule gaps: {top}");
        assert!(line_text(table[2]).contains('━'));
        let between_rows = line_text(table[4]);
        assert!(between_rows.contains('─'));
        assert!(!between_rows.contains('━'));
        assert!(line_text(table[6]).contains('━'));
    }

    #[test]
    fn dim_markdown_preserves_muted_color_variation() {
        let rendered = render_with_copies(
            "# Heading\nplain text\n`code`\n```rust\nfn main() {}\n```",
            60,
            true,
        );
        let mut rgb_colors = Vec::new();
        for line in &rendered.lines {
            for span in &line.spans {
                let Some(Color::Rgb(red, green, blue)) = span.style.fg else {
                    panic!("reasoning spans should all have an explicit muted RGB color");
                };
                rgb_colors.push((red, green, blue));
            }
        }
        rgb_colors.sort_unstable();
        rgb_colors.dedup();
        assert!(
            rgb_colors.len() > 2,
            "syntax and heading hues should survive: {rgb_colors:?}"
        );

        let heading = rendered
            .lines
            .iter()
            .flat_map(|line| line.spans.iter())
            .find(|span| span.content.as_ref() == "Heading")
            .expect("heading span");
        assert_ne!(heading.style.fg, Some(REASONING_DIM_FG));

        let Color::Rgb(red, green, blue) = dim_reasoning_color(Some(Color::Rgb(34, 211, 238)))
        else {
            unreachable!();
        };
        assert!(green > red + 30 && blue > red + 30);
    }

    #[test]
    fn common_fence_languages_use_rich_syntax_definitions() {
        let resources = resources();
        let cases = [
            ("ts", "const answer: number = 42;"),
            ("tsx", "export const View = () => <div />;"),
            ("js", "export const answer = 42;"),
            ("toml", "[server]\nport = 8080"),
            ("jsonc", "{ // comment\n \"ok\": true\n}"),
            ("sh", "pnpm test"),
            ("rs", "fn main() {}"),
            ("dockerfile", "FROM scratch"),
        ];
        for (language, code) in cases {
            let syntax = resolve_syntax(&resources.syntaxes, Some(language), code);
            assert_ne!(
                syntax.name, "Plain Text",
                "{language} should be highlighted"
            );
        }

        let plain = resolve_syntax(&resources.syntaxes, Some("text"), "const x = 1;");
        assert_eq!(plain.name, "Plain Text");

        let detected = resolve_syntax(
            &resources.syntaxes,
            None,
            "#!/usr/bin/env python3\nprint('ok')",
        );
        assert_ne!(detected.name, "Plain Text");
    }

    #[test]
    fn inline_code_supports_longer_delimiters_and_has_special_style() {
        let rendered = render("Use ``a ` b`` and `x`", 80, false);
        let line = &rendered[0];
        let code = line
            .spans
            .iter()
            .find(|span| span.content.as_ref() == "a ` b")
            .expect("multi-backtick code span");

        assert_eq!(code.style.fg, Some(INLINE_CODE_FG));
        assert_eq!(code.style.bg, None);
        assert!(code.style.add_modifier.contains(Modifier::BOLD));
        assert_eq!(line_text(line), "Use a ` b and x");

        let short = line
            .spans
            .iter()
            .find(|span| span.content.as_ref() == "x")
            .expect("single-backtick code span");
        assert_eq!(short.style.bg, None);
        assert!(short.style.add_modifier.contains(Modifier::BOLD));
    }

    #[test]
    fn table_vertically_centers_a_short_cell_beside_wrapped_text() {
        let row = vec!["short".to_string(), "one two three four".to_string()];
        let lines = render_table_row(
            &row,
            2,
            &[10, 5],
            &[CellAlignment::Left, CellAlignment::Left],
            Style::default(),
        );

        assert_eq!(lines.len(), 4);
        assert!(!line_text(&lines[0]).contains("short"));
        assert!(line_text(&lines[1]).contains("short"));
        assert!(!line_text(&lines[2]).contains("short"));
    }

    #[test]
    fn unclosed_backticks_remain_literal() {
        let rendered = render("Use `unclosed", 40, false);
        assert_eq!(line_text(&rendered[0]), "Use `unclosed");
    }

    #[test]
    fn code_block_has_full_width_background_and_bold_text() {
        let rendered = render("```rust\nfn main() {}\n```", 60, false);
        let code = rendered
            .iter()
            .find(|line| line_text(line).contains("fn main"))
            .expect("code line");

        assert!(code.spans.iter().any(|span| {
            span.style.bg == Some(CODE_BG) && span.style.add_modifier.contains(Modifier::BOLD)
        }));
        assert_eq!(line_width(code), 60);

        let top = &rendered[0];
        let bottom = rendered.last().expect("bottom divider");
        assert_eq!(top.spans[0].style.fg, bottom.spans[0].style.fg);
        assert_eq!(bottom.spans[0].style.bg, Some(CODE_BG));
    }

    #[test]
    fn copy_targets_capture_original_code_and_table_markdown() {
        let code_source = "```rust\nfn main() {}\n```";
        let rendered = render_with_copies(code_source, 60, false);
        assert_eq!(rendered.copies.len(), 1);
        let target = &rendered.copies[0];
        assert_eq!(target.line, 0);
        assert_eq!(target.source, code_source);
        let top = line_text(&rendered.lines[target.line]);
        let label = top
            .chars()
            .skip(target.column)
            .take(target.width)
            .collect::<String>();
        assert_eq!(label, "[copy]");

        let table_source = "| A | B |\n| --- | --- |\n| 1 | 2 |";
        let rendered = render_with_copies(table_source, 60, false);
        assert_eq!(rendered.copies.len(), 1);
        let target = &rendered.copies[0];
        assert_eq!(target.line, 0);
        assert_eq!(target.source, table_source);
        let top = line_text(&rendered.lines[target.line]);
        let label = top
            .chars()
            .skip(target.column)
            .take(target.width)
            .collect::<String>();
        assert_eq!(label, "[copy]");
    }

    #[test]
    fn copied_feedback_replaces_label_without_changing_rule_width() {
        let mut rendered = render_with_copies("```rs\nfn main() {}\n```", 60, false);
        let line_index = rendered.copies[0].line;
        let width_before = line_width(&rendered.lines[line_index]);

        show_copied_feedback(&mut rendered.lines[line_index]);

        let line = &rendered.lines[line_index];
        let text = line_text(line);
        assert!(text.contains(COPY_DONE_LABEL), "{text}");
        assert!(!text.contains("[copy]"));
        assert_eq!(line_width(line), width_before);
        let copied = line
            .spans
            .iter()
            .find(|span| span.content.as_ref() == COPY_DONE_LABEL)
            .expect("copied label span");
        assert_eq!(copied.style.fg, Some(COPY_DONE_FG));
    }

    #[test]
    fn styled_cell_wrapping_preserves_long_words() {
        let base = Style::default();
        let wrapped = wrap_cell("abcdefghij", 4, base);
        assert!(wrapped.iter().all(|line| styled_line_width(line) <= 4));
        let reconstructed = wrapped
            .iter()
            .flat_map(|line| line.iter().map(|ch| ch.ch))
            .collect::<String>();
        assert_eq!(reconstructed, "abcdefghij");

        let words = wrap_cell("one two three", 7, base);
        assert_eq!(
            words
                .iter()
                .map(|line| line.iter().map(|ch| ch.ch).collect::<String>())
                .collect::<Vec<_>>(),
            vec!["one two", "three"]
        );
    }

    #[test]
    fn table_wraps_cjk_cells_and_stays_exactly_aligned() {
        let markdown = [
            "| 名称 | 说明 |",
            "| --- | --- |",
            "| 项目 | 这是一段很长的中文表格内容需要按显示宽度换行 |",
        ]
        .join("\n");
        let width = 42;
        let rendered = render(&markdown, width, false);
        let table = table_lines(&rendered);

        assert!(table.len() >= 6);
        for line in table {
            assert_eq!(line_width(line), width, "line: {}", line_text(line));
        }
    }

    #[test]
    fn narrow_stacked_table_keeps_cells_beyond_header_count() {
        let markdown = ["| A | B |", "| --- | --- |", "| one | two | three |"].join("\n");
        let rendered = render(&markdown, 8, false);
        let text = rendered
            .iter()
            .map(line_text)
            .collect::<Vec<_>>()
            .join("\n");

        assert!(text.contains("A:"));
        assert!(text.contains("B:"));
        assert!(text.contains("one"));
        assert!(text.contains("two"));
        assert!(text.contains("three"));
    }

    #[test]
    fn column_allocation_uses_all_available_width_and_minimums() {
        let widths = allocate_column_widths(&[8, 40, 100], 73, 6);
        assert_eq!(widths.iter().sum::<usize>(), 73);
        assert!(widths.iter().all(|width| *width >= 6));
    }
}
