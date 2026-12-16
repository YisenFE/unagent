use ratatui::prelude::*;

const W: usize = 16;
const H: usize = 12;

fn palette_rgb(cell: char) -> (u8, u8, u8) {
    match cell {
        'B' => (56, 189, 248),
        'D' => (2, 132, 199),
        'K' => (12, 74, 110),
        'W' => (240, 249, 255),
        'P' => (15, 23, 42),
        'A' => (244, 114, 182),
        'Y' => (251, 191, 36),
        _ => (255, 255, 255),
    }
}

/// A sampled pixel grid: row-major `width * height` cells of optional RGB
/// (transparent cells are `None`). `height` must be even; each pair of rows is
/// composited into one terminal character with the half-block technique.
pub struct PixelGrid {
    pub width: usize,
    pub height: usize,
    pub pixels: Vec<Option<(u8, u8, u8)>>,
}

impl PixelGrid {
    fn pixel(&self, x: usize, y: usize) -> Option<(u8, u8, u8)> {
        self.pixels.get(y * self.width + x).copied().flatten()
    }
}

fn pixel_mascot(blink: bool, sparkle: bool) -> [[Option<char>; W]; H] {
    let mut grid = [[None; W]; H];
    let mut set = |x: usize, y: usize, cell: char| {
        if y < H && x < W {
            grid[y][x] = Some(cell);
        }
    };

    set(7, 0, if sparkle { 'Y' } else { 'A' });
    set(8, 0, if sparkle { 'Y' } else { 'A' });
    set(7, 1, 'K');
    set(8, 1, 'K');

    for y in 5..=7 {
        set(1, y, 'D');
        set(14, y, 'D');
    }
    for y in 3..=10 {
        for x in 2..=13 {
            set(x, y, 'B');
        }
    }
    for x in 3..=12 {
        set(x, 2, 'B');
        set(x, 11, 'D');
    }

    if blink {
        for x in 4..=6 {
            set(x, 6, 'K');
        }
        for x in 9..=11 {
            set(x, 6, 'K');
        }
    } else {
        for y in 5..=6 {
            for x in 4..=6 {
                set(x, y, 'W');
            }
            for x in 9..=11 {
                set(x, y, 'W');
            }
        }
        set(5, 5, 'P');
        set(5, 6, 'P');
        set(10, 5, 'P');
        set(10, 6, 'P');
    }

    set(3, 8, 'A');
    set(12, 8, 'A');
    for x in 6..=9 {
        set(x, 9, 'K');
    }
    grid
}

fn builtin_grid(blink: bool, sparkle: bool) -> PixelGrid {
    let chars = pixel_mascot(blink, sparkle);
    let mut pixels = Vec::with_capacity(W * H);
    for row in chars {
        for cell in row {
            pixels.push(cell.map(palette_rgb));
        }
    }
    PixelGrid {
        width: W,
        height: H,
        pixels,
    }
}

fn facts(model: Option<&str>, session_id: &str, cwd: &str) -> Vec<(String, Style)> {
    let session = if session_id.is_empty() {
        "new session"
    } else {
        session_id
    };
    vec![
        (
            "unAgent".to_string(),
            Style::default().bold().fg(Color::White),
        ),
        (
            "agentic terminal · / for commands".to_string(),
            Style::default().dim(),
        ),
        (
            format!("model   {}", model.unwrap_or("connecting…")),
            Style::default().cyan(),
        ),
        (format!("session {session}"), Style::default().dark_gray()),
        (format!("cwd     {cwd}"), Style::default().blue()),
        (
            "Ctrl-C twice exit · wheel/↑↓ scroll".to_string(),
            Style::default().dim(),
        ),
    ]
}

/// Render any pixel grid as the left-hand avatar column, with the startup
/// facts on the right. The built-in mascot and converted user avatars share
/// this exact half-block compositor.
pub fn lines_for_grid(
    grid: &PixelGrid,
    model: Option<&str>,
    session_id: &str,
    cwd: &str,
) -> Vec<Line<'static>> {
    let facts = facts(model, session_id, cwd);
    let char_rows = grid.height / 2;
    let row_count = char_rows.max(facts.len());

    (0..row_count)
        .map(|pair| {
            let top_y = pair * 2;
            let bottom_y = top_y + 1;
            let mut spans = Vec::new();
            for x in 0..grid.width {
                // Rows beyond the grid (taller fact list) are blank padding so
                // the fact column keeps its alignment.
                let top = if top_y < grid.height {
                    grid.pixel(x, top_y)
                } else {
                    None
                };
                let bottom = if bottom_y < grid.height {
                    grid.pixel(x, bottom_y)
                } else {
                    None
                };
                let fg = |rgb: (u8, u8, u8)| Color::Rgb(rgb.0, rgb.1, rgb.2);
                match (top, bottom) {
                    (None, None) => spans.push(Span::raw(" ")),
                    (Some(top), None) => {
                        spans.push(Span::styled("▀", Style::default().fg(fg(top))))
                    }
                    (None, Some(bottom)) => {
                        spans.push(Span::styled("▄", Style::default().fg(fg(bottom))))
                    }
                    (Some(top), Some(bottom)) if top == bottom => {
                        spans.push(Span::styled("█", Style::default().fg(fg(top))))
                    }
                    (Some(top), Some(bottom)) => spans.push(Span::styled(
                        "▀".to_string(),
                        Style::default().fg(fg(top)).bg(fg(bottom)),
                    )),
                }
            }
            spans.push(Span::raw("  "));
            if let Some((text, style)) = facts.get(pair) {
                spans.push(Span::styled(text.clone(), *style));
            }
            Line::from(spans)
        })
        .collect()
}

pub fn lines(frame: usize, model: Option<&str>, session_id: &str, cwd: &str) -> Vec<Line<'static>> {
    let blink = frame % 5 == 3;
    let sparkle = frame.is_multiple_of(2);
    let grid = builtin_grid(blink, sparkle);
    lines_for_grid(&grid, model, session_id, cwd)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_header_has_six_rows_and_facts() {
        let lines = lines(0, Some("m"), "sess", "/cwd");
        assert_eq!(lines.len(), 6);
        let joined: String = lines
            .iter()
            .map(|line| {
                line.spans
                    .iter()
                    .map(|span| span.content.as_ref())
                    .collect::<String>()
            })
            .collect::<Vec<_>>()
            .join("\n");
        assert!(joined.contains("unAgent"));
        assert!(joined.contains("model   m"));
        assert!(joined.contains("session sess"));
        assert!(joined.contains("cwd     /cwd"));
    }

    #[test]
    fn custom_grid_renders_half_blocks_and_pads_short_grids() {
        // 4x2 grid -> one character row, but facts need six rows: the header
        // must still emit six rows with aligned fact text.
        let grid = PixelGrid {
            width: 4,
            height: 2,
            pixels: vec![Some((255, 0, 0)), Some((0, 255, 0)), None, None],
        };
        let lines = lines_for_grid(&grid, None, "", "");
        assert_eq!(lines.len(), 6);
        assert!(lines[0]
            .spans
            .iter()
            .any(|span| span.content.as_ref() == "▀"));
        assert!(lines[5]
            .spans
            .iter()
            .any(|span| span.content.contains("Ctrl-C")));
    }
}
