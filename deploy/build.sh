#!/usr/bin/env bash
# Builds everything that goes to the server into deploy/out. Run from Git Bash or Linux, on `main`.
#
#   APP_URL=https://app.example.com TG_BOT=your_bot TG_APP=shortname deploy/build.sh
#
# Add ARCH=arm64 for an ARM server (check with `uname -m` there).
set -euo pipefail
: "${APP_URL:?set APP_URL to the public https address of the app}"
: "${TG_BOT:?set TG_BOT to the bot username, without @}"
: "${TG_APP:?set TG_APP to the Mini App short name from BotFather}"
root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/deploy/out"
rm -rf "$out" && mkdir -p "$out/bin"

echo "== Go API (linux/${ARCH:-amd64})"
(cd "$root/backend" && CGO_ENABLED=0 GOOS=linux GOARCH="${ARCH:-amd64}" go build -trimpath -o "$out/bin/laynot" ./cmd/laynot)
cp "$root/backend/seed/questions.json" "$out/questions.json"

echo "== Mini App"
(cd "$root/app" && EXPO_PUBLIC_API_URL="$APP_URL" EXPO_PUBLIC_TG_BOT="$TG_BOT" EXPO_PUBLIC_TG_APP="$TG_APP" \
  npx expo export -p web --clear --output-dir "$out/app-dist")

echo "== Admin portal"
(cd "$root/admin" && VITE_API_URL="$APP_URL" npx vite build --outDir "$out/admin" --emptyOutDir)

grep -rq "$APP_URL" "$out/app-dist" || { echo "The app build does not contain $APP_URL"; exit 1; }
echo "Done: $out"
