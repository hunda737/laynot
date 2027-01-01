# Progress: Telegram phone + 18+ (issues #1, #2)

Branch `games`. Nothing is committed, pushed or closed.

**Status:** code finished and tested locally. Waiting for the owner's test on a real phone.

Rules: the number comes only from Telegram and can't be changed by the player. Name and 18+ can.

## Plan

1. Go API: `POST /v1/internal/telegram/contact` (shared secret), shared link/merge helper, phone lock, keep 18+ on merge. **Done**
2. Bot: receive the contact, check `contact.user_id == from.id`, pass it to the Go API, reply to the player. **Done**
3. App: "Complete your profile" inside Telegram, in place of the text-message form. **Done**
4. Docs, local settings, end-to-end check. **Done**

## Done

- Checked Telegram's docs: on accept, the client sends the contact to the bot; the app only gets sent/cancelled. Signed contact data is not documented, so the bot route is used.
- A Telegram account with a number refuses a different one (`409 phone_locked`), by text-message code or by a second share.
- Inside Telegram in Live mode the text-message sign-in is never shown, so it can't create a second account.
- Prompts on Home, Profile, Ranks, Prizes and the Daily result. Profile has "Edit profile" once the number is saved.
- `BOT_API_SECRET` added to `backend/.env` and `server/.env`, `API_URL` to `server/.env`. Values were not printed.

## Test results

- Final run: Go all packages pass (including 7 new contact tests), bot 99 of 99, app 239 of 239, typecheck and lint clean.
- End to end with a real Go server on a throwaway schema and simulated Telegram messages: own number saved with 18+, one user row, someone else's contact refused, different number refused, app token refused by the bot endpoint, number absent from the server log.
- Screens checked in headless Edge with a fake Telegram.

## Blockers

None for the code. The real-phone test needs these local settings first:

- The Go API needs a public https address. `EXPO_PUBLIC_API_URL` in `app/.env.local` is not https now, so a phone can't reach it.
- `CORS_ORIGINS` in `backend/.env` does not include the Mini App address (`WEBAPP_URL`).
- `API_URL` in `server/.env` is set to port 8080, the port in `backend/.env`. That port has been taken by another program on this machine before. If you run the API on another port, change `API_URL` too.

## Next: test on a real phone

Set up:

1. Start the Go API: `cd backend`, `go run ./cmd/laynot serve`.
2. Give it a public https address, for example `cloudflared tunnel --url http://localhost:8080`.
3. Put that address in `EXPO_PUBLIC_API_URL`, add the Mini App address to `CORS_ORIGINS`, and restart the API.
4. Build the app: `cd app`, `npx expo export -p web`. Then start the bot: `cd server`, `npm start`. Its start message must show the Go API address.

Check, on Android and on an iPhone if possible:

- [ ] Open the Mini App from the bot. Home shows "Add your phone" under your name.
- [ ] Tap it, tick 18+, tap "Share my phone number", and agree. The screen closes within a few seconds and the bot says the number is saved. **This is the key test: it shows the bot really receives the contact.**
- [ ] Profile shows the number. Prizes shows "18 or older" ticked. The admin portal shows one account, with both Telegram and the phone.
- [ ] "Edit profile": the number is locked; name and 18+ can be changed and are kept after reopening.
- [ ] With another Telegram account, decline. The app says the number was not shared and still works.
- [ ] In the bot chat, send someone else's contact card. The bot refuses it.
- [ ] Merge (optional, can't be undone): use a number that already has a phone-only account. You end up on that older account.

## Known limits

- A merge moves Daily attempts and question reports only, as `/v1/me/phone/verify` already did. Coins, XP, friends, leagues, duels, prizes and referrals stay on the closed Telegram account.
- A Telegram number can be out of date, so someone who no longer owns a SIM could merge into the new owner's phone-only account.
- Only Ethiopian mobile numbers are accepted.
- Prize rules still count a name as "signed up"; a phone is not required to win.
