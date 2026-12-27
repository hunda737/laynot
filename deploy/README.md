# Deploying Laynot

One Ubuntu server with nginx. The Node server (bot and Mini App) is already there; this adds the Go API, Postgres and the admin portal.

```
https://APP_DOMAIN/        nginx -> Node server (PORT in server/.env)   Mini App + /api/event
https://APP_DOMAIN/v1/     nginx -> Go API on 127.0.0.1:8090
https://ADMIN_DOMAIN/      nginx -> static files (admin portal)
```

## Before you start

- [ ] Issues #5 and #6 merged into `main`
- [ ] SSH access with sudo
- [ ] How the Node server runs now (`pm2 ls`, or `systemctl list-units | grep -i laynot`) and which folder it is in
- [ ] A DNS record for the admin portal
- [ ] The Mini App short name in BotFather matches `MINIAPP_SHORT_NAME`
- [ ] Ports 8090 and 5432 closed to the internet (`sudo ufw status`)

## 1. Back up what is there

In the server's Laynot folder, copy `server/.env`, `server/data/laynot.db` (reminders and bot players) and the current `app/dist` somewhere safe. The last one is your way back.

## 2. Build (on your computer)

```sh
APP_URL=https://APP_DOMAIN TG_BOT=your_bot TG_APP=shortname deploy/build.sh
```

Copy `deploy/out`, `deploy/*.example`, `deploy/server.env.additions` and `deploy/laynot-api.service` to the server.

## 3. Postgres and the API (first time)

```sh
sudo apt install postgresql
sudo -u postgres createuser --pwprompt laynot
sudo -u postgres createdb -O laynot laynot

sudo useradd --system --no-create-home laynot
sudo mkdir -p /opt/laynot/bin /opt/laynot/admin
sudo cp out/bin/laynot /opt/laynot/bin/ && sudo chmod +x /opt/laynot/bin/laynot
sudo cp out/questions.json /opt/laynot/
sudo cp backend.env.example /opt/laynot/backend.env   # then fill it in
sudo chown laynot: /opt/laynot/backend.env && sudo chmod 600 /opt/laynot/backend.env

sudo cp laynot-api.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now laynot-api
journalctl -u laynot-api -n 30        # migrations applied, no errors

# load the question bank
sudo -u laynot bash -c 'set -a; . /opt/laynot/backend.env; /opt/laynot/bin/laynot seed /opt/laynot/questions.json'
```

## 4. Node server and app

1. In the server's Laynot folder: `git pull` (the Node server reads code from `app/src`, so update the whole repo). Needs Node 24 or newer.
2. Replace `app/dist` with `out/app-dist`.
3. Add the lines from `server.env.additions` to `server/.env`.
4. Restart the Node server the way it runs today.

Only one copy of the bot may run with a token. Don't run `npm start` with the production token on your computer.

## 5. nginx and the admin portal

```sh
sudo cp -r out/admin/. /opt/laynot/admin/
```

Add the blocks from `nginx.conf.example`, then `sudo nginx -t && sudo systemctl reload nginx`. For the admin certificate: `sudo certbot --nginx -d ADMIN_DOMAIN`.

## 6. Check

- [ ] `curl https://APP_DOMAIN/v1/categories` answers `401` with JSON, not an HTML page
- [ ] `curl -X POST https://APP_DOMAIN/v1/internal/telegram/contact` answers `404`
- [ ] Open the Mini App from the bot: you are signed in without a form
- [ ] Share your phone; then sign in to the admin portal with the code the bot sends
- [ ] Fill and approve at least 7 days of the Daily Challenge (see [the launch checklist](../docs/launch-checklist.md)), then check:

  ```sh
  sudo -u laynot bash -c 'set -a; . /opt/laynot/backend.env; /opt/laynot/bin/laynot daily-check'
  ```

- [ ] The hand tests listed in issues #1, #2, #3 and #6

## Backups

Add to `sudo crontab -e -u postgres`, and copy the files off the server from time to time:

```
0 3 * * * pg_dump -Fc laynot > /var/lib/postgresql/laynot-$(date +\%a).dump
```

## Going back

Restore the old `app/dist` and `server/.env`, check out the previous commit, restart the Node server, and remove the `/v1/` blocks from nginx.
