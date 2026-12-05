#!/usr/bin/env sh
# Portside launcher: installs and builds on first run
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null 2>&1 || { echo "Node.js 22.13+ is required: https://nodejs.org"; exit 1; }
exec node scripts/launch.js "$@"
