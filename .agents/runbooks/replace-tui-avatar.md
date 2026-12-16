# Replace the TUI avatar runbook

Use this when a user wants to replace the built-in startup robot in the Rust
TUI (`apps/tui-rs`) with their own image or animation, or when an avatar
change is not showing up.

The TUI only **loads and renders** a prepared replacement asset. It does not
convert GIF/PNG/JPEG into frames; prepare the asset externally and place it in
the avatar directory. The user-facing contract is also documented in
[`apps/tui-rs/README.md`](../../apps/tui-rs/README.md#custom-avatar-replacement-only).

## Asset location and precedence

Directory: `$UNAGENT_HOME/avatar`, default `~/.unAgent/avatar`
(`crate::daemon::home_dir`). The first valid contract wins:

1. `kitty.json` + `kitty/f*.png` — native looping HD animation on terminals
   that support the Kitty graphics protocol (Ghostty, Kitty, WezTerm).
2. `avatar.png` — one static HD Kitty image.
3. `avatar.json` — true-color half-block frames (`▀▄█`) for every terminal,
   including tmux/macOS Terminal.
4. Built-in pixel robot (`apps/tui-rs/src/intro.rs`) when none is present or
   valid.

Code owners: `apps/tui-rs/src/avatar.rs` (paths/loading/validation),
`apps/tui-rs/src/kitty_img.rs` (Kitty wire protocol and capability detection),
`apps/tui-rs/src/ui.rs` (`draw_transcript` reserves the cell footprint and
sets the placement rect), `apps/tui-rs/src/main.rs` (`sync_kitty_avatar`).

## Install an HD Kitty animation

Use PNG frames at roughly 2× the display resolution for Retina sharpness.
Character cells are about twice as tall as wide, so a square image shown at
`rows` character rows needs about `2 * rows` columns. The shipped footprint is
18 columns × 9 rows.

```sh
mkdir -p ~/.unAgent/avatar/kitty
# prepare f0.png ... fN.png externally (same dimensions, transparent PNG)
cp f0.png f1.png f2.png ~/.unAgent/avatar/kitty/
cat > ~/.unAgent/avatar/kitty.json <<'JSON'
{
  "cols": 18,
  "rows": 9,
  "frames": [
    { "file": "kitty/f0.png", "gap_ms": 2100 },
    { "file": "kitty/f1.png", "gap_ms": 110 },
    { "file": "kitty/f2.png", "gap_ms": 240 }
  ]
}
JSON
```

`gap_ms` is the time from that frame to the next; the terminal loops the
frames natively after the TUI sends `a=T` root + `a=f` frames + `a=a,s=3`.
Clamp gaps to 20..10000 ms. Frames are transmitted once at startup, so adding
frames costs one-time payload, not per-frame CPU.

For a static HD image, just place a square transparent PNG at
`~/.unAgent/avatar/avatar.png`.

## Install a half-block fallback

`avatar.json` is row-major RGBA; `height` must be even because each pair of
pixel rows is composited into one character cell.

```json
{
  "version": 1,
  "width": 18,
  "height": 18,
  "source": "optional provenance",
  "frames": [ { "delay_ms": 120, "rgba": [0, 0, 0, 0] } ]
}
```

Limits enforced by `AvatarAsset::validate`: `width <= 64`, `height <= 48`,
`<= 120` frames, every `rgba` length `width*height*4`, delays 20..10000 ms.
Invalid files are ignored and the built-in robot is used.

## Manage and verify

```sh
pnpm avatar status     # reports avatar.json + kitty.json/PNG (repo script)
pnpm avatar reset      # removes avatar.json, avatar.png, kitty.json, kitty/
```

`avatar` is a cargo subcommand of the TUI crate; from a checkout use
`pnpm avatar ...` or
`cargo run --manifest-path apps/tui-rs/Cargo.toml -- avatar status`.
A globally installed `unagent` CLI may predate this feature — test with
`pnpm tui` from the repository.

The avatar is read once at startup. Fully exit and restart `pnpm tui`; a
running TUI does not hot-reload the files.

Renderer selection: Kitty is auto-detected from `KITTY_WINDOW_ID` or
`TERM_PROGRAM`/`TERM` containing ghostty/kitty/wezterm. Override with
`UNAGENT_AVATAR_RENDER=kitty` or `UNAGENT_AVATAR_RENDER=halfblock`.

To verify the wire path without eyeballing the terminal, run the TUI under a
PTY and assert the capture contains `_Ga=T,f=100,i=4242` plus `a=f,i=4242`
frames and the `a=a,i=4242,s=3` play control; unit coverage lives in
`kitty_img::tests` and the avatar loader tests in `avatar.rs`.

## Troubleshooting

- **Still the built-in robot:** `pnpm avatar status`; check the JSON parses and
  passes validation (bad files are silently ignored). Restart the TUI.
- **HD image missing but JSON works:** the terminal lacks Kitty support or
  detection failed. Set `UNAGENT_AVATAR_RENDER=halfblock` to use `avatar.json`,
  or run in Ghostty/Kitty/WezTerm.
- **Blank region where the image should be:** the Kitty PNG/manifest failed to
  load; the UI reserves blank cells in Kitty mode only when `avatar_kitty` is
  `Some`. Check `kitty.json` paths are relative to `~/.unAgent/avatar` and
  every listed PNG exists.
- **Image disappears on scroll:** expected — the overlay is deleted when the
  header scrolls out of the transcript window and re-sent when it returns.
- **Want the original robot back:** `pnpm avatar reset`, then restart.

The local prototype scripts under `docs/avatar-spike/` are git-ignored working
notes and are not part of a fresh checkout; do not document them as required
tooling.
