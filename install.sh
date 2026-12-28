#!/usr/bin/env bash
set -euo pipefail

UUID="pane@abinav.dev"
REPO_URL="https://github.com/abinav-n-dev/pane.git"
DEST="$HOME/.local/share/gnome-shell/extensions/$UUID"

for cmd in glib-compile-schemas gnome-extensions; do
    if ! command -v "$cmd" >/dev/null 2>&1; then
        echo "Missing required command: $cmd" >&2
        exit 1
    fi
done

TMP_DIR=""
SRC_DIR=""

if [ -f "./metadata.json" ] && grep -q "\"$UUID\"" "./metadata.json"; then
    SRC_DIR="$(pwd)"
else
    if ! command -v git >/dev/null 2>&1; then
        echo "Missing required command: git" >&2
        exit 1
    fi
    TMP_DIR="$(mktemp -d)"
    trap 'rm -rf "$TMP_DIR"' EXIT
    echo "Cloning Pane..."
    git clone --depth 1 "$REPO_URL" "$TMP_DIR/pane"
    SRC_DIR="$TMP_DIR/pane"
fi

echo "Compiling settings schema..."
glib-compile-schemas --strict "$SRC_DIR/schemas"

echo "Installing to $DEST..."
rm -rf "$DEST"
mkdir -p "$DEST"
cp -r "$SRC_DIR/metadata.json" \
      "$SRC_DIR/extension.js" \
      "$SRC_DIR/prefs.js" \
      "$SRC_DIR/stylesheet.css" \
      "$SRC_DIR/src" \
      "$SRC_DIR/schemas" \
      "$DEST/"

gnome-extensions enable "$UUID" >/dev/null 2>&1 || true

echo ""
echo "Pane is installed."
echo "If you are on Wayland, log out and log back in once to load it."
echo "Open settings with: gnome-extensions prefs $UUID"
