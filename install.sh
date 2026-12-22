#!/bin/sh
# Install keepsake: download the release binary for this machine, check its
# sha256, and put it on PATH. No build tools, no runtime needed.
#
# Usage: curl -fsSL https://raw.githubusercontent.com/m0un10/keepsake/main/install.sh | sh
#        curl -fsSL .../install.sh | sh -s -- --version v0.1.0 --dir ~/.local/bin
set -eu

REPO="m0un10/keepsake"
VERSION="latest"
DIR="${KEEPSAKE_INSTALL_DIR:-$HOME/.local/bin}"

usage() {
  echo "Usage: install.sh [--version vX.Y.Z] [--dir <bin dir>]"
  echo "  Installs the keep binary for this OS and CPU from GitHub releases of $REPO."
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version) VERSION="$2"; shift 2 ;;
    --dir) DIR="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) usage; exit 2 ;;
  esac
done

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) echo "keepsake: no build for $(uname -s) yet" >&2; exit 1 ;;
esac
case "$(uname -m)" in
  arm64|aarch64) arch=arm64 ;;
  x86_64|amd64) arch=x64 ;;
  *) echo "keepsake: no build for $(uname -m) yet" >&2; exit 1 ;;
esac

asset="keep-$os-$arch"
if [ "$VERSION" = "latest" ]; then
  base="https://github.com/$REPO/releases/latest/download"
else
  base="https://github.com/$REPO/releases/download/$VERSION"
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
echo "Downloading $asset ($VERSION)..."
curl -fsSL "$base/$asset" -o "$tmp/keep"
curl -fsSL "$base/SHA256SUMS" -o "$tmp/SHA256SUMS"

expected="$(grep " $asset\$" "$tmp/SHA256SUMS" | cut -d' ' -f1)"
if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$tmp/keep" | cut -d' ' -f1)"
else
  actual="$(shasum -a 256 "$tmp/keep" | cut -d' ' -f1)"
fi
if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
  echo "keepsake: checksum mismatch for $asset; not installing" >&2
  exit 1
fi

mkdir -p "$DIR"
chmod +x "$tmp/keep"
# A downloaded binary carries the quarantine flag on macOS; it is checked above.
if [ "$os" = darwin ]; then xattr -d com.apple.quarantine "$tmp/keep" 2>/dev/null || true; fi
mv "$tmp/keep" "$DIR/keep"
echo "Installed $DIR/keep ($("$DIR/keep" --version))"

case ":$PATH:" in
  *":$DIR:"*) ;;
  *) echo "Add $DIR to your PATH, e.g.:  echo 'export PATH=\"$DIR:\$PATH\"' >> ~/.profile" ;;
esac
echo "Next: keep init"
