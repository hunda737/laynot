# Progress: Telegram only, no SMS (issue #3)

Branch `games`. Nothing is committed, pushed or closed.

**Status:** code finished and tested locally. Waiting for the owner's test with the real bot.

## Plan

1. Go API: `LOGIN_CODES` setting, codes sent by the bot, staff only in Telegram mode. **Done**
2. App: no phone form in Live mode, "Open in Telegram" outside Telegram. **Done**
3. Admin portal: wording on the sign-in page. **Done**
4. Docs, including the first admin. **Done**
5. All suites, and an end-to-end run with `ENV=prod` and a fake Telegram. **Done**

## Done

- `LOGIN_CODES` replaces `SMS_PROVIDER` (an old `SMS_PROVIDER` line is ignored). Dev defaults to `console`, prod to `telegram`. Prod refuses `console`, and any `ENV` other than `dev` or `prod` is refused.
- In `telegram` mode the bot sends the code only to active staff with a linked Telegram account. Every other number gets the same answers and limits, and nothing is sent. Sending happens in the background, so response time doesn't depend on it.
- Phone codes can no longer create an account or link a phone in `telegram` mode.
- `ADMIN_PHONES` now also applies when someone signs in with Telegram, so a phone shared before it was listed works.
- Requests sent at the same moment for one phone can't get past the 1-a-minute limit.
- App: the live phone and code screens are removed. Demo keeps its pretend form (code 1234).
- Bot: no change needed.

## Test results

- Go: all packages pass, `go vet` clean. App: 245 of 245, typecheck and lint clean. Admin: 216 of 216, typecheck and lint clean. Bot: 99 of 99.
- End to end, real binary with `ENV=prod` and an old `SMS_PROVIDER=console`, throwaway schema (dropped), fake Telegram: started; an admin listed by Telegram ID shared a phone, got the code and opened the admin API; a player and an unknown number got `204` and no message; a blocked bot was logged by Telegram ID. No code, phone, token or secret in the log.
- Web build outside Telegram and the admin sign-in page checked in headless Edge. The app made no API calls when signed out.

## Blockers

None for the code.

**Settings mismatch to fix:** `EXPO_PUBLIC_TG_APP` in `app/.env.local` and `MINIAPP_SHORT_NAME` in `server/.env` are different, and the app's link (`t.me/laynot_bot/play`) is the same as the placeholder in `app/.env.example`. "Open in Telegram" may open the wrong place. Set `EXPO_PUBLIC_TG_BOT` and `EXPO_PUBLIC_TG_APP` to the real names from BotFather and rebuild the app.

Testing on a real phone needs the public https address for the Go API described in [progress-telegram-phone.md](progress-telegram-phone.md).

## Next: test by hand

First admin (also in [backend/README.md](../backend/README.md#set-up-the-first-admin)). To try this before production, set `LOGIN_CODES=telegram` in `backend/.env`; `ENV` can stay `dev`.

- [ ] Send `/id` to the bot, put the number in `ADMIN_TELEGRAM_IDS` in `backend/.env` (empty now), and restart the API.
- [ ] Open the Mini App from the bot in Live mode and share your phone number.
- [ ] In the admin portal enter that phone. **Key test: the code arrives in the bot chat** and signs you in.
- [ ] Enter a number that isn't staff's. The page looks the same and no message arrives.
- [ ] Have a second person share their phone, make them editor on the Users page, and have them sign in.
- [ ] Open the web app in a normal browser in Live mode. "Open in Telegram" opens your bot's Mini App.
- [ ] Have an Amharic speaker read the new texts (`openTg.*` in `app/src/i18n/am.ts`).

## Known limits

- Staff who block the bot can't get codes, and there is no other way into the portal in production.
- Someone who knows a staff number can use up its 5 codes an hour.
