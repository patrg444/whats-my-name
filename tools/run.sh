#!/bin/sh
# Runs a command inside macOS sandbox-exec when available, or directly on Linux containers.
here=$(cd "$(dirname "$0")/.." && pwd -P)
cd "$here" || exit 1
if [ ! -x /usr/bin/sandbox-exec ]; then
  exec /usr/bin/env "$@"
fi
browser="$HOME/Library/Caches/ms-playwright/chromium_headless_shell-1234"
mkdir -p "$here/.run/tmp" "$here/.run/home" || exit 1
exec /usr/bin/sandbox-exec -D HERE="$here" -D BROWSER="$browser" -f tools/block.sb \
  /usr/bin/env -i PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin HOME="$here/.run/home" TMPDIR="$here/.run/tmp" \
  CHROME="$browser/chrome-headless-shell-mac-arm64/chrome-headless-shell" "$@"
