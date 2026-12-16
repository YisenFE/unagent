//! Replacement-avatar loading and minimal management.
//!
//! The TUI replaces the built-in robot with a user-supplied asset stored under
//! `$UNAGENT_HOME/avatar` (default `~/.unAgent/avatar`). This module does NO
//! image conversion: assets are prepared externally and placed in this
//! directory. Supported replacement contracts:
//!
//! - `kitty.json` + `kitty/f*.png` — native looping Kitty animation
//!   (Ghostty/Kitty/WezTerm/…); see [`KittyAsset`].
//! - `avatar.png` — a single static Kitty-rendered HD image.
//! - `avatar.json` — true-color half-block frames (`▀▄█`) for terminals
//!   without the Kitty graphics protocol; see [`AvatarAsset`].
//!
//! The renderer falls back to the built-in mascot when none are present/valid.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

pub const ASSET_FILE: &str = "avatar.json";
pub const KITTY_MANIFEST: &str = "kitty.json";
pub const KITTY_DIR: &str = "kitty";
pub const PNG_FILE: &str = "avatar.png";
pub const ASSET_VERSION: u32 = 1;

const MAX_FRAMES: usize = 120;
const MIN_DELAY_MS: u64 = 20;
const MAX_DELAY_MS: u64 = 10_000;
/// Pixels at/above this alpha are opaque; softer edges are dropped rather than
/// composited onto an unknown terminal background.
const ALPHA_THRESHOLD: u8 = 128;

#[derive(Debug)]
pub struct AvatarError(pub String);

impl std::fmt::Display for AvatarError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for AvatarError {}

fn err<E: std::fmt::Display>(e: E) -> AvatarError {
    AvatarError(e.to_string())
}

pub type Result<T> = std::result::Result<T, AvatarError>;

// ---- Half-block JSON asset (universal fallback) --------------------------

/// One persisted frame: row-major RGBA plus its display duration.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct StoredFrame {
    pub delay_ms: u64,
    pub rgba: Vec<u8>,
}

/// On-disk custom half-block avatar (`$UNAGENT_HOME/avatar/avatar.json`).
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AvatarAsset {
    pub version: u32,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub source: String,
    pub frames: Vec<StoredFrame>,
}

impl AvatarAsset {
    /// Validate dimensions, frame count and byte lengths after loading.
    pub fn validate(&self) -> Result<()> {
        if self.version != ASSET_VERSION {
            return Err(AvatarError(format!(
                "unsupported avatar version {}",
                self.version
            )));
        }
        if self.width == 0 || self.width > 64 || self.height == 0 || self.height > 48 {
            return Err(AvatarError("avatar dimensions out of range".into()));
        }
        if !self.height.is_multiple_of(2) {
            return Err(AvatarError("avatar height must be even".into()));
        }
        if self.frames.is_empty() || self.frames.len() > MAX_FRAMES {
            return Err(AvatarError("avatar frame count out of range".into()));
        }
        let expected = (self.width * self.height * 4) as usize;
        for frame in &self.frames {
            if frame.rgba.len() != expected {
                return Err(AvatarError("avatar frame has wrong byte length".into()));
            }
            if !(MIN_DELAY_MS..=MAX_DELAY_MS).contains(&frame.delay_ms) {
                return Err(AvatarError("avatar frame delay out of range".into()));
            }
        }
        Ok(())
    }

    /// Index of the frame to show at `elapsed_ms` since playback started,
    /// looping over the per-frame delays.
    pub fn frame_index_at(&self, elapsed_ms: u128) -> usize {
        if self.frames.is_empty() {
            return 0;
        }
        let total: u128 = self.frames.iter().map(|f| u128::from(f.delay_ms)).sum();
        if total == 0 {
            return 0;
        }
        let mut t = elapsed_ms % total;
        for (index, frame) in self.frames.iter().enumerate() {
            let delay = u128::from(frame.delay_ms);
            if t < delay {
                return index;
            }
            t -= delay;
        }
        self.frames.len() - 1
    }

    /// Opaque RGB grid for one frame (`None` = transparent), row-major.
    pub fn colors_at(&self, index: usize) -> Vec<Option<(u8, u8, u8)>> {
        let frame = &self.frames[index.min(self.frames.len() - 1)];
        let pixel_count = (self.width * self.height) as usize;
        let mut colors = Vec::with_capacity(pixel_count);
        for pixel in 0..pixel_count {
            let base = pixel * 4;
            if frame.rgba[base + 3] >= ALPHA_THRESHOLD {
                colors.push(Some((
                    frame.rgba[base],
                    frame.rgba[base + 1],
                    frame.rgba[base + 2],
                )));
            } else {
                colors.push(None);
            }
        }
        colors
    }
}

// ---- Kitty HD asset -------------------------------------------------------

/// One HD animation frame already encoded as PNG bytes.
#[derive(Clone)]
pub struct KittyFrameAsset {
    pub png: Vec<u8>,
    pub gap_ms: u64,
}

/// A Kitty animation (or a single static PNG) ready to transmit.
#[derive(Clone)]
pub struct KittyAsset {
    pub cols: u16,
    pub rows: u16,
    pub frames: Vec<KittyFrameAsset>,
}

#[derive(Deserialize)]
struct KittyManifest {
    #[serde(default = "default_kitty_cols")]
    cols: u16,
    #[serde(default = "default_kitty_rows")]
    rows: u16,
    frames: Vec<KittyFrameRef>,
}

#[derive(Deserialize)]
struct KittyFrameRef {
    file: String,
    #[serde(default)]
    gap_ms: u64,
}

fn default_kitty_cols() -> u16 {
    crate::kitty_img::AVATAR_COLS
}
fn default_kitty_rows() -> u16 {
    crate::kitty_img::AVATAR_ROWS
}

// ---- Paths and loading ----------------------------------------------------

/// Directory holding the replacement avatar (`$UNAGENT_HOME/avatar`).
pub fn avatar_dir() -> PathBuf {
    crate::daemon::home_dir().join("avatar")
}

pub fn avatar_path() -> PathBuf {
    avatar_dir().join(ASSET_FILE)
}

pub fn kitty_manifest_path() -> PathBuf {
    avatar_dir().join(KITTY_MANIFEST)
}

pub fn kitty_png_path() -> PathBuf {
    avatar_dir().join(PNG_FILE)
}

/// Load and validate the half-block JSON replacement; `None` when absent or
/// invalid so the caller falls back to the built-in mascot.
pub fn load_installed() -> Option<AvatarAsset> {
    let bytes = std::fs::read(avatar_path()).ok()?;
    let asset: AvatarAsset = serde_json::from_slice(&bytes).ok()?;
    asset.validate().ok()?;
    Some(asset)
}

/// Read the static HD PNG bytes.
pub fn load_kitty_png() -> Option<Vec<u8>> {
    std::fs::read(kitty_png_path()).ok()
}

/// Load the HD Kitty asset: an animated `kitty.json` manifest if present,
/// otherwise the single `avatar.png`. Returns None when neither exists.
pub fn load_kitty() -> Option<KittyAsset> {
    let dir = avatar_dir();
    if let Ok(bytes) = std::fs::read(kitty_manifest_path()) {
        if let Ok(manifest) = serde_json::from_slice::<KittyManifest>(&bytes) {
            let mut frames = Vec::new();
            for reference in manifest.frames {
                let path = dir.join(&reference.file);
                if let Ok(png) = std::fs::read(path) {
                    frames.push(KittyFrameAsset {
                        png,
                        gap_ms: reference.gap_ms.clamp(MIN_DELAY_MS, MAX_DELAY_MS),
                    });
                }
            }
            if !frames.is_empty() {
                return Some(KittyAsset {
                    cols: manifest.cols.max(1),
                    rows: manifest.rows.max(1),
                    frames,
                });
            }
        }
    }
    load_kitty_png().map(|png| KittyAsset {
        cols: crate::kitty_img::AVATAR_COLS,
        rows: crate::kitty_img::AVATAR_ROWS,
        frames: vec![KittyFrameAsset { png, gap_ms: 0 }],
    })
}

/// Remove every installed replacement asset; missing paths are not an error.
pub fn reset_installed() -> Result<()> {
    for path in [avatar_path(), kitty_png_path(), kitty_manifest_path()] {
        match std::fs::remove_file(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(err(error)),
        }
    }
    let _ = std::fs::remove_dir_all(avatar_dir().join(KITTY_DIR));
    Ok(())
}

// ---- Minimal management CLI ----------------------------------------------

fn print_help() {
    print!(
        "unagent avatar — replace the startup robot with your own asset\n\n\
         The TUI automatically loads a prepared replacement from\n\
         {dir}/:\n  \
           kitty.json + kitty/f*.png   HD looping animation (Ghostty/Kitty/…)\n  \
           avatar.png                  HD static image\n  \
           avatar.json                 true-color half-block frames (fallback)\n\n\
         Commands:\n  \
           unagent avatar status   show the installed replacement\n  \
           unagent avatar reset    remove it and restore the built-in robot\n",
        dir = avatar_dir().display()
    );
}

fn cmd_status() -> Result<()> {
    let dir = avatar_dir();
    let json = avatar_path();
    let manifest = kitty_manifest_path();
    let png = kitty_png_path();

    if let Some(asset) = load_installed() {
        println!(
            "avatar: half-block replacement — {} frame(s), {}x{} grid\n        {}",
            asset.frames.len(),
            asset.width,
            asset.height,
            json.display()
        );
    }
    if manifest.exists() {
        if let Ok(bytes) = std::fs::read(&manifest) {
            if let Ok(kitty) = serde_json::from_slice::<KittyManifest>(&bytes) {
                println!(
                    "avatar: HD Kitty animation — {} frame(s), {}x{} cells\n        {}",
                    kitty.frames.len(),
                    kitty.cols,
                    kitty.rows,
                    manifest.display()
                );
            }
        }
    } else if png.exists() {
        println!("avatar: HD Kitty image — {}", png.display());
    }
    if load_installed().is_none() && !manifest.exists() && !png.exists() {
        println!(
            "avatar: built-in robot (no replacement installed under {})",
            dir.display()
        );
    }
    Ok(())
}

fn cmd_reset() -> Result<()> {
    reset_installed()?;
    eprintln!("avatar: removed replacement; the built-in robot is restored.");
    Ok(())
}

/// Entry point for `unagent avatar ...` (everything after the `avatar` token).
pub fn run_cli(args: &[String]) -> Result<()> {
    let Some(command) = args.first() else {
        print_help();
        return Ok(());
    };
    match command.as_str() {
        "status" => cmd_status(),
        "reset" | "remove" | "clear" => cmd_reset(),
        "-h" | "--help" | "help" => {
            print_help();
            Ok(())
        }
        other => Err(AvatarError(format!(
            "unknown avatar subcommand {other:?} (expected status|reset)"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(delay: u64, alpha: u8) -> StoredFrame {
        // 2x2 grid = 4 pixels * 4 bytes.
        let mut rgba = vec![0u8; 16];
        for i in (3..16).step_by(4) {
            rgba[i] = alpha;
        }
        StoredFrame {
            delay_ms: delay,
            rgba,
        }
    }

    #[test]
    fn frame_index_loops_by_delay() {
        let asset = AvatarAsset {
            version: ASSET_VERSION,
            width: 2,
            height: 2,
            source: String::new(),
            frames: vec![frame(80, 255), frame(120, 255)],
        };
        assert!(asset.validate().is_ok());
        assert_eq!(asset.frame_index_at(0), 0);
        assert_eq!(asset.frame_index_at(79), 0);
        assert_eq!(asset.frame_index_at(80), 1);
        assert_eq!(asset.frame_index_at(199), 1);
        assert_eq!(asset.frame_index_at(200), 0);
    }

    #[test]
    fn colors_map_alpha_threshold() {
        let asset = AvatarAsset {
            version: ASSET_VERSION,
            width: 1,
            height: 2,
            source: String::new(),
            frames: vec![StoredFrame {
                delay_ms: 100,
                rgba: vec![10, 20, 30, 255, 40, 50, 60, 0],
            }],
        };
        let colors = asset.colors_at(0);
        assert_eq!(colors[0], Some((10, 20, 30)));
        assert_eq!(colors[1], None);
    }

    #[test]
    fn rejects_bad_version_and_length() {
        let mut asset = AvatarAsset {
            version: 999,
            width: 2,
            height: 2,
            source: String::new(),
            frames: vec![frame(100, 255)],
        };
        assert!(asset.validate().is_err());
        asset.version = ASSET_VERSION;
        asset.frames[0].rgba.pop();
        assert!(asset.validate().is_err());
    }
}
