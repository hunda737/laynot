#!/usr/bin/env bash
# First-time setup of the Go API on the server. Run it from the uploaded folder:
#
#   sudo bash setup-api.sh /path/to/laynot/server/.env https://app.example.com
#
# It adds a Postgres user and database, /opt/laynot, a system user and one service, all named laynot or
# laynot-api. It doesn't touch pm2, nginx, the Postgres settings or anything else on the server, and stops
# before changing anything if one of its names is already taken. No secret is printed.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run it with sudo"; exit 1; }
bot_env="${1:?give the path of the Node server .env}"
app_url="${2:?give the public https address of the app}"
port=8090
dir=/opt/laynot
unit=/etc/systemd/system/laynot-api.service
cd "$(dirname "$(readlink -f "$0")")"
bot_env="$(cd "$OLDPWD" && readlink -f "$bot_env")"

stop() { echo "Stopped, nothing was changed: $1"; exit 1; }
sql() { (cd / && sudo -u postgres psql -X -v ON_ERROR_STOP=1 -qtA "$@"); }
setting() { sed -n "s/^$1=//p" "$bot_env" | tail -1 | tr -d '\r"' | sed "s/[[:space:]]*\$//;s/^'//;s/'\$//"; }

for f in bin/laynot questions.json laynot-api.service www; do [ -e "$f" ] || stop "$f is missing from this folder"; done
[ -f "$bot_env" ] || stop "$bot_env does not exist"
token="$(setting BOT_TOKEN)"; admins="$(setting ADMIN_IDS)"
[ -n "$token" ] || stop "BOT_TOKEN is empty in $bot_env"
[ -n "$admins" ] || stop "ADMIN_IDS is empty in $bot_env"
[ ! -e "$dir" ] || stop "$dir already exists"
[ ! -e "$unit" ] || stop "$unit already exists"
[ -z "$(ss -Hltn "sport = :$port")" ] || stop "port $port is in use"
[ "$(sql -c "SELECT count(*) FROM pg_roles WHERE rolname = 'laynot'")" = 0 ] || stop "Postgres already has a user named laynot"
[ "$(sql -c "SELECT count(*) FROM pg_database WHERE datname = 'laynot'")" = 0 ] || stop "Postgres already has a database named laynot"

echo "== Files"
id laynot >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin laynot
install -d "$dir" "$dir/bin"
install -m 755 bin/laynot "$dir/bin/laynot"
install -m 644 questions.json "$dir/questions.json"
cp -r www "$dir/www" && chmod -R a+rX "$dir/www"

echo "== Database"
password="$(openssl rand -hex 24)"
sql <<<"CREATE ROLE laynot LOGIN PASSWORD '$password';"
sql -c "CREATE DATABASE laynot OWNER laynot"

echo "== Settings"
install -m 600 -o laynot -g laynot /dev/null "$dir/backend.env"
cat > "$dir/backend.env" <<EOF
ENV=prod
PORT=$port
BIND_HOST=127.0.0.1
DATABASE_URL=postgres://laynot:$password@127.0.0.1:5432/laynot?sslmode=disable
JWT_SECRET=$(openssl rand -hex 32)
BOT_TOKEN=$token
BOT_API_SECRET=$(openssl rand -hex 32)
ADMIN_TELEGRAM_IDS=$(tr -d '[:space:]' <<<"$admins")
CORS_ORIGINS=$app_url
TRUST_PROXY=true
DAILY_TZ=Africa/Addis_Ababa
LOGIN_CODES=telegram
STAFF_ALERTS=telegram
EOF

echo "== Questions"
sudo -u laynot bash -c "cd $dir && set -a && . ./backend.env && ./bin/laynot seed questions.json"

echo "== Service"
install -m 644 laynot-api.service "$unit"
systemctl daemon-reload
systemctl enable --now laynot-api
sleep 3
systemctl is-active laynot-api || { journalctl -u laynot-api -n 30 --no-pager; exit 1; }
code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/v1/categories")"
[ "$code" = 401 ] || { echo "The API answered $code, expected 401"; exit 1; }
ss -ltn "sport = :$port"
echo "Done: the API runs on 127.0.0.1:$port. Next: the Node server, then nginx (see the guide)."
