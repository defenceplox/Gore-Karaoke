#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$SCRIPT_DIR"

OS="$(uname -s)"
ARCH="$(uname -m)"

echo "Gore Karaoke"
echo "  OS: $OS ($ARCH)"
echo "  Dir: $SCRIPT_DIR"
echo ""

if ! command -v node &>/dev/null; then
  echo "Node.js is not installed. Install it from https://nodejs.org"
  exit 1
fi
echo "Node.js $(node -v)"
NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
NODE_MINOR="$(node -p "process.versions.node.split('.')[1]")"
if [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 9 ]; }; then
  echo "Node.js 22.9+ is required (found $(node -v)) — needed for node:sqlite."
  exit 1
fi

if ! command -v pnpm &>/dev/null; then
  echo "Installing pnpm via corepack..."
  corepack enable pnpm 2>/dev/null || npm install -g pnpm
fi
echo "pnpm $(pnpm -v)"

if ! command -v yt-dlp &>/dev/null; then
  echo "yt-dlp not found on PATH. YouTube fallback playback won't work."
fi

MODE="${1:-production}"

if [ "$MODE" = "--dev" ] || [ "$MODE" = "dev" ]; then
  echo "Starting in development mode..."
  exec pnpm dev
fi

echo "Building frontend..."
pnpm install --frozen-lockfile 2>/dev/null || pnpm install
pnpm build

echo ""
echo "Starting server..."
echo "  Web:   http://localhost:${HTTP_PORT:-3000}/display"
echo "  Phones: http://<lan-ip>:${HTTP_PORT:-3000}/remote"
if [ -f certs/server.pem ]; then
  echo "  HTTPS: https://<lan-ip>:${HTTPS_PORT:-3443}/remote (for phone mic)"
fi
echo ""

if [ -f .env ]; then
  set -a; source .env; set +a
fi

exec node server/src/index.js
