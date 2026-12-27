#!/usr/bin/env bash
# Puts a release live on the server. Run it after `git pull`, as the user that owns the pm2 process (not
# with sudo; it asks for sudo where it needs it):
#
#   bash deploy/release.sh ~/laynot-release laynot team.example.com
#                          uploaded folder  pm2 name  file in /etc/nginx/sites-available
#
# It touches only: the named pm2 process, the laynot-api service, and that one nginx file (plus two nginx
# files of our own). A bad nginx config is put back and never loaded. If the Node server doesn't come back
# up, its old app and settings are put back. Run it again for every later release.
set -euo pipefail
rel="$(readlink -f "${1:?give the uploaded release folder}")"
name="${2:?give the pm2 process name}"
domain="${3:?give the file name in /etc/nginx/sites-available}"
root="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
ng="${NGINX_DIR:-/etc/nginx}"          # changed only to test this script
api="${API_DIR:-/opt/laynot}"
site="$ng/sites-available/$domain"
snippet="$ng/snippets/laynot.conf"
map="$ng/conf.d/laynot.conf"
env="$root/server/.env"
dist="$root/app/dist"

stop() { echo "Stopped, nothing was changed: $1"; exit 1; }
[ "$(id -u)" != 0 ] || stop "run it without sudo"
for f in bin/laynot app-dist/index.html setup-api.sh www; do [ -e "$rel/$f" ] || stop "$rel/$f is missing"; done
path="$(ls "$rel/www")"
[[ "$path" =~ ^[a-z0-9-]+$ ]] || stop "$rel/www must hold exactly one folder, the admin path"
[ -f "$env" ] || stop "$env does not exist"
[ -d "$dist" ] || stop "$dist does not exist"
[ -f "$site" ] || stop "$site does not exist"
pid="$(pm2 pid "$name" | tr -d '[:space:]')"
[[ "$pid" =~ ^[1-9][0-9]*$ ]] || stop "pm2 has no single running process named $name"
cwd="$(readlink "${PROC_DIR:-/proc}/$pid/cwd")"
case "$cwd/" in "$root"/*) ;; *) stop "pm2's $name runs from $cwd, not from $root" ;; esac
if ! grep -q 'snippets/laynot.conf' "$site"; then
  [ "$(grep -cE '^[[:space:]]*location[[:space:]]+/[[:space:]]*\{' "$site")" = 1 ] || stop "$site doesn't have exactly one 'location / {'"
fi
sudo nginx -t 2>/dev/null || stop "the nginx config on this server already has an error"

setting() { sed -n "s/^$1=//p" "$env" | tail -1 | tr -d '\r"[:space:]'; }
port="$(setting PORT)"; port="${port:-3000}"
url="$(setting WEBAPP_URL)"; url="${url%/}"
[ -n "$url" ] || stop "WEBAPP_URL is empty in $env"

echo "== Backup"
keep="$HOME/laynot-backups/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$keep" && chmod 700 "$HOME/laynot-backups" "$keep"
cp -p "$env" "$keep/server.env"
cp -r "$dist" "$keep/app-dist"
cp "$site" "$keep/nginx-site"
db="$root/server/data/laynot.db"
if [ -f "$db" ]; then
  node --disable-warning=ExperimentalWarning -e '
    const { DatabaseSync } = require("node:sqlite");
    new DatabaseSync(process.argv[1], { readOnly: true }).prepare("VACUUM INTO ?").run(process.argv[2]);' "$db" "$keep/laynot.db"
fi
echo "$keep"

echo "== Go API"
if [ ! -e "$api/backend.env" ]; then
  sudo bash "$rel/setup-api.sh" "$env" "$url"
else
  dumps=/var/lib/postgresql/laynot-backups
  sudo install -d -m 700 -o postgres -g postgres "$dumps"
  sudo -u postgres sh -c "cd / && pg_dump -Fc laynot > $dumps/before-release.dump"
  echo "database saved to $dumps/before-release.dump"
  sudo install -m 755 "$rel/bin/laynot" "$api/bin/laynot.new"
  # The old program keeps running until the database is ready for the new one.
  sudo -u laynot bash -c "cd $api && set -a && . ./backend.env && ./bin/laynot.new migrate up" ||
    { sudo rm -f "$api/bin/laynot.new"; echo "The database update failed. The old version is still running and nothing else was changed."; exit 1; }
  sudo cp "$api/bin/laynot" "$api/bin/laynot.old"
  sudo mv "$api/bin/laynot.new" "$api/bin/laynot"
  sudo mkdir -p "$api/www"
  sudo cp -r "$rel/www/." "$api/www/"
  sudo chmod -R a+rX "$api/www"
  sudo systemctl restart laynot-api
  sleep 3
  if ! sudo systemctl is-active laynot-api; then
    sudo cp "$api/bin/laynot.old" "$api/bin/laynot"
    sudo systemctl restart laynot-api || true
    echo "The new API did not start, so the old program is back. See: sudo journalctl -u laynot-api -n 40"
    exit 1
  fi
fi

echo "== Node server ($name)"
api_port="$(sudo sed -n 's/^PORT=//p' "$api/backend.env")"
secret="$(sudo sed -n 's/^BOT_API_SECRET=//p' "$api/backend.env")"
{ grep -vE '^(API_URL|BOT_API_SECRET)=' "$env" || true; printf '\nAPI_URL=http://127.0.0.1:%s\nBOT_API_SECRET=%s\n' "$api_port" "$secret"; } > "$keep/new.env"
cat "$keep/new.env" > "$env"    # keeps the file's owner and permissions
rm "$keep/new.env"
rm -rf "$dist.new" "$dist.old"
cp -r "$rel/app-dist" "$dist.new"
mv "$dist" "$dist.old" && mv "$dist.new" "$dist"
pm2 restart "$name" >/dev/null
up=""
for _ in $(seq 15); do
  sleep 1
  [ "$(curl -s -m 3 "http://127.0.0.1:$port/healthz" || true)" = ok ] && { up=1; break; }
done
if [ -z "$up" ]; then
  cat "$keep/server.env" > "$env"
  rm -rf "$dist" && mv "$dist.old" "$dist"
  pm2 restart "$name" >/dev/null
  echo "The Node server did not come up, so its old app and settings are back. See: pm2 logs $name --lines 40"
  echo "If it still fails, also go back to the previous code: git -C $root reflog"
  exit 1
fi
rm -rf "$dist.old"
echo "up on port $port"

echo "== nginx ($site)"
had_snippet=""; [ ! -f "$snippet" ] || { had_snippet=1; cp "$snippet" "$keep/nginx-snippet"; }
undo() {
  sudo cp "$keep/nginx-site" "$site"
  if [ -n "$had_snippet" ]; then sudo cp "$keep/nginx-snippet" "$snippet"; else sudo rm -f "$snippet" "$map"; fi
}
sudo mkdir -p "$ng/snippets"
sed "s/ADMIN_PATH/$path/g; s#root /opt/laynot/www;#root $api/www;#" "$root/deploy/nginx.conf.example" | sudo tee "$snippet" >/dev/null
printf 'map $http_upgrade $laynot_connection {\n    default upgrade;\n    %s close;\n}\n' "''" | sudo tee "$map" >/dev/null
grep -q 'snippets/laynot.conf' "$site" ||
  sudo sed -i -E "0,/^[[:space:]]*location[[:space:]]+\/[[:space:]]*\{/s##    include $snippet;\n\n&#" "$site"
if ! sudo nginx -t; then
  undo
  echo "nginx refused the new config. The old one is back and nothing was reloaded."
  exit 1
fi
sudo systemctl reload nginx
sleep 1

echo "== Check"
bad=0
check() {
  local got; got="$(curl -s -m 10 -o /dev/null -w '%{http_code}' "${@:3}" || true)"
  if [ "$got" = "$2" ]; then echo "ok    $1"; else echo "WRONG $1: got $got, expected $2"; bad=1; fi
}
check "Mini App" 200 "$url/"
check "API" 401 "$url/v1/categories"
check "internal API is hidden" 404 -X POST "$url/v1/internal/telegram/contact"
check "admin portal" 200 "$url/$path/"
echo "Admin portal: $url/$path/"
echo "Backup: $keep"
[ $bad = 0 ] && echo "Done" || { echo "Everything is running, but look at the lines marked WRONG"; exit 1; }
