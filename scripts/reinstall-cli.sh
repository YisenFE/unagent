#!/usr/bin/env bash
# Rebuild the npm CLI from the current source, replace the pnpm-global
# @unagent/cli install, and stop any stale unAgent daemon/TUI so the next
# `unagent` launches the freshly bundled daemon.
#
# Usage:
#   ./scripts/reinstall-cli.sh              # build + reinstall + restart cleanup
#   ./scripts/reinstall-cli.sh --skip-build # reuse the existing tgz
#   ./scripts/reinstall-cli.sh --keep-running
#                                           # reinstall but do not kill processes
#
# Run this from the repository root (or anywhere; it locates the repo itself).
# Note: if this coding agent itself is running inside an unAgent TUI, exit that
# TUI first; this script intentionally stops unAgent processes.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CLI_DIR="$ROOT/packages/cli"
TGZ="$CLI_DIR/unagent-cli-0.1.0.tgz"
UNAGENT_HOME_DIR="${UNAGENT_HOME:-$HOME/.unAgent}"
SOCKET="$UNAGENT_HOME_DIR/daemon.sock"

SKIP_BUILD=0
KILL_RUNNING=1
for arg in "$@"; do
  case "$arg" in
    --skip-build) SKIP_BUILD=1 ;;
    --keep-running) KILL_RUNNING=0 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

log() { printf '\033[1;36m[reinstall-cli]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[reinstall-cli]\033[0m %s\n' "$*"; }

cd "$ROOT"

# 1. Build + pack the tarball from the current TypeScript sources.
if [[ "$SKIP_BUILD" -eq 0 ]]; then
  log "building and packing CLI..."
  pnpm cli:pack
else
  log "skipping build; using existing $TGZ"
fi

if [[ ! -f "$TGZ" ]]; then
  echo "tarball not found: $TGZ (run without --skip-build)" >&2
  exit 1
fi

# 2. Replace the pnpm-global install. The version stays 0.1.0, so an in-place
#    add may reuse the old link; remove first to force the new tarball.
log "replacing pnpm-global @unagent/cli..."
pnpm remove -g @unagent/cli >/dev/null 2>&1 || true
pnpm add -g "$TGZ"

# 3. Stop stale daemons and TUIs so the next launch uses the new bundle.
if [[ "$KILL_RUNNING" -eq 1 ]]; then
  log "stopping running unAgent processes..."

  # Prefer the precise socket owner for the active home.
  if command -v lsof >/dev/null 2>&1 && [[ -S "$SOCKET" ]]; then
    # `-a` is required: otherwise `-U` ORs with the path and lists every Unix
    # socket holder on macOS/Linux instead of only this socket's owner.
    PIDS="$(lsof -a -t -U "$SOCKET" 2>/dev/null | sort -u || true)"
    if [[ -n "$PIDS" ]]; then
      # shellcheck disable=SC2086
      kill $PIDS 2>/dev/null || true
      log "sent SIGTERM to socket daemon pid(s): $(echo "$PIDS" | tr '\n' ' ')"
    fi
  fi

  # Source checkout daemon and any packaged daemon bundle. The bracket pattern
  # prevents pkill from matching its own command line.
  pkill -f '[a]pps/daemon/src/main.ts' 2>/dev/null || true
  pkill -f '[@]unagent/cli/dist/daemon.mjs' 2>/dev/null || true
  pkill -f '[u]nagent-tui' 2>/dev/null || true

  # Give them a moment to exit cleanly, then force survivors.
  sleep 2
  pkill -9 -f '[a]pps/daemon/src/main.ts' 2>/dev/null || true
  pkill -9 -f '[@]unagent/cli/dist/daemon.mjs' 2>/dev/null || true
  pkill -9 -f '[u]nagent-tui' 2>/dev/null || true

  if [[ -S "$SOCKET" ]]; then
    rm -f "$SOCKET"
    log "removed stale socket $SOCKET"
  fi
else
  warn "--keep-running set; leaving existing processes alone."
  warn "the old daemon still owns $SOCKET; the new code won't serve until it restarts."
fi

# 4. Verify the shim resolves to the new build.
log "installed command: $(command -v unagent || true)"
if command -v unagent >/dev/null 2>&1; then
  unagent --help >/dev/null 2>&1 && log "unagent --help OK" || warn "unagent --help failed"
fi

cat <<'EOF'

Done. Start the new build with:

  unagent

It spawns the freshly bundled daemon on the default home. For an isolated
check that does not touch ~/.unAgent, use:

  UNAGENT_HOME=/tmp/unagent-npm-home unagent
EOF
