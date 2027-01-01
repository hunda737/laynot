#!/usr/bin/env bash
# Builds everything that goes to the server into deploy/out. Run from Git Bash or Linux, on `main`.
#
#   APP_URL=https://app.example.com TG_BOT=your_bot TG_APP=shortname ADMIN_PATH=name deploy/build.sh
#
# Add ARCH=arm64 for an ARM server (check with `uname -m` there).
set -euo pipefail
: "${APP_URL:?set APP_URL to the public https address of the app}"
: "${TG_BOT:?set TG_BOT to the bot username, without @}"
: "${TG_APP:?set TG_APP to the Mini App short name from BotFather}"
: "${ADMIN_PATH:?set ADMIN_PATH to the path of the admin portal, without slashes}"
[[ "$ADMIN_PATH" =~ ^[a-z0-9-]+$ && "$ADMIN_PATH" != v1 && "$ADMIN_PATH" != api ]] || { echo "ADMIN_PATH: lowercase letters, digits and dashes only, and not v1 or api"; exit 1; }
[ ! -e "$(dirname "$0")/../app/src/app/$ADMIN_PATH" ] && [ ! -e "$(dirname "$0")/../app/src/app/$ADMIN_PATH.tsx" ] || { echo "ADMIN_PATH: the app already has a /$ADMIN_PATH screen"; exit 1; }
root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/deploy/out"
rm -rf "$out" && mkdir -p "$out/bin"

build_api() {
  cd "$root/backend"
  CGO_ENABLED=0 GOOS=linux GOARCH="${ARCH:-amd64}" go build -trimpath -o "$out/bin/laynot" ./cmd/laynot
  cp seed/questions.json "$out/questions.json"
}
build_app() {
  cd "$root/app"
  EXPO_PUBLIC_RELEASE=1 EXPO_PUBLIC_API_URL="$APP_URL" EXPO_PUBLIC_TG_BOT="$TG_BOT" EXPO_PUBLIC_TG_APP="$TG_APP" \
    npx expo export -p web --clear --output-dir "$out/app-dist"
}
build_admin() {
  cd "$root/admin"
  VITE_API_URL="$APP_URL" ADMIN_PATH="$ADMIN_PATH" npx vite build --outDir "$out/www/$ADMIN_PATH" --emptyOutDir
}

echo "Building the Go API (linux/${ARCH:-amd64}), the Mini App and the admin portal..."
build_api   > "$out/api.log" 2>&1 & api=$!
build_app   > "$out/app.log" 2>&1 & app=$!
build_admin > "$out/admin.log" 2>&1 & admin=$!
failed=0
wait $api   || { failed=1; echo "== Go API failed";   tail -30 "$out/api.log"; }
wait $app   || { failed=1; echo "== Mini App failed"; tail -30 "$out/app.log"; }
wait $admin || { failed=1; echo "== Admin failed";    tail -30 "$out/admin.log"; }
[ $failed = 0 ] || exit 1

grep -rq "$APP_URL" "$out/app-dist" || { echo "The app build does not contain $APP_URL"; exit 1; }
grep -q "/$ADMIN_PATH/assets/" "$out/www/$ADMIN_PATH/index.html" || { echo "The admin build is not set up for /$ADMIN_PATH/"; exit 1; }
cp "$root/deploy/setup-api.sh" "$root/deploy/laynot-api.service" "$out/"
rm -f "$out"/*.log
echo "Done: $out"
