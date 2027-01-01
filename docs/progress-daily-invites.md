# Progress: invite links (#6) and Daily Challenge approvals (#5)

Branch `games`. Nothing is committed, pushed or closed.

**Status:** code finished and tested locally. Waiting for the owner's hand tests.

## Plan

1. Go API: approval reminders and `daily-check` (#5). **Done**
2. App: never the fake in Live, sign-in gate, referrals that survive (#6). **Done**
3. Docs: [launch checklist](launch-checklist.md), README, `.env.example`. **Done**
4. All suites and an end-to-end run. **Done**

## Done: #5

- The Go API reminds editors and admins through the bot. It never picks or approves a day.
  - 09:00: one of the next 3 days is not approved. 18:00: today or tomorrow is not approved.
  - At most once in 7 days: under 7 days of fresh questions left at some level.
- Goes to active editors and admins, and to `ADMIN_TELEGRAM_IDS` before their first sign-in. Sent once even with restarts or two servers (new table `staff_alerts`, migration 0012); tried again if Telegram was down.
- `STAFF_ALERTS`: `console` in dev (log only), `telegram` in prod.
- `laynot daily-check` shows the next 7 days and the questions left. `--send` also messages staff now.
- **First week after deploy:** production starts empty. Load the questions with `seed`, fill the 7 days in the portal (by hand, or Auto-fill for drafts), approve each day, then check with `daily-check`. Steps are in the [launch checklist](launch-checklist.md).

## Done: #6

- In Live mode, friends, leagues, duels, rooms and referrals always use the real server. Solo play while signed out still stays on the device, as before.
- Those screens wait for sign-in. Signed out, they show "Open in Telegram" with the invite in the link and the code as text.
- A referral is saved on the device first and claimed after sign-in; it is kept if the connection or server fails.
- In Live, league and duel screens accept a pasted link or whole message, not only the bare code.
- Two more ways invites got lost, fixed: a busy server (429 or 5xx) counted as signed out, and a second invite in the same browser session was ignored.

## Test results

- Go: all packages pass (151 of 151 in `server`), `go vet` clean.
- App: 274 of 274, typecheck and lint clean. Admin: 216 of 216, typecheck and lint clean. Bot: 99 of 99.
- End to end, real binary with `ENV=prod`, throwaway schema (dropped), fake Telegram, headless Edge:
  - Empty database: reminder sent. Seven days approved through the API: no more reminders. `daily-check --send` arrived.
  - Signed out in a browser: all 5 kinds show the right Telegram link and call no API.
  - With signed test launch data: duel, league, friend, room and referral all reach the server. A referral blocked on the first launch is claimed on the next.

## Blockers

None for the code.

- **Settings to check:** `EXPO_PUBLIC_TG_APP` in `app/.env.local` and `MINIAPP_SHORT_NAME` in `server/.env` are still different. Invite links use the first one, so both must be the short name shown in BotFather. Then rebuild the app.
- About 14 days of daily questions before easy and medium ones repeat. The "running low" reminder will start about a week after launch.

## Next: test by hand

- [ ] Run `go run ./cmd/laynot daily-check` in `backend/`, and approve days in the portal until it says 7 of 7.
- [ ] Set `STAFF_ALERTS=telegram` in `backend/.env`, then run `daily-check --send`. The message arrives in Telegram for every editor and admin. While this is set, a running API also sends the real reminders.
- [ ] Rebuild the app, then send each kind of invite (duel, league, room, friend, referral) from one Telegram account to another and open it. This needs the public https address described in [progress-telegram-phone.md](progress-telegram-phone.md).
- [ ] Open an invite in a normal browser. "Open in Telegram" opens your bot with the same invite.
- [ ] Have an Amharic speaker read `openTg.inviteBody`, `openTg.code`, `openTg.reopen` and `openTg.social` in `app/src/i18n/am.ts`.
- [ ] Choose who is responsible for approvals, and a backup ([launch checklist](launch-checklist.md#2-people)).
