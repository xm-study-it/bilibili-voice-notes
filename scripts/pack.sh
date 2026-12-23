#!/bin/sh
set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(node -p "require('$ROOT/extension/manifest.json').version")"
OUT_DIR="$ROOT/dist"
OUT_FILE="$OUT_DIR/口述标注-v${VERSION}.zip"

mkdir -p "$OUT_DIR"
rm -f "$OUT_FILE"

(cd "$ROOT" && zip -r "$OUT_FILE" extension -x "*.DS_Store" -x "__MACOSX/*")
echo "打包完成：$OUT_FILE"
