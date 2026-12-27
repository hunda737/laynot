#!/usr/bin/env bash
# Updates Laynot on the server: pull, install packages, build, update the database, restart, check.
# Run it as the user that owns the pm2 process, not with sudo (it asks for sudo where it needs it):
#
#   bash deploy/update.sh laynot team.example.com
#                         pm2 name  file in /etc/nginx/sites-available
#
# Everything up to the release step leaves the running version alone, so a failed pull or build changes
# nothing for players. The release step is release.sh, which touches only Laynot and undoes what fails.
set -euo pipefail
name="${1:?give the pm2 process name}"
domain="${2:?give the file name in /etc/nginx/sites-available}"
root="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
api="${API_DIR:-/opt/laynot}"
own="$HOME/.laynot"                      # our Go, and notes about installed packages
cd "$root"
stop() { echo "Stopped, the running version was not changed: $1"; exit 1; }

[ "$(id -u)" != 0 ] || stop "run it without sudo"
if [ -z "${LAYNOT_PULLED:-}" ]; then
  mkdir -p "$own"
  exec 9>"$own/update.lock"
  flock -n 9 || stop "another update is running"
  [ -z "$(git status --porcelain --untracked-files=no)" ] || { git status --short --untracked-files=no; stop "these files were edited on the server"; }
  echo "== Pull"
  before="$(git rev-parse --short HEAD)"
  git pull --ff-only || stop "git pull failed"
  echo "$before -> $(git rev-parse --short HEAD)"
  # The pull may have changed this script, so continue with the new one.
  LAYNOT_PULLED=1 exec bash "$root/deploy/update.sh" "$@"
fi

[ -f server/.env ] || stop "server/.env is missing"
[ -d "$api/www" ] || stop "$api/www is missing: do the first release with release.sh"
mapfile -t paths < <(ls "$api/www")
admin_path="${ADMIN_PATH:-}"
if [ -z "$admin_path" ]; then
  [ "${#paths[@]}" = 1 ] || stop "$api/www holds ${#paths[@]} folders. Say which is the admin path: ADMIN_PATH=name bash deploy/update.sh ..."
  admin_path="${paths[0]}"
fi
setting() { sed -n "s/^$1=//p" server/.env | tail -1 | tr -d '\r"[:space:]'; }
app_url="$(setting WEBAPP_URL)"; app_url="${app_url%/}"
tg_app="$(setting MINIAPP_SHORT_NAME)"
[ -n "$app_url" ] && [ -n "$tg_app" ] || stop "WEBAPP_URL and MINIAPP_SHORT_NAME must be set in server/.env"
tg_bot="$(node -e '
  process.loadEnvFile("server/.env");
  fetch(`${process.env.TELEGRAM_API ?? "https://api.telegram.org"}/bot${process.env.BOT_TOKEN.trim()}/getMe`, { signal: AbortSignal.timeout(20000) })
    .then((r) => r.json()).then((r) => console.log(r.result.username))
    .catch(() => process.exit(1));')" || stop "could not ask Telegram for the bot's name"

echo "== Go"
export PATH="$own/go/bin:$PATH"
need="$(sed -n 's/^go //p' backend/go.mod)"
have="$(cd / && GOTOOLCHAIN=local go env GOVERSION 2>/dev/null | sed 's/^go//' || true)"
if [ -z "$have" ] || [ "$(printf '%s\n' "$need" "$have" | sort -V | head -1)" != "$need" ]; then
  # Our own copy, checked against the published checksum. The system's Go, if any, is not changed.
  case "$(uname -m)" in x86_64) arch=amd64 ;; aarch64) arch=arm64 ;; *) stop "no Go download for $(uname -m)" ;; esac
  read -r file sum < <(curl -fsSL 'https://go.dev/dl/?mode=json' | node -e '
    let d = ""; process.stdin.on("data", (c) => (d += c)).on("end", () => {
      const f = JSON.parse(d)[0].files.find((f) => f.os === "linux" && f.arch === process.argv[1] && f.kind === "archive");
      console.log(f.filename, f.sha256); });' "$arch") || stop "could not look up Go"
  tmp="$(mktemp -d)"
  curl -fsSL -o "$tmp/go.tgz" "https://go.dev/dl/$file" || stop "could not download Go"
  echo "$sum  $tmp/go.tgz" | sha256sum -c --quiet || stop "the Go download is damaged"
  rm -rf "$own/go" && tar -C "$own" -xzf "$tmp/go.tgz" && rm -rf "$tmp"
fi
go version

echo "== Packages"
for part in app admin; do
  mark="$own/packages-$part"
  now="$(cat "$part/package-lock.json" <(node -v) | sha256sum | cut -d' ' -f1)"
  if [ -d "$part/node_modules" ] && [ "$(cat "$mark" 2>/dev/null)" = "$now" ]; then echo "$part: no change"; continue; fi
  rm -f "$mark"
  (cd "$part" && nice -n 19 npm ci --no-audit --no-fund --loglevel=error) || stop "npm ci failed in $part"
  echo "$now" > "$mark"
done

echo "== Build (a few minutes)"
APP_URL="$app_url" TG_BOT="$tg_bot" TG_APP="$tg_app" ADMIN_PATH="$admin_path" ARCH="$(go env GOARCH)" \
  nice -n 19 bash deploy/build.sh || stop "the build failed"

echo "== Release"
exec bash deploy/release.sh "$root/deploy/out" "$name" "$domain"
