# Deploying Laynot

One Ubuntu server with nginx. The Node server (bot and Mini App) is already there; this adds the Go API, Postgres and the admin portal.

```
https://APP_DOMAIN/        nginx -> Node server (PORT in server/.env)   Mini App + /api/event
https://APP_DOMAIN/v1/     nginx -> Go API on 127.0.0.1:8090
https://APP_DOMAIN/ADMIN_PATH/   nginx -> static files (admin portal)
```

`ADMIN_PATH` is a name you choose. Use one that is hard to guess, and don't write it in this public repo. It only keeps the page out of sight: what protects the portal is the password (or the sign-in code from the bot), so choose a strong one.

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
- [ ] `git status` in that folder shows no local changes
- [ ] The Mini App short name in BotFather matches `MINIAPP_SHORT_NAME`
- [ ] Port 8090 is free: `sudo ss -ltnp | grep :8090` prints nothing

## Updating (after the first release)

On the server, in the Laynot folder, as the user that owns the pm2 process:

```sh
bash deploy/update.sh PM2_NAME APP_DOMAIN
```

[update.sh](update.sh) pulls the code, installs packages, builds, updates the database and restarts Laynot. It builds at low priority so other services keep their speed, and uses the system's Go or downloads its own copy into `~/.laynot`. Steps 1 and 2 below are for the first release, or for building on your computer instead.

## 1. Build (on your computer)

```sh
APP_URL=https://APP_DOMAIN TG_BOT=your_bot TG_APP=shortname ADMIN_PATH=name deploy/build.sh
```

These built files are not in git, so copy them. Remove an old `laynot-release` folder on the server first.

```sh
scp -r deploy/out USER@SERVER:laynot-release
```

## 2. Release (on the server)

In the server's Laynot folder, as the user that owns the pm2 process:

```sh
git pull --ff-only
bash deploy/release.sh ~/laynot-release PM2_NAME APP_DOMAIN
```

[release.sh](release.sh) backs up the settings, app, bot database and nginx file to `~/laynot-backups`, then updates the Go API, the Node server and our nginx file, and checks the public addresses. The first time, it runs [setup-api.sh](setup-api.sh), which creates the Postgres database, `/opt/laynot`, the settings and the `laynot-api` service. Both stop before changing anything if something isn't as expected.

The Node server needs Node 24, or 22.22 or newer in the 22 line. Only one copy of the bot may run with a token, so don't run `npm start` with the production token on your computer.

## 3. Check

- [ ] `curl https://APP_DOMAIN/v1/categories` answers `401` with JSON, not an HTML page
- [ ] `curl -X POST https://APP_DOMAIN/v1/internal/telegram/contact` answers `404`
- [ ] Open the Mini App from the bot: you are signed in without a form
- [ ] Sign in to the admin portal. On the first release only, set the password first (below); updates keep it
- [ ] Fill and approve at least 7 days of the Daily Challenge (see [the launch checklist](../docs/launch-checklist.md)), then check:

  ```sh
  sudo -u laynot bash -c 'cd /opt/laynot; set -a; . ./backend.env; ./bin/laynot daily-check'
  ```

- [ ] The hand tests listed in issues #1, #2, #3 and #6

## The portal password

On the server. It asks for the password twice and doesn't show it. `admin` is the username:

```sh
sudo -u laynot bash -c 'cd /opt/laynot; set -a; . ./backend.env; ./bin/laynot set-password admin'
```

The first time, this creates a new admin account. After that it changes the password, for example when it is forgotten. Give other staff their own login on the portal's Users page.

## Backups

Add to `sudo crontab -e -u postgres`, and copy the files off the server from time to time:

```
0 3 * * * pg_dump -Fc laynot > /var/lib/postgresql/laynot-$(date +\%a).dump
```

## Moving to another domain later

Rebuild with the new `APP_URL`, then change `CORS_ORIGINS` in `backend.env`, `WEBAPP_URL` in `server/.env`, and the Mini App address in BotFather. Accounts and scores are in Postgres and move with it; anything kept only on a player's device stays behind.

## Going back

From the newest folder in `~/laynot-backups`: put `server.env` back as `server/.env`, `app-dist` as `app/dist`, and `nginx-site` as our file in `/etc/nginx/sites-available`. Check out the previous commit (`git reflog`), `pm2 restart PM2_NAME`, then `sudo nginx -t && sudo systemctl reload nginx`. The previous Go program is `/opt/laynot/bin/laynot.old`.
