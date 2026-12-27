# Deploying Laynot

One Ubuntu server with nginx. The Node server (bot and Mini App) is already there; this adds the Go API, Postgres and the admin portal.

```
https://APP_DOMAIN/        nginx -> Node server (PORT in server/.env)   Mini App + /api/event
https://APP_DOMAIN/v1/     nginx -> Go API on 127.0.0.1:8090
https://APP_DOMAIN/ADMIN_PATH/   nginx -> static files (admin portal)
```

`ADMIN_PATH` is a name you choose. Use one that is hard to guess, and don't write it in this public repo. It only keeps the page out of sight: what protects the portal is the sign-in code.

## If other services run on this server

They must keep running, so:

- pm2: only ever name our process (`pm2 restart NAME`). Never `pm2 restart all`, `pm2 kill` or `pm2 update`.
- nginx: change only our domain's file. Always run `sudo nginx -t` first, and only `reload`, never `restart`.
- Postgres: use the one that is there. We add our own user and database; don't restart it or change its settings.
- Don't run `apt upgrade`, change the system's Node version, or turn the firewall on: each can break the others.

## Before you start

- [ ] Issues #5 and #6 merged into `main`
- [ ] SSH access with sudo
- [ ] The name and folder of the Node server in pm2 (`pm2 ls`, then `pm2 describe NAME`)
- [ ] The Mini App short name in BotFather matches `MINIAPP_SHORT_NAME`
- [ ] Port 8090 is free: `sudo ss -ltnp | grep :8090` prints nothing

## 1. Back up what is there

In the server's Laynot folder, copy `server/.env`, `server/data/laynot.db` (reminders and bot players) and the current `app/dist` somewhere safe. The last one is your way back.

## 2. Build (on your computer)

```sh
APP_URL=https://APP_DOMAIN TG_BOT=your_bot TG_APP=shortname ADMIN_PATH=name deploy/build.sh
```

Copy `deploy/out` to the server.

## 3. Postgres and the API (first time)

In the uploaded folder:

```sh
sudo bash setup-api.sh /path/to/laynot/server/.env https://APP_DOMAIN
```

It creates the database, `/opt/laynot`, the settings (new secrets, plus the bot token and admin IDs from the Node server's `.env`), loads the questions and starts `laynot-api`. It stops before changing anything if a name or the port is taken. Nothing is public until step 5. Settings are in `/opt/laynot/backend.env`; [backend.env.example](backend.env.example) explains them.

To undo it: `sudo systemctl disable --now laynot-api`, then remove the service file, `/opt/laynot`, and the `laynot` database and user.

## 4. Node server and app

1. In the server's Laynot folder: `git pull` (the Node server reads code from `app/src`, so update the whole repo). Needs Node 24, or 22.22 or newer in the 22 line.
2. Replace `app/dist` with `out/app-dist`.
3. Add the lines from `server.env.additions` to `server/.env`. `BOT_API_SECRET` is the value in `/opt/laynot/backend.env`.
4. `pm2 restart NAME`, then `pm2 logs NAME --lines 30`.

Only one copy of the bot may run with a token. Don't run `npm start` with the production token on your computer.

## 5. nginx and the admin portal

Add the blocks from `nginx.conf.example`, then `sudo nginx -t && sudo systemctl reload nginx`. The existing certificate already covers everything.

## 6. Check

- [ ] `curl https://APP_DOMAIN/v1/categories` answers `401` with JSON, not an HTML page
- [ ] `curl -X POST https://APP_DOMAIN/v1/internal/telegram/contact` answers `404`
- [ ] Open the Mini App from the bot: you are signed in without a form
- [ ] Share your phone; then sign in to the admin portal with the code the bot sends
- [ ] Fill and approve at least 7 days of the Daily Challenge (see [the launch checklist](../docs/launch-checklist.md)), then check:

  ```sh
  sudo -u laynot bash -c 'cd /opt/laynot; set -a; . ./backend.env; ./bin/laynot daily-check'
  ```

- [ ] The hand tests listed in issues #1, #2, #3 and #6

## Backups

Add to `sudo crontab -e -u postgres`, and copy the files off the server from time to time:

```
0 3 * * * pg_dump -Fc laynot > /var/lib/postgresql/laynot-$(date +\%a).dump
```

## Moving to another domain later

Rebuild with the new `APP_URL`, then change `CORS_ORIGINS` in `backend.env`, `WEBAPP_URL` in `server/.env`, and the Mini App address in BotFather. Accounts and scores are in Postgres and move with it; anything kept only on a player's device stays behind.

## Going back

Restore the old `app/dist` and `server/.env`, check out the previous commit, restart the Node server, and remove the added blocks from nginx.
