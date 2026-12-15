use std::io::{self, Write};

use ratatui::backend::{Backend, CrosstermBackend};
use ratatui::buffer::Cell;
use ratatui::crossterm::{cursor::MoveTo, queue};
use ratatui::layout::{Position, Size};

/// Wraps CrosstermBackend so one frame diff and the final cursor placement
/// are flushed together in a single write.
///
/// Ratatui 0.29 emits cursor commands around the diff as: (1) queue the diff
/// (including MoveTo to animated rows such as a shimmering tool name);
/// (2) show_cursor runs execute!(Show) which FLUSHES the diff together with
/// the show sequence while the cursor is still at the last diff cell;
/// (3) set_cursor_position runs execute!(MoveTo), a second flush that moves
/// the cursor to the editor. The gap between (2) and (3) leaves the visible /
/// IME-anchored cursor on a random diff cell (the bottom spinner during an
/// active shimmer). Ghostty anchors IME composition to the active cursor and
/// renders preedit even when the cursor is hidden, so typing during a shimmer
/// made the user text appear over the shimmer row.
///
/// This wrapper suppresses the per-frame Show (visibility/blink configured once
/// at startup) and queues the final MoveTo without flushing, so the terminal
/// receives [diff ...][MoveTo editor] in the frame final flush. The native
/// blinking block caret is preserved.
#[derive(Debug, Default)]
pub struct CoalescedCursorBackend<W: Write> {
    inner: CrosstermBackend<W>,
}

impl<W: Write> CoalescedCursorBackend<W> {
    pub fn new(writer: W) -> Self {
        Self {
            inner: CrosstermBackend::new(writer),
        }
    }
}

impl<W: Write> Write for CoalescedCursorBackend<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        <CrosstermBackend<W> as Write>::write(&mut self.inner, buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        <CrosstermBackend<W> as Write>::flush(&mut self.inner)
    }
}

impl<W: Write> Backend for CoalescedCursorBackend<W> {
    fn draw<'a, I>(&mut self, content: I) -> io::Result<()>
    where
        I: Iterator<Item = (u16, u16, &'a Cell)>,
    {
        self.inner.draw(content)
    }

    fn hide_cursor(&mut self) -> io::Result<()> {
        self.inner.hide_cursor()
    }

    fn show_cursor(&mut self) -> io::Result<()> {
        // No-op: ratatui calls this every frame and emitting Show here flushes
        // the diff before the final MoveTo. Cursor visibility is set once at
        // startup and keeps its native blink phase.
        Ok(())
    }

    fn get_cursor_position(&mut self) -> io::Result<Position> {
        self.inner.get_cursor_position()
    }

    fn set_cursor_position<P: Into<Position>>(&mut self, position: P) -> io::Result<()> {
        let position = position.into();
        // Queue only; Terminal::draw flushes after this, so the editor MoveTo
        // is the last bytes of the same write as the frame diff.
        queue!(self.inner, MoveTo(position.x, position.y))
    }

    fn clear(&mut self) -> io::Result<()> {
        self.inner.clear()
    }

    fn size(&self) -> io::Result<Size> {
        self.inner.size()
    }

    fn window_size(&mut self) -> io::Result<ratatui::backend::WindowSize> {
        self.inner.window_size()
    }

    fn flush(&mut self) -> io::Result<()> {
        <CrosstermBackend<W> as Write>::flush(&mut self.inner)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    #[derive(Clone)]
    struct Recorder {
        buf: Arc<Mutex<Vec<u8>>>,
        flushes: Arc<AtomicUsize>,
    }

    impl Write for Recorder {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.buf.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            self.flushes.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }
    }

    #[test]
    fn show_is_suppressed_and_position_is_queued() {
        let buf = Arc::new(Mutex::new(Vec::new()));
        let flushes = Arc::new(AtomicUsize::new(0));
        let rec = Recorder {
            buf: buf.clone(),
            flushes,
        };
        let mut backend = CoalescedCursorBackend::new(rec);
        backend.show_cursor().expect("show no-op");
        backend
            .set_cursor_position(Position::new(1, 2))
            .expect("queue move");
        ratatui::backend::Backend::flush(&mut backend).expect("flush");
        let bytes = buf.lock().unwrap();
        let out = String::from_utf8_lossy(&bytes);
        assert!(
            !out.contains("?25h"),
            "per-frame Show must be suppressed: {out:?}"
        );
        // MoveTo(x=1,y=2) is CSI row 3, column 2.
        assert!(out.contains("3;2H"), "expected editor MoveTo, got {out:?}");
    }
}
