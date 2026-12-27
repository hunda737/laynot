# Launch checklist

For the first production server. Production starts with an **empty database**: users, picks and approvals made on a local machine do not carry over.

## 1. Settings

- [ ] `backend/.env`: `ENV=prod`, `DATABASE_URL`, a new `JWT_SECRET`, `BOT_TOKEN`, `BOT_API_SECRET`, `ADMIN_TELEGRAM_IDS`, and `CORS_ORIGINS` with the Mini App and admin portal addresses. Leave `LOGIN_CODES` and `STAFF_ALERTS` out: in prod both default to the bot.
- [ ] `server/.env`: the same `BOT_TOKEN` and `BOT_API_SECRET`, plus `API_URL`, `WEBAPP_URL` and `MINIAPP_SHORT_NAME`.
- [ ] `app/.env.local`: `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_TG_BOT` and `EXPO_PUBLIC_TG_APP`, then rebuild the app. The last one must equal `MINIAPP_SHORT_NAME` and the short name in BotFather, or invite links open the wrong place.

## 2. People

- [ ] Every editor and admin has started the bot. It can't write to anyone who hasn't.
- [ ] The first admin can sign in to the portal ([steps](../backend/README.md#set-up-the-first-admin)).
- [ ] At least one more person is an editor (portal > Users).
- [ ] One named person keeps the Daily Challenge approved, with a named backup.
  - Responsible: ______________
  - Backup: ______________

## 3. Fill the first week

Do this after the server is up and **before** sharing the bot with players.

1. [ ] Load the questions: `laynot migrate up`, then `laynot seed seed/questions.json`. They arrive published. No day is filled.
2. [ ] In the portal, open **Daily**. For each of the 7 days, pick the questions by hand, or press **Auto-fill the week** to get drafts.
3. [ ] Read every day, change what you don't like, and press **Approve** on each one. A draft is not playable, and nothing approves it for you.
4. [ ] Run `laynot daily-check`. It must say **7 of the next 7 days are approved**.
5. [ ] Run `laynot daily-check --send`. Every editor and admin gets the message in Telegram.

If the launch slips, run step 4 again on the day. Days are counted from today, in Ethiopian time.

## 4. Before opening to players

- [ ] Play today's Daily Challenge from a phone.
- [ ] Send an invite of each kind (duel, league, room, friend, referral) to a second Telegram account and open it.
- [ ] Open one of those links in a normal browser. It shows **Open in Telegram**, and that opens the same invite.

## 5. Every week after

- [ ] Keep 7 days approved. The bot reminds staff at 09:00 when one of the next 3 days is not approved, and at 18:00 when today or tomorrow is not.
- [ ] Add daily questions. The starting 160 last about **14 days** before easy and medium ones repeat, so the "running low" reminder starts about a week after launch. At 10 a day, each week needs about 28 easy, 28 medium and 14 hard ones.
