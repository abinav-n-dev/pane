#!/usr/bin/env bash
set -euo pipefail

UUID="pane@abinav.dev"
DEST="$HOME/.local/share/gnome-shell/extensions/$UUID"

gnome-extensions disable "$UUID" >/dev/null 2>&1 || true
rm -rf "$DEST"

echo "Pane removed."
