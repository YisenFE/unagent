//! Minimal Kitty graphics-protocol emitter for the HD custom avatar.
//!
//! The character/half-block avatar is the universal fallback. On terminals that
//! implement the Kitty graphics protocol (Ghostty, Kitty, WezTerm, ...) we
//! overlay a high-resolution PNG at the same cell footprint, which is far
//! clearer than a ~18x18 character grid.
//!
//! This module only encodes the wire bytes; placement/lifecycle is driven by
//! the run loop. The image region is reserved as blank cells by the UI so the
//! PNG's transparent pixels do not composite over glyphs.

use std::io::{self, Write};

/// Fixed image id used for the avatar (we own this id while the TUI runs).
pub const AVATAR_IMAGE_ID: u32 = 4242;

/// Cell footprint of the HD avatar (square image with ~2:1 cell aspect).
pub const AVATAR_COLS: u16 = 18;
pub const AVATAR_ROWS: u16 = 9;

/// True when the current terminal advertises Kitty graphics support via the
/// environment. `UNAGENT_AVATAR_RENDER=halfblock` force-disables it;
/// `=kitty` force-enables (best effort).
pub fn supported() -> bool {
    if let Ok(value) = std::env::var("UNAGENT_AVATAR_RENDER") {
        match value.to_ascii_lowercase().as_str() {
            "halfblock" | "character" | "off" | "0" | "false" => return false,
            "kitty" | "image" | "on" | "1" | "true" => return true,
            _ => {}
        }
    }
    if std::env::var_os("KITTY_WINDOW_ID").is_some() {
        return true;
    }
    let program = std::env::var("TERM_PROGRAM")
        .unwrap_or_default()
        .to_ascii_lowercase();
    if program.contains("ghostty") || program.contains("kitty") || program.contains("wezterm") {
        return true;
    }
    let term = std::env::var("TERM")
        .unwrap_or_default()
        .to_ascii_lowercase();
    term.contains("ghostty") || term.contains("kitty")
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard base64 encode (the payload is a PNG, a few hundred KB at most).
pub fn base64_encode(input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64[((triple >> 18) & 63) as usize] as char);
        out.push(B64[((triple >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(B64[((triple >> 6) & 63) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(B64[(triple & 63) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

/// Delete the avatar image by id (best effort; used when it scrolls away).
pub fn delete_image<W: Write>(out: &mut W, id: u32) -> io::Result<()> {
    write!(out, "\x1b_Ga=d,d=i,i={id}\x1b\\")?;
    out.flush()
}

/// A single animation frame: PNG bytes plus the gap (ms) before the next frame.
pub struct KittyFrame<'a> {
    pub png: &'a [u8],
    pub gap_ms: u64,
}

fn send_chunks<W: Write>(
    out: &mut W,
    png: &[u8],
    first_ctrl: &str,
    cont_ctrl: &str,
) -> io::Result<()> {
    let encoded = base64_encode(png);
    let pieces: Vec<&str> = encoded
        .as_bytes()
        .chunks(4096)
        .map(|c| std::str::from_utf8(c).expect("base64 is ASCII"))
        .collect();
    let last = pieces.len().saturating_sub(1);
    for (chunk_index, piece) in pieces.iter().enumerate() {
        let more = if chunk_index < last { 1 } else { 0 };
        if chunk_index == 0 {
            write!(out, "\x1b_G{first_ctrl},m={more};{piece}\x1b\\")?;
        } else if cont_ctrl.is_empty() {
            write!(out, "\x1b_Gm={more};{piece}\x1b\\")?;
        } else {
            write!(out, "\x1b_G{cont_ctrl},m={more};{piece}\x1b\\")?;
        }
    }
    Ok(())
}

/// Transmit a looping animation: frame 0 as the root image (`a=T`), every
/// later frame with `a=f`. Each frame is chunked; per the protocol the cursor
/// is positioned before each frame because placement uses the final chunk's
/// cursor position. The terminal loops the frames natively (`v=1` default).
pub fn write_animation<W: Write>(
    out: &mut W,
    frames: &[KittyFrame<'_>],
    id: u32,
    x: u16,
    y: u16,
    cols: u16,
    rows: u16,
) -> io::Result<()> {
    for (index, frame) in frames.iter().enumerate() {
        write!(out, "\x1b[{};{}H", y + 1, x + 1)?;
        if index == 0 {
            let first = format!("a=T,f=100,i={id},c={cols},r={rows},z={},q=2", frame.gap_ms);
            send_chunks(out, frame.png, &first, "")?;
        } else {
            let first = format!("a=f,i={id},f=100,z={},q=2", frame.gap_ms);
            let cont = format!("a=f,i={id}");
            send_chunks(out, frame.png, &first, &cont)?;
        }
    }
    // Start terminal-driven playback: s=3 run and loop, v=1 infinite.
    write!(out, "\x1b_Ga=a,i={id},s=3,v=1\x1b\\")?;
    out.flush()
}

/// Restore the hardware cursor to the composer cell after a placement.
pub fn move_cursor<W: Write>(out: &mut W, x: u16, y: u16) -> io::Result<()> {
    write!(out, "\x1b[{};{}H", y + 1, x + 1)?;
    out.flush()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_known_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foob"), "Zm9vYg==");
    }

    #[test]
    fn animation_emits_root_then_frames_with_gaps() {
        let png = vec![0x89, b'P', b'N', b'G', 0, 1, 2, 3];
        let frames = [
            KittyFrame {
                png: &png,
                gap_ms: 2100,
            },
            KittyFrame {
                png: &png,
                gap_ms: 120,
            },
        ];
        let mut buf = Vec::new();
        write_animation(&mut buf, &frames, AVATAR_IMAGE_ID, 3, 4, 18, 9).unwrap();
        let s = String::from_utf8_lossy(&buf);
        // Cursor is positioned before each frame.
        assert_eq!(s.matches("\x1b[5;4H").count(), 2);
        // Root frame carries size + gap.
        assert!(s.contains("\x1b_Ga=T,f=100,i=4242,c=18,r=9,z=2100,q=2,m=0;"));
        // Second frame uses a=f with its own gap.
        assert!(s.contains("\x1b_Ga=f,i=4242,f=100,z=120,q=2,m=0;"));
        assert!(s.ends_with("\x1b\\"));
        // Deletion uses the id.
        let mut del = Vec::new();
        delete_image(&mut del, AVATAR_IMAGE_ID).unwrap();
        assert_eq!(String::from_utf8_lossy(&del), "\x1b_Ga=d,d=i,i=4242\x1b\\");
    }
}
