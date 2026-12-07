use ratatui::prelude::*;

const W: usize = 16;
const H: usize = 12;

fn palette(cell: char) -> Color {
    match cell {
        'B' => Color::Rgb(56, 189, 248),
        'D' => Color::Rgb(2, 132, 199),
        'K' => Color::Rgb(12, 74, 110),
        'W' => Color::Rgb(240, 249, 255),
        'P' => Color::Rgb(15, 23, 42),
        'A' => Color::Rgb(244, 114, 182),
        'Y' => Color::Rgb(251, 191, 36),
        _ => Color::White,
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

pub fn lines(frame: usize, model: Option<&str>, session_id: &str, cwd: &str) -> Vec<Line<'static>> {
    let blink = frame % 5 == 3;
    let sparkle = frame.is_multiple_of(2);
    let grid = pixel_mascot(blink, sparkle);
    let session = if session_id.is_empty() {
        "new session"
    } else {
        session_id
    };
    let facts = [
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
    ];

    (0..H / 2)
        .map(|pair| {
            let top_y = pair * 2;
            let bottom_y = top_y + 1;
            let mut spans = Vec::new();
            for x in 0..W {
                let top = grid[top_y][x];
                let bottom = grid[bottom_y][x];
                match (top, bottom) {
                    (None, None) => spans.push(Span::raw(" ")),
                    (Some(top), None) => {
                        spans.push(Span::styled(
                            "▀".to_string(),
                            Style::default().fg(palette(top)),
                        ));
                    }
                    (None, Some(bottom)) => spans.push(Span::styled(
                        "▄".to_string(),
                        Style::default().fg(palette(bottom)),
                    )),
                    (Some(top), Some(bottom)) if top == bottom => spans.push(Span::styled(
                        "█".to_string(),
                        Style::default().fg(palette(top)),
                    )),
                    (Some(top), Some(bottom)) => spans.push(Span::styled(
                        "▀".to_string(),
                        Style::default().fg(palette(top)).bg(palette(bottom)),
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
