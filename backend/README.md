# Laynot backend (Go)

The Go API for accounts, questions and the game engine: the Daily Challenge, Topic Play, each player's lives, coins and XP, the five daily mini-games' earn and spend rules, and the weekly prizes and their sponsors. It runs alongside the Node bot in `../server`, which still handles the Telegram bot, reminders and broadcasts until those are ported.

The Mini App doesn't call it yet: it still plays from its own bundled questions. See [App cutover notes](#app-cutover-notes).

## Setup

Requires Go 1.25+ and PostgreSQL 14+.

```sh
createdb -h localhost -U postgres laynot
createdb -h localhost -U postgres laynot_test      # for go test
cp .env.example .env                              # then fill in the password, JWT_SECRET, BOT_TOKEN

go run ./cmd/laynot migrate up
go run ./cmd/laynot seed seed/questions.json      # 10 categories, 978 questions; safe to re-run
go run ./cmd/laynot serve                         # also applies pending migrations
go run ./cmd/laynot promote <userID> admin        # first admin (or list them in ADMIN_PHONES / ADMIN_TELEGRAM_IDS)
go run ./cmd/laynot set-password admin            # a portal login; asks for the password
go run ./cmd/laynot daily-check                   # which of the next 7 days are approved, and the questions left
```

### Portal logins

Editors and admins sign in to the admin portal with a username and password, or with a code from the bot (below). Players never have a password.

- `laynot set-password admin` asks for a password without showing it. A new username becomes a new admin account; an existing one gets the new password, which is also how you recover a forgotten one. `laynot set-password hanna 42` gives the staff account 42 the login instead. There is no default password.
- Admins set, change and remove other people's logins on the Users page. Everyone can change their own at the top of the portal.
- Passwords are 10 to 128 characters and stored as PBKDF2-SHA256 with 600,000 rounds. Five wrong ones for a username from one address mean a 15 minute wait there; the wider limits are 20 per address and 50 per username.
- Changing a password ends the account's other sessions: they can't be renewed, so they stop within 15 minutes. Demoting someone to player, or closing the account, removes the login. A ban blocks it.

### Sign-in codes (no SMS)

Players sign in only with Telegram's signed launch data. Phone codes are for the admin portal, and `LOGIN_CODES` says how they travel:

| `LOGIN_CODES` | |
| --- | --- |
| `console` | The default in dev. Codes go to the server log, for any phone. Refused when `ENV=prod` |
| `telegram` | The default in prod. The bot (`BOT_TOKEN`) sends the code to the Telegram account that shared that phone, if it is active staff: an editor, an admin, or listed in `ADMIN_PHONES` / `ADMIN_TELEGRAM_IDS`. Any other number gets the same answers and limits, and nothing is sent. Codes never reach the log |

### Set up the first admin

1. Put the same `BOT_API_SECRET` in `backend/.env` and `server/.env`, and the address of this API in `API_URL` in `server/.env`. Without them the bot can't hand over your phone number.
2. Send `/id` to the bot. Put that number in `ADMIN_TELEGRAM_IDS` in `backend/.env` (or your phone in `ADMIN_PHONES`), then restart the API.
3. Open the Mini App from the bot, in Live mode, and tap **Share my phone number**. If it was already open, close and reopen it.
4. In the admin portal, enter that phone number. The code arrives in your chat with the bot.

For everyone after that: they do step 3, then an admin sets their role on the portal's Users page.

If no code arrives, check that you have started the bot and not blocked it, and look for `could not send a sign-in code by Telegram` in the API log.

### Reminders to staff

`laynot serve` checks every 10 minutes and reminds editors and admins in Telegram. It only reminds: nothing is ever picked or approved for them. Times are in `DAILY_TZ`.

| When | What |
| --- | --- |
| From 09:00, once a day | Any of the next 3 days, today included, is not approved |
| From 18:00, once a day | Today or tomorrow is still not approved |
| From 09:00, at most once in 7 days | Some level has fewer than 7 days of fresh questions left: published, reserved for daily, not scheduled, and not used in the last 90 days |

It goes to active editors and admins with a Telegram account, and to `ADMIN_TELEGRAM_IDS` even before their first sign-in. Each person must have started the bot. `staff_alerts` keeps a restart or a second server from repeating one; if nobody could be reached because Telegram was down, it tries again at the next check.

`STAFF_ALERTS=console` (the default in dev) writes them to the log, and `telegram` (the default in prod) sends them. `laynot daily-check` prints the state at any time, and `laynot daily-check --send` also sends it to the staff now.

For a new server, see the [launch checklist](../docs/launch-checklist.md).

### Refreshing the question seed from the app

The app's TypeScript bank (`app/src/data/bank`) is still the source the seed file comes from. After changing it, run from the repo root:

```sh
node --import ./server/src/register.js app/scripts/export-questions.mjs
```

This rewrites `seed/questions.json`. The server no longer mirrors the app's daily picker, so there is nothing else to keep in step. Then run `seed` again, adding `--overwrite` to replace existing questions' content. Once editors work in the admin API, the database becomes the source of truth instead.

A release only runs migrations, so questions added to the bank later reach a live database through one (`0016_pictures` and `0017_more_flags_capitals` do this for Flags and Capital Cities).

## Tests

```sh
go test ./...
```

Tests that need Postgres use `TEST_DATABASE_URL`. Each test creates and drops its own schema, and these tests are skipped when the variable is unset.

**Load test.** A room of 200 over real WebSockets: a slow fill, then a full game with every answer sent at the same moment. It is behind a build tag, so `go test ./...` never runs it. It reports the time to each result, the data per player, dropped players and unpaid coins.

```sh
go test -tags load -run TestLoad -v ./internal/server                    # LOAD_PLAYERS=100 for a smaller room
GOMAXPROCS=1 go test -tags load -run TestLoad -v ./internal/server       # one core, like a small server
LOAD_APP=old go test -tags load -run TestLoad -v ./internal/server       # phones that get whole lists in the lobby
```

## API

Every endpoint takes and returns JSON. Errors look like `{"error": {"code": "...", "message": "..."}}`. Endpoints marked 🔒 need `Authorization: Bearer <accessToken>`.

### Auth & account

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/v1/auth/telegram` | `{initData}` from the Mini App → session |
| POST | `/v1/auth/otp/request` | For staff. `{phone}` (Ethiopian mobile, any common format) → 204 whether or not a code was sent, see [Sign-in codes](#sign-in-codes-no-sms). Limits: 1/min and 5/hour per phone, 20/hour per IP |
| POST | `/v1/auth/otp/verify` | `{phone, code}` → session. With `LOGIN_CODES=telegram`, staff only and never a new account; with `console` the account is created on first sign-in |
| POST | `/v1/auth/password` | For staff. `{username, password}` → session. `401 login_invalid` for every wrong combination, `429 rate_limited` after too many |
| POST | `/v1/auth/refresh` | `{refreshToken}` → new session. The old token stops working, and replaying it revokes the whole session family |
| POST | `/v1/auth/logout` | `{refreshToken}` |
| GET/PATCH/DELETE 🔒 | `/v1/me` | PATCH `{displayName, lang, tzOffset, adult}`. DELETE closes the account and clears personal data |
| PUT 🔒 | `/v1/me/password` | Editors and admins. `{currentPassword, newPassword}`, or `{username, newPassword}` the first time → new session; all others end. `400 password_wrong`, `password_weak` or `username_invalid`, `409 username_taken` |
| POST 🔒 | `/v1/me/phone/request`, `/v1/me/phone/verify` | Link a phone. If an account without Telegram already owns the phone, this Telegram sign-in moves onto it (`merged: true`). On an account with a Telegram sign-in a saved number is final: `409 phone_locked`. Off with `LOGIN_CODES=telegram`: `403 phone_codes_off` |
| POST | `/v1/internal/telegram/contact` | For the bot only: `{telegramId, phone}` with `Authorization: Bearer <BOT_API_SECRET>` → `{status: linked \| already_linked \| merged}`. Same merge rule as above; never creates an account. `400 phone_invalid`, `403 banned`, `404 account_not_found`, `409 phone_in_use` or `phone_locked`, `503` when the secret is not set |

A session is `{accessToken (15 min), refreshToken (30 days), user, isNew}`.

### Questions (player) 🔒

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/categories` | No sign-in. In the order staff chose. Each has `name`, `icon`, `color`, `servable` and `playable` (30 servable questions or more). A copy of the app that sends `categories=1` also gets the ones hidden later, with `hidden: true`, to name old results |
| GET | `/v1/practice?category=&level=easy\|medium\|hard\|mixed&n=5` | For unranked modes. Uses the app's shape, with the first choice correct. Leaves out today's daily questions |
| POST | `/v1/questions/{id}/report` | `{reason: wrong_answer\|typo\|unclear\|offensive\|other, note}` |
| GET | `/v1/daily` | Today's state, plus the waiting question if there is one. `status` is `unavailable` (with `total: 0`) when an editor hasn't filled and approved today, so the app can say so |
| POST | `/v1/daily/next` | Serves the next question and starts its 20s clock. The response never says which choice is correct. `409 daily_unavailable` when today isn't approved |
| POST | `/v1/daily/answer` | `{idx, pick, clientMs?}`, where `pick` is the display index or null. Returns the mark, `correctPick`, points, the time that was scored, and the fact |
| GET | `/v1/daily/leaderboard?day=` | Top 50 for the day (default today) and the caller's own rank. Ordered by score, then total time. Flagged attempts are left out, but a flagged player still sees a rank so the flag isn't given away |
| GET | `/v1/weekly/leaderboard?week=` | The weekly board: each player's best 5 daily scores added together (so one missed day doesn't ruin a week), then ordered by the time those days took. `week` is any `YYYY-MM-DD` inside the wanted Monday-to-Sunday week (default this week); a week that hasn't started is `400 week_invalid`. Returns `weekStart`, `weekEnd`, `final` (the week is over), `players`, the top 50 and the caller's own line. Each line carries `daysPlayed` (finished days, counted or not). Flagged attempts and banned players are left out, but a flagged player still sees a rank, worked out from their own full record. Each line also says `prizeEligible` (see [Prizes](#prizes-)), but only to staff and on the caller's own line, so players can't read each other's age declaration |

### Pictures

A question can carry one picture, named by `picture`: a key made from the image's bytes, so no file name or URL gives the answer away. Alt text is the same generic sentence everywhere. A Flags question can't be published without one.

- **Built-in flags** (195) come from [flag-icons](https://github.com/lipis/flag-icons) (MIT, `internal/picture/flags/LICENSE`), rendered to 640px PNGs by `app/scripts/build-flags.mjs`. The app keeps the same files in `app/assets/flags`.
- **Built-in logos** (140) come from [Simple Icons](https://github.com/simple-icons/simple-icons) (CC0), and 11 Ethiopian ones from Wikimedia Commons (`internal/picture/logos/CREDITS.md`), built by `app/scripts/build-logos.mjs`; 40 more Ethiopian ones come from the companies' own sites and apps (`build-logos-ethiopia.mjs`). The trademarks stay their owners'.
- **Uploads** are JPG or PNG, read from the bytes, at most 2 MB, each side 100 to 4000px, no more than 4:1. The file name is dropped. They can also be given as a web link: the server downloads the picture once and keeps its own copy, so nothing is loaded from the link later. Only public addresses on ports 80 and 443 are opened, at most 15 seconds and 5 redirects. The portal and the app show them; the bot never posts them.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/pictures/{key}` | No sign-in (`<img>` can't send headers). Cached for good |
| GET 🔒 | `/v1/admin/pictures/flags` | Editor or admin. The built-in flags and their keys |
| POST 🔒 | `/v1/admin/pictures` | Editor or admin. The image as the raw body → `{key}` |
| POST 🔒 | `/v1/admin/pictures/link` | Editor or admin. `{url}` → `{key}`. `400 image_link_invalid` says what is wrong with the link, `image_invalid` with the picture |

**Older apps.** An app says it can show pictures with `?pictures=1` on every call and on the room socket. Without it, Topic Play, practice and new duels and rooms leave picture questions out, Flags isn't listed, and `capitals` is sent as `geography`. A Daily, duel, room or round that already holds a picture question answers `410 update_required`; no other question is swapped in.

### Topic Play 🔒

Rounds of 10 questions from one category, picked per player. Lives, coins and XP are held on the server.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/topics` | Every category players can see, and hidden ones this player has played, with this player's `level`, `xp`, `accuracy`, `streak`, `playable` and `unseenLeft` |
| POST | `/v1/topics/{category}/rounds` | `{mode?: auto\|easy\|medium\|hard}` (default `auto`). Returns the round in progress if there is one (`resumed: true`), else a new one: `{roundId, idx, total, items: [{questionId, level, text, choices}], wallet}`. Choices are shuffled per round and **never include the answer**. `409 no_lives` carries `details.nextLifeAt`. `409 category_unavailable` below 30 servable questions. `429 category_rest` after 150 answers in one category in a day |
| POST | `/v1/rounds/{id}/answer` | `{idx, pick, requestId}`. `pick` is the display position or null for "time ran out". Only the current question can be answered. A retry with the same `requestId` returns the stored result and costs nothing. Returns the mark, `correctPick`, fact, `xp`, `coins`, `wallet`, level change, and on the last question a `summary`, any `nudge`, and the `next` round |
| POST | `/v1/rounds/{id}/hint` | `{type: fifty\|skip, requestId}`. `fifty` (30 coins) returns two wrong display positions to hide. `skip` (50 coins) moves on without losing a life or earning anything. `402 not_enough_coins` |
| POST | `/v1/rounds/{id}/double` | `{requestId}`. After a rewarded ad, pays the finished round's coins a second time. Once per round, and counts towards the daily ad cap |

### Wallet 🔒

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/wallet` | `{lives, maxLives, nextLifeAt, coins, xp, adsLeft}`. Starts at 5 lives and 50 coins. One life refills every 30 minutes, also while the app is closed |
| POST | `/v1/wallet/ad-reward` | `{requestId}`. +1 life for a watched rewarded ad, up to 5 a day. The app reports the ad; until an ad network confirms it server-side the daily cap is the only protection |
| POST | `/v1/wallet/sponsored-refill` | Fills the hearts, once a day |

### Mini-games 🔒

The five daily mini-games earn and spend through this wallet. Game ids are the app's `GameId`: `blitz`, `groups`, `player`, `wordle-en` and `wordle-am`. The app has no separate "Fidel" game: it is the Amharic Wordle, `wordle-am`. Unknown ids are `404 game_unknown`. The rules are constants at the top of `internal/minigame/model.go`, each with a comment pointing at the app file it mirrors.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/games` | Today's state (the server's day, in `DAILY_TZ`): `{day, pointsCap, pointsToday, pointsLeft, coinsPerSolve, games: [{id, maxPoints, costs, played, solved, points, counted, coins}], practice: {winsPaidToday, winsPaidMax, reward}, wallet}`. `counted` is how many of a game's points count under the daily cap |
| POST | `/v1/games/{game}/spend` | `{kind, requestId}`. Blitz sells `time` (20 coins) and `skip` (15), Groups `hint` (40), Player `choices` (25), each Wordle `hint` (30). `400 spend_invalid` for a kind the game doesn't sell, `402 not_enough_coins` with `details: {coins, cost}`. Returns `{applied, wallet}`; a retry with the same `requestId` is `applied: false` and costs nothing |
| POST | `/v1/games/{game}/result` | `{points, solved, requestId}` for a finished daily game. The first result of a game each day pays 15 coins if solved. A failed or abandoned game pays nothing but uses up the day. Any later result for that game and day returns the stored one with `replayed: true` and pays nothing. `400 result_invalid` for points the game can't score. Returns `{game, day, points, solved, coins, counted, pointsToday, replayed, wallet}` |
| POST | `/v1/games/{game}/practice` | `{requestId}`. Practice stakes 1 life. Returns `{practiceId, status: "open", wallet}`; a retry returns the same session without staking again. `409 no_lives` with `details.nextLifeAt` |
| POST | `/v1/games/{game}/practice/{id}/result` | `{won}`. Closes the session once, for its owner only (`404` otherwise). A win gives the life back and pays 10 coins, unless the player already has 10 paid practice wins that day (then the life still comes back, `capped: true`, no coins). A loss pays nothing and the life stays lost. Calling it again returns the stored outcome |

**Points and the daily cap.** Each game scores the points the app does (Blitz up to 450, Groups 100, Player 60, each Wordle 120). Up to 400 points a day count, across all games together, in the order the results arrived, so `counted` can be less than `points`. The raw points are stored, so the cap can be retuned. Coins are not limited by the cap, only by one result per game per day (at most 75 coins a day), as in the app.

**What the server checks.** The puzzles, answers and daily rotation live only in the app bundle, so the server can't recompute a result. It accepts the phone's claim and bounds it: the points must be a value the game can score (Groups: 20, 40, 60, 80 or 100 when solved, 0 when not; Blitz: a multiple of 10 up to 450, at least 100 when solved), one result per game per day, a fixed payout for a solve, the cap above, and the practice cap. See Known limits.

Everything goes through the wallet and shows in `wallet_ledger`: `game_<game>_<kind>` for spends (for example `game_blitz_skip`, `game_wordle_en_hint`), `game_daily`, `game_practice_stake`, `game_practice_refund` and `game_practice_win`. Request ids are kept per game and kind, so reusing an id from `/rounds/{id}/hint` or `/wallet/ad-reward` can't turn a game spend into a free retry.

### Prizes 🔒

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/prizes` | This week's prize and where the caller stands: `{weekStart, weekEnd, sponsor, amounts, minDays, eligibility: {signedUp, adult, enoughDays, daysPlayed, eligible}, claimable}`. `claimable` is the caller's prizes still waiting for a payout number. Also settles last week if nobody has |
| GET | `/v1/prizes/last-week` | Last week's result: `{weekStart, weekEnd, settled, sponsor, amounts, winners: [{place, name, score, amount, status, me?}], me}`. `me` is the caller's own prize, with their payout number. The winners list carries no ids or numbers. Settles the week on first read |
| GET | `/v1/prizes/mine` | `{prizes: [...]}`: every prize the caller has won, newest first, with `status` `awarded`, `claimed` or `paid` |
| POST | `/v1/prizes/{id}/claim` | `{phone}`: where to send the prize. Any Ethiopian mobile format; stored as `+2519…`. Only the winner (others get `404`). Can be changed until the prize is paid. `400 phone_invalid`, `409 already_paid` |

**How a week's prizes are decided.** Once a week is over (Monday 00:00 in `DAILY_TZ`) its weekly leaderboard is final. Settling walks that board best first and takes the first three **eligible** players: an account with a display name (the server's idea of "signed up"), `adult` set (the self-declared box, `PATCH /v1/me {adult}`), and at least 3 finished days that week (`MIN_DAYS_FOR_PRIZE` in the app). Anyone ranked above the last winner who isn't eligible is skipped and the next player moves up; the reasons (`no_name`, `not_adult`, `too_few_days`) are kept on the week so staff can see them, up to 100 players. A dead heat (same score and time) for a place goes to the earlier account. Banned players, deleted players and flagged attempts are already out of the leaderboard, so they never appear.

A week settles once: on the first player read of `/v1/prizes` or `/v1/prizes/last-week`, when `laynot serve` runs its daily job, or when an admin does it. Settling a settled week changes nothing. The week then keeps its sponsor and amounts as they were, whatever happens to sponsors later.

**Payout is manual.** Nothing moves money. A winner gives a number with `claim`, an admin sends the money by hand and marks the prize paid with a note (for example a transaction reference). Every step is kept in `prize_events` with who did it and when (`settled`, `resettled`, `assigned`, `claimed`, `claim_updated`, `paid`; no actor means the system). Editors see the events and that a prize was claimed, but never the payout number.

**Sponsors.** A week's sponsor is the one an admin assigned, otherwise the active sponsors take turns, one per Monday-to-Sunday week, counted from Monday 2026-01-05 (the app's rotation). Amounts default to 3000, 1500 and 750 Birr (`DefaultAmounts` in `internal/prize/model.go`) and can be set per week before it settles. Sponsors are never deleted, only made inactive, because settled weeks point at them.

#### Prizes: admin 🔒 (editor or admin)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/admin/prizes/weeks` | `{weeks}`, newest first: every settled or hand-assigned week, plus each finished week since launch nobody has settled. Each has `settled`, `sponsorName`, `winners`, `claimed` (claimed or paid), `paid` and `totalAmount` |
| GET | `/v1/admin/prizes/weeks/{week}` | One week (any day in it): `{weekStart, weekEnd, final, settled, settledAt, settledBy, sponsor, assigned, amounts, winners, skipped, events}`. Before settling, `sponsor` is what rotation would pick. Winners carry `claimPhone` for admins only |
| GET | `/v1/admin/sponsors` | `{sponsors}`, active or not |
| POST | `/v1/admin/sponsors` | `{name, tagline?: {en, am}, color?: "#RRGGBB", logoUrl?, linkUrl?, phones?, active?}`. Phones are normalised to `+251…`. `400 sponsor_invalid` |
| PATCH | `/v1/admin/sponsors/{id}` | The same fields, all optional. Set `active: false` to retire one |
| POST | `/v1/admin/prizes/weeks/{week}/settle` | Admin only. Settles a finished week (idempotent). `409 week_not_final` while it is still on |
| POST | `/v1/admin/prizes/weeks/{week}/resettle` | Admin only. Works the winners out again, for when the standings changed after settling (a ban, a player declaring they are an adult). A winner who is still in the top three keeps their claim. `409 already_paid` once any prize in the week is paid, `409 week_not_settled` |
| PUT | `/v1/admin/prizes/weeks/{week}` | Admin only. `{sponsorId?, amounts?: [1st, 2nd, 3rd]}` replaces the week's assignment: no sponsor means rotation, no amounts means the defaults. `409 week_settled` once settled, `400 sponsor_invalid` for an unknown or inactive sponsor, `400 amounts_invalid` |
| POST | `/v1/admin/prizes/{id}/paid` | Admin only. `{note?}`. `409 not_claimed` until the winner has given a number, `409 already_paid` on a second try (exactly once, even for concurrent calls) |

Weeks before the Daily Challenge launched (Monday 2026-10-26 is the first) are `400 week_invalid`.

## How games are served

**One bank, two uses.** A question flagged `daily` when it is added (or edited before it is published) is held back for the Daily Challenge and is kept out of category play and `/v1/practice`. Thirty days after its day it joins the category pool, and players who answered it in the daily set never get it again. Other questions are category questions from the start. Category play never serves a question that is scheduled for today or later, so nobody grinds the daily answers beforehand. Only an admin can change the flag on a published question (the response warns when players have already seen it).

**The Daily Challenge is curated by hand.** Editors pick each day's questions from the daily reserve (flagged, published, not in another day), put them in order, and approve the day. Approval is the review, and it is what makes a day playable: a day that isn't filled and approved is `unavailable` to players, and nothing builds it for them. The portal shows the next 7 days. A day is frozen once it is over or someone has started it; editing an approved day sends it back to draft.

How many questions a day has is a setting (`GET`/`PUT /v1/admin/settings`, admin only, 1 to 20, default 10). The difficulty mix scales with it: 40% easy, 20% hard and the rest medium, so 10 is 4, 4 and 2. A day keeps the size it was approved with; the setting applies to days still being filled in. The checks on a day are advice, never blocks: size, mix, more than two from a category, the same subtopic back to back, a question used recently, or a question that has been in category play since its last daily day (players may know it).

**Auto-fill is optional.** Nothing runs on a schedule. An editor can ask for the empty places of one day (`POST /v1/admin/daily/{day}/autofill`) or of every open day this week (`POST /v1/admin/daily/autofill`) to be filled in. It keeps what they already picked, prefers questions never used and then those used longest ago, keeps the mix, tries for two or fewer from a category, and spreads thin categories over the week. The result is only a draft: the editor still reviews it and approves it. It never touches an approved or played day.

Each player gets their own choice order (derived from the day, their id and the question, nothing stored), so "the answer is C" doesn't spread in chat groups.

Points are 10 / 20 / 30 by level plus a speed bonus of up to half of that (`base × 0.5 × (1 − time ÷ 20s)`), nothing for a wrong answer or a timeout, so a perfect set is 270. The server times every answer. The phone may report its own time (`clientMs`), which is used only within 3 seconds of the server's figure and never counts below one second. Ties are broken by total time.

**Topic Play** picks each question in three tiers: questions the player has not seen (weighted towards those few people have answered, so new questions calibrate fast), then ones they missed more than a day ago, then the ones seen longest ago. A tier is tried at the slot's level and then at the nearest other levels before the next tier: an unseen question at a neighbouring level beats a repeat. Two questions on the same subtopic never come back to back unless there is no choice, and near-duplicates (same `group_id`) count as one question.

In `auto` a round is 7 questions at the player's own level in that category, 2 one level below (the first one opens the round) and 1 one above. The player moves up after 8 or more right out of their last 10 at their own level, and down after 3 or fewer. A question is marked seen when it is **answered**, not when it is served, so leaving a round half way doesn't use up the rest.

A wrong answer or a timeout costs a life. A right one pays coins (8 / 10 / 15) and XP (1 / 2 / 3) by level. There is no wall: after 50 answers in a category in a day, and after 20 in a row, the round summary carries a `nudge` to try something else, and moving to another category then pays 20 coins. Category XP and coins never reach the daily leaderboard.

**Calibration.** Editors set a question's first level. After a question has 200 first answers, the daily `Recalibrate` job sets `measured_level` from the real correct rate (above 75% easy, below 40% hard), which is what the game then serves. Only each player's first answer counts. An editor can lock a question's level.

**Pool health.** `GET /v1/admin/pool/health` takes the 90th-percentile player rather than the average, because the heaviest players run out first: for each category and level it divides the fewest unseen questions the heaviest 10% have left by the most a heavy player gets through in a day. Under 14 days is "refill". It also says how many days of daily sets each level's reserve can fill. `GET /v1/admin/questions/attention` lists questions that nearly everyone or no one gets right, that have three or more open reports, that many players skip, or that expire within a week.

All the numbers above are starting values to tune with real data. They are constants at the top of `internal/play`, `internal/question/daily.go`, `schedule.go`, `health.go` and `internal/wallet/model.go`.

### Admin 🔒 (editor or admin)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/admin/questions?status=&category=&difficulty=&daily=true\|false&q=&page=` | `daily=true` is the Daily Challenge reserve, `daily=false` the category questions |
| POST | `/v1/admin/questions/bulk` | `{ids, action, note?}` for up to 500 questions → `{done, failed: [{id, code, message}]}`. The workflow actions plus `publish` (approves; for admins, drafts too) |
| POST | `/v1/admin/questions` | Creates a draft. The id continues the category's numbering |
| POST | `/v1/admin/questions/import?dryRun=true` | Bulk-create drafts from a CSV sent as the raw body (`Content-Type: text/csv`, up to 2 MB and 500 rows). All or nothing. Always answers `{rows, created, dryRun, errors: [{row, message}]}`. A dry run checks the file and always answers 200. A real run with problems answers 422 and creates nothing. See [CSV import](#csv-import). The optional `picture` column takes a country code with a built-in flag (such as `et`) or a web link to a JPG or PNG; two rows are duplicates when text and picture both match |
| GET | `/v1/admin/questions/attention` | Questions that need a look (see above) |
| GET | `/v1/admin/questions/{id}` | Includes revisions, open reports and `stats` (null until someone has seen it) |
| PATCH | `/v1/admin/questions/{id}` | Send `version` to detect conflicting edits. Published and retired questions can only be edited by an admin. Also takes `tags`, `groupId`, `expiresAt` (`clearExpiry: true` removes it) and `levelLocked`. Setting `daily` on a question players have already seen adds `exposure: {players}` to the response |
| POST | `/v1/admin/questions/{id}/{submit\|approve\|reject\|retire\|reopen}` | `{note}` (required for reject). Approval must come from someone other than the last editor, unless that person is an admin |
| GET | `/v1/admin/reports?status=open\|resolved\|dismissed\|all` | |
| POST | `/v1/admin/reports/{id}/resolve` | `{status: resolved\|dismissed}` |
| GET | `/v1/admin/daily?from=&to=` | Every day in the range (default today for a week, at most 31 days), including the ones nobody has picked for: `status` is `empty`, `draft` or `approved`, with `count` of `target`, `playable`, `frozen` and warnings |
| GET | `/v1/admin/daily/{day}` | One day with its questions in order, its `target` and `mix`, and its warnings |
| PUT | `/v1/admin/daily/{day}` | `{questionIds}`: none up to the target, in order. Replaces the day and sends it back to `draft`; an empty list clears it. `400` for a question that isn't published, isn't reserved for daily, has expired, repeats, or too many; `409 already_scheduled` if another upcoming day has it; `409 day_frozen` once played or over |
| POST | `/v1/admin/daily/{day}/approve` | The review that makes the day playable. `400 daily_incomplete` unless it has exactly the target number of questions |
| POST | `/v1/admin/daily/{day}/autofill` | Optional: fills the empty places of an open day (`409` for an approved or frozen one) |
| POST | `/v1/admin/daily/autofill` | Optional: `{from?, to?}`, the same for every open day (default this week) |
| GET | `/v1/admin/daily/{day}/candidates?level=&category=&q=&page=` | The picker: the daily reserve that could go in the day, 30 a page, never-used first. Each has `released` and `playersSeen`; the response adds `total`, `counts` by level and `pending` (reserved but not published yet) |
| GET | `/v1/admin/settings` | `{dailyCount, minDailyCount, maxDailyCount}` |
| PUT | `/v1/admin/settings` | Admin only. `{dailyCount}` |
| GET | `/v1/admin/dashboard` | The portal's first page: players (total, new and active today; staff left out), what is waiting (questions in review, open reports, prizes claimed but not paid) and Daily Challenges finished on each of the last 7 days |
| GET | `/v1/admin/pool/health` | Runway by category and level, and the daily reserve (see above) |
| GET | `/v1/admin/users?q=` | Admin only. Search by name, phone, id or Telegram id or username |
| PATCH | `/v1/admin/users/{id}` | Admin only. `{role, status: active\|banned}` |
| PUT/DELETE | `/v1/admin/users/{id}/login` | Admin only, for other active editors and admins. PUT `{username, password}` sets both; DELETE removes the login. Both sign the person out. `409 not_staff` or `username_taken`, `400 self_edit` for your own |

#### CSV import

One header row, then one row per question. Header names are case-insensitive and may be in any order; `daily`, `tags`, `group_id`, `expires_at` and `picture` are optional. Blank rows are skipped, and a UTF-8 byte order mark (what Excel adds) is accepted.

| Column | Notes |
| --- | --- |
| `category` | A category id such as `books`; it must exist |
| `difficulty` | `easy`, `medium` or `hard` |
| `daily` | Optional. `true/false`, `yes/no` or `1/0`. Blank means false |
| `text_en`, `text_am` | The question, up to 300 characters |
| `correct_en`, `correct_am` | The right answer, up to 120. Stored as the first choice |
| `wrong1_*`, `wrong2_*`, `wrong3_*` | Three wrong answers, up to 120, no repeats within a language |
| `fact_en`, `fact_am` | Shown after answering, up to 500 |
| `tags` | Optional. Separated by `\|` or `;` (commas belong to the CSV), up to 8. The first is the subtopic |
| `group_id` | Optional. Near-duplicates and translations share one, so a player never gets both |
| `expires_at` | Optional. A date like `2026-12-31`, the last day the question is served |
| `picture` | Optional. A country code with a built-in flag (`et`), or a web link (`https://…`) to a JPG or PNG up to 2 MB. Checking the file downloads the linked pictures, 3 at a time and for up to 2 minutes in all; each link that fails is reported with its row. Links that worked are remembered for an hour, so choosing the file again only downloads the rest |

The rules are the same as for creating a question by hand. Extra checks: `text_en` must not repeat another row or a question already in the bank (case-insensitive). Every problem in the file is reported with its line number (the header is line 1; a row with line breaks inside quotes counts from its first line), and nothing is created if there is any. Imported questions are drafts with a "csv import" note on their first revision.

### Referrals 🔒

Invite-a-friend. Each player has one code (8 lowercase base-36 characters, made on first use; friends and leagues reuse it). A new player attaches one code. When that friend has a **verified phone** and a **finished, unflagged Daily Challenge**, both are paid through the wallet: the friend gets `refereeCoins`, the inviter `referrerCoins`, each once (ledger request id `referral:<friend's user id>`, kinds `referral_welcome` and `referral`). The server works out qualifying itself from `daily_attempts`; the app never claims it. Amounts, `dailyCap` and `lifetimeCap` (per inviter) live in the `settings` table under the key `referrals` (defaults 40, 30, 5, 50; limits 1000, 100 and 1000). Past a cap the friend stays `qualified` and the inviter is paid when room opens (the next day, or a higher cap). A banned or deleted inviter is not paid. Switched off, nobody can claim and nobody is paid; what was earned is paid when it is switched back on.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/referrals/config` | `{enabled, referrerCoins, refereeCoins, dailyCap, lifetimeCap}` |
| GET | `/v1/referrals/me` | `{code, invited, qualified, coinsEarned, leftToday, leftTotal, invitees, referredBy}`. Also notices friends who qualified and pays an inviter held back by a cap |
| POST | `/v1/referrals/claim` | `{code}`. `200 {ok:true}`, or `409` with the reason as the code: `self`, `already`, `unknown_code`, `disabled`, `capped` (the inviter has used the lifetime cap), `not_new` (finished a Daily already) |
| POST | `/v1/referrals/qualified` | A hint that the caller may have qualified. Re-checked; returns `{coins}` the caller earned as the friend in this call (0 when nothing is new) |

Staff (editor or admin; changes are admin only):

| Method | Path | Notes |
| --- | --- | --- |
| GET / PUT | `/v1/admin/referrals/settings` | `{enabled, referrerCoins, refereeCoins, dailyCap, lifetimeCap, limits}`. PUT is admin only, `400 referral_invalid` out of bounds, applies from now on |
| GET | `/v1/admin/referrals` | `?status=&q=&flagged=true&page=`: `{referrals, stats, total, page}` (50 a page; `stats` are whole-program). `q` is a name or a user id, matching either player |
| POST | `/v1/admin/referrals/{id}/revoke` | Admin only. `{note}` required (`400 note_invalid`). Takes the inviter's coins back (as many as they still have; coins never go below 0), ends the referral, never pays it again. The friend keeps theirs. `409 referral_settled` |
| PATCH | `/v1/admin/referrals/{id}` | Admin only. `{flagged}`. Does not touch coins |

A burst of invites (10 from one inviter within an hour) flags the newest automatically. Every step is in `referral_events` (`claimed`, `qualified`, `referee_paid`, `rewarded`, `revoked`, `flagged`, `unflagged`; no actor means the system). `laynot serve` sweeps once a day, so a friend who never reports in is still noticed. The sweep is idempotent.

### Friends and leagues 🔒

A player is shown to other players by their **code** (the referral code), never by user id. Banned and deleted players drop out of every list and board.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/friends` | `{code, friends: [{id, name, city}]}`. `id` is the friend's code, `city` is always `""` (the server has no city yet) |
| POST | `/v1/friends` | `{code}`. `201 {ok, friend}`. Friendship is mutual. `400 bad_code`, `404 unknown_code`, `409 self`, `already`, `full` (50 each, for either player) |
| DELETE | `/v1/friends/{id}` | `id` is the friend's code. `204`, both ways; also `204` when you weren't friends |
| GET | `/v1/leagues` | `{leagues}`: the caller's open leagues |
| POST | `/v1/leagues` | `{name}` (2 to 24 characters, `400 league_invalid`). `201`. At most 10 open leagues owned per player (`409 league_limit`) |
| POST | `/v1/leagues/join` | `{invite}`. `{ok, league, already}`. `400 bad_invite`, `404 not_found`, `409 full` (50 members), `410 closed` |
| GET | `/v1/leagues/{id}` | `{league, members}`; `404 not_found` for a non-member, a missing league and a closed league alike |
| POST | `/v1/leagues/{id}/leave` | `204`. The owner leaving hands the league to the longest-standing member; the last one out closes it |
| DELETE | `/v1/leagues/{id}/members/{memberId}` | Owner only (`403`). `memberId` is a code. `409 cannot_remove_owner`, `404` if not in it. `204`. A removed player may rejoin with the invite |
| GET | `/v1/leagues/{id}/leaderboard?period=week\|today\|lastWeek` | `{entries: [{id, name, city, score, daysPlayed, rank, me}]}`. `id` may be `friends` (the caller's friends and the caller). The weekly board's rules over just these players (`question.Service.BoardFor`); flagged attempts and players with nothing in the period are left out; ties share a rank. `400 period_invalid` |

The league `invite` is an 8-character random string, not the id, so ids can't be guessed into a league.

Staff (editor or admin; changes are admin only, each needs a `note`, `400 note_invalid`):

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/admin/leagues` | `?q=&status=open\|closed&page=`: `{leagues, total, page}`. `q` matches the league name, the owner's name, or the owner's user id |
| GET | `/v1/admin/leagues/{id}` | `{league, members}` with every member (banned too). `404 league_not_found` |
| POST | `/v1/admin/leagues/{id}/members/{userId}/remove` | Returns `{league, members}`. `409 owner_cannot_be_removed`, `409 not_a_member` |
| POST | `/v1/admin/leagues/{id}/close` | Returns the league with `status: closed`. Closed leagues vanish for their members and refuse joins; staff still see them. `409 league_closed` |

Every change is kept in `league_events` (`created`, `joined`, `left`, `removed`, `owner_changed`, `closed`, with who did it and the note).

### Duels 🔒

Five questions, two players, played at different times. The server picks the questions (`question.Service.PickIDs`: the same pool as practice and Topic Play, so **never today's or a scheduled Daily Challenge question**), scores each turn, hides the opponent's answers until you have played, decides the winner and pays once. A player can have 20 unfinished duels going (`409 duel_limit`). An unfinished duel expires 2 days after it was created.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/duels` | `{duels}`, newest activity first, at most 100. Expired and cancelled duels are left out; a finished one stays |
| POST | `/v1/duels` | `{category, level, opponent: {friendId} \| {open: true}}`. `201`. `friendId` is the friend's code. `400 opponent_invalid`, `category_invalid`, `level_invalid`; `404 unknown_friend` (not one of your friends); `409 not_enough_questions` |
| GET | `/v1/duels/{id}/questions` | `{questions}`: the five questions with their content, first choice correct. For the duel's two players only |
| POST | `/v1/duels/join` | `{invite}` (the `share.code` of an open challenge). `400 bad_invite`, `404 not_found`, `409 own` / `already` / `taken` (the first to accept wins, even under concurrent requests), `410 duel_expired` |
| POST | `/v1/duels/{id}/turn` | `{answers: [{pick, ms}] x5}`. `pick` is the bank's choice index (0 is the right one) or `null` for a timeout. Scored 100 + `round(50 * (15000 - ms) / 15000)` for a right answer, 0 otherwise. `400 bad_turn`, `409 already_played`, `409 duel_voided`, `410 duel_expired`, `404` if not your duel (or an open one you haven't joined). The challenger may play before anyone accepts |
| POST | `/v1/duels/{id}/claim` | Pays win 30, draw 15, loss 5 once (ledger kind `duel`, request id `duel:<id>:<userId>`); a repeat returns the same duel. `409 not_finished`, `409 duel_voided` |

`theirs` appears only once the caller has played **and** the opponent has. `opponent.kind` is `friend` when the two are friends, `player` otherwise, `open` while an open challenge is unclaimed. `status` is `yourTurn`, `waiting`, `finished` or `expired`, from the caller's side.

Staff (editor or admin):

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/admin/duels` | `?status=open\|waiting\|finished\|expired\|voided&q=&page=`: `{duels, total, page}`. `q` matches either player's name or user id |
| GET | `/v1/admin/duels/{id}` | `{duel, questions, challengerAnswers, opponentAnswers, voidNote}`. `404 duel_not_found` |
| POST | `/v1/admin/duels/{id}/void` | Admin only. `{note}` required (`400 note_invalid`). Cancels the duel and takes back what it paid, as far as each player still has the coins (ledger kind `duel_void`). `409 duel_voided` |

Every step is in `duel_events` (`created`, `joined`, `played`, `claimed`, `voided`, with who did it). Scores are what the phone reports (`ms` is not verifiable) and the bank is public to the app, so a modified client could always answer perfectly; the stakes are 30 coins.

### Live rooms 🔒

Up to 200 players answer the same questions at once: 7, or what an admin has set. An open room lives **in memory** (a `room.Hub`), so a restart ends every game. A started game is saved when it ends ([history](#live-room-history)), and staff actions are kept in `room_events`. A phase clock drives the game (15 s question, 3 s reveal, and the ranking once at the end), checked every 250 ms by `Hub.Run`, which `serve` starts next to the daily jobs. Questions come from `question.Service.LiveQuestions` (see [live question pools](#live-question-pools)) and are copied into the room when it opens, so a later edit or pool switch doesn't change an open game. A host runs at most 3 rooms (`409 room_limit`).

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/rooms/options` | `{canCreate, canChoose, minPlayers, maxPlayers, questions, minQuestions, maxQuestions, pools, categories}`. `canChoose` is true for admins only; only they get `pools` (`id, name, active, usable, total, left`) and `categories` (`id, name, usable`) |
| GET | `/v1/rooms/pool-count?pools=1,2` | Admins. `{total, left}` for these pools together: different questions, and how many this round has not played |
| POST | `/v1/rooms` | Optional body `{maxPlayers?, questions?, poolId?, poolIds?, category?}`, for admins. `poolIds` mixes up to 20 pools evenly; `poolId` is one pool, as older apps send it. `questions` left out means the `live_questions` setting. `403 rooms_admin_only` when the caller may not open rooms, `403 forbidden` when a non-admin sends a choice, `400 max_players_invalid` / `questions_invalid` / `topic_invalid`, `409 not_enough_questions`. `201 {code, hostName, players, maxPlayers, phase}`. The 4-digit code is random and may be reused once a room has closed; each game has its own id (`<code>-<base36 time>`) |
| GET | `/v1/rooms/{code}` | The same shape. `404 room_not_found`, `410 room_closed` (remembered for 10 minutes), `409 full` / `started` / `kicked`. Someone already in a full or started room may still look it up, so a dropped player can resume |
| GET | `/v1/rooms/{code}/live` | WebSocket (`github.com/coder/websocket`). The **first message** must be `{type: "join", token, name?}` (a browser can't set headers); within 10 s or the socket is closed. `unauthorized` and `bad_message` are the extra socket errors. Browser origins must be in `CORS_ORIGINS` |

**Who opens rooms.** By default only admins do; players join with the code. An admin opens a room in the app and plays as its host, so their Telegram account needs the admin role (`laynot promote`). The role is read from the database on each request.

| Setting | Values | Default |
| --- | --- | --- |
| Who can create live rooms (`creators`) | `admins`, `everyone` | `admins` |
| Largest room (`maxPlayers`) | 2 to 200, the tested limit | 50 |
| Questions per game (`questions`) | 3 to 20 | 7 |

`GET /v1/admin/live-rooms/settings` (editor or admin) and `PUT` (admin only) read and change them. A `PUT` without `questions` leaves that one as it is. Each room keeps the size and number of questions it was opened with. If rooms are opened to everyone, players get the default size and the active pool.

Each question in a snapshot carries its `category`, `difficulty`, `text`, `choices` and `fact`, so the app can show one it was not built with. `topic` in the snapshot holds the host's choice; only the host is told which pool.

Messages from the player: `start` (host, needs 2 players), `countdown {seconds}` (host, lobby only; 10 to 600, `0` cancels), `ping {id}` (answered with `pong`), `answer {index, pick, clientMs}`, `kick {playerId}` (host, lobby only), `leave`. A snapshot (`type: "state"`) is always whole, so a resumed connection is just a fresh one. Phase changes, the start, kicks, and your own join and answer are sent at once. Other people's joins, drops, lobby leaves and answers are sent together on the next tick, so at most 4 updates a second. A client that joins with `compact: true` gets `{type: "answered", index, ids}` for other people's answers in place of a snapshot. One that joins with `roster: true` gets `{type: "players", set, left}` with only who changed, and `{type: "countdown", startsAtServer, serverNow}`, in place of a snapshot. Errors go only to the sender: `not_host`, `need_players`, `bad_answer`, `already_answered`, `too_late`, `kicked`, `room_not_found`, `room_full`, `room_started`. The server says `closed {reason: host_left | admin | expired}` or `kicked {by: host | admin}` before hanging up.

- **Players are named by their referral code**, never their user id; a name is the player's display name, or the one sent in `join`, or "Player".
- **Scoring uses the server's clock.** `clientMs` is only believed within 3 s of what the server measured, and never as slower than the server saw. When someone hasn't answered at 15 s, the question waits up to 2 s for an answer tapped in time, and reveals nothing until then. A right answer is worth 100 + `round(50 * (15000 - ms) / 15000)`, the same as duels (`internal/scoring`).
- **Privacy:** during a question others see only *who has answered*. Picks, percentages and your own points appear at the reveal; the ranking only at the end.
- A question ends early once every connected player has answered; a dropped player holds it open until time runs out. Players who left don't count and aren't paid.
- **Coins at the final:** 5 per correct answer, plus 25 for first place (a tie pays everyone). Paid once per player through the wallet (ledger kind `room`, request id `room:<gameId>:<userId>`). A failed payment is retried on the next tick, so it is paid late, not lost.
- A lobby with no activity for 30 minutes closes; a finished room closes 2 minutes after the final. When the host leaves a lobby the room closes; if everyone leaves a started game it closes; a guest leaving mid-game just stops counting.

**Start countdown.** The host sets, changes or cancels it in the lobby. It is on the server's clock (`startsAtServer`). At zero the game starts with 2 or more players; otherwise it is cleared and the host is told `need_players`.

**Event room.** One room can be the current event room, and one permanent link always opens it. `GET /v1/event-room` returns `{on, room, canJoin}` to a player. When its game is over, or its host closed it, the next room that host opens takes its place; a room staff closed is not followed. "Event on" is saved in the setting `live_event_on`; the room itself is lost in a restart, like every room, so an admin marks the next one. The link is built from `TG_BOT` and `TG_APP` (the bot's username and the Mini App's short name; both or neither).

Staff (editor reads, admin changes, served from the hub):

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/admin/rooms` | `{rooms}`, newest first, the rooms open now |
| GET | `/v1/admin/rooms/{id}` | `{room, players}` (`id` is the game id). Once started, `players` are highest score first; in the lobby, in join order. `404 room_not_found` once it has closed |
| POST | `/v1/admin/rooms/{id}/close` | Admin only. `{note}` required (`400 note_invalid`). `204`. Players are told `closed: admin`; **nothing is paid** |
| POST | `/v1/admin/rooms/{id}/players/{userId}/kick` | Admin only. `{note}` required. Returns the room. `404 room_player_not_found`, `409 host_cannot_be_removed`. The player is barred from rejoining |
| GET, PUT | `/v1/admin/event-room` | `{link, on, gameId}`. `PUT {gameId}` is admin only and marks an open room (`404 room_not_found`, `409 room_finished`); `null` ends the event |
| GET | `/v1/admin/room-history?page=` | `{games, total, page}`: ended games, the latest started first, 50 a page |
| GET | `/v1/admin/room-history/{id}` | `{game, players, questions}`; players highest score first. `404 game_not_found` |

Staff closes and kicks, and marking or ending an event, are kept in `room_events`.

##### Live room history

A game that was **started** is written once (tables `room_games`, `room_game_players`, `room_game_questions`, migration `0019`) when it reaches the final, staff close it, everyone leaves, or the server stops (`ended`: `finished`, `closed`, `abandoned`, `shutdown`). A lobby that never started isn't kept. It holds the players (score, rank, right answers, coins, whether they left; a player who left has no rank) and, for each question asked, how many got it right, wrong or didn't answer. Coins are those the game owed, so only a finished game shows any.

Writing happens outside the hub's lock and off its clock. A write that fails is logged and tried again every 10 seconds; up to 500 games wait, and then the oldest is dropped. **A game is lost** if the server is killed or crashes before it is written. Games played before migration `0019` were never recorded.

#### Request limits

`RATE_LIMIT_RPS` (default 20, with bursts of twice that) sets the budgets. Players at an event often share one address.

| Request | Per player | Per address |
| --- | --- | --- |
| With a valid access token (signature and expiry checked, no database read) | 20/s | 200/s |
| Opening a room socket (a browser can't send a token; a bad one is dropped at `join`) | – | 200/s, the same budget |
| Everything else: signing in, no token, a made-up or expired token | – | 20/s |

Signing in keeps the strict limit, so if more than 40 people on one Wi-Fi sign in within the same second, some must try again.

#### Live question pools

A pool is a named set of questions for live rooms; at most one is **active**. A question in any pool is reserved: practice, Topic Play, duels, category counts, the Daily Challenge and the bot's `/quiz` all leave it out. A room's questions are picked as 30% easy, 40% medium and 30% hard (2, 3 and 2 of 7) from its topic (a chosen pool, a chosen category, else the active pool), then any level left in the topic, then general practice questions. With no topic and no active pool, rooms use general questions as before.

**Writing questions for a pool.** `POST /v1/admin/questions` takes an optional `livePool` (a pool id), and `POST /v1/admin/questions/import` takes `?livePool=<id>`. The drafts belong to the pool from the moment they are created, so no other game ever has them, and rooms play them once they are published. `404` for an unknown pool; `400 daily_in_pool` (or a row error in a CSV) if one is also flagged for the Daily Challenge.

| Method | Path | Notes (editor or admin) |
| --- | --- | --- |
| GET, POST | `/v1/admin/live-pools` | List with usable counts per level; create `{name}` |
| GET, PATCH, DELETE | `/v1/admin/live-pools/{id}` | Read, rename, delete (`409 pool_active`). Deleting keeps the questions |
| POST | `/v1/admin/live-pools/{id}/activate`, `/deactivate` | Activating switches off the other one |
| POST | `/v1/admin/live-pools/{id}/reset` | **Admin only.** Every question counts as unplayed in this pool again |
| GET | `/v1/admin/live-pools/{id}/questions` | The question list, filtered to the pool |
| POST | `/v1/admin/live-pools/{id}/questions` | `{ids, dryRun?}`, up to 500: `{done, failed, hides}`. A draft may be added before it is published. Refusals: `not_found`, `retired`, `expired`, `daily`, `scheduled`. `hides` names categories that would drop out of Topic Play |
| POST | `/v1/admin/live-pools/{id}/questions/remove` | `{ids}`: `{done, failed}` |

**No repeats.** A room draws its questions when it opens and saves the draw in `live_question_draws`, one room at a time, so a restart forgets nothing and rooms opened together share nothing. A room that never starts has still used its questions. A question, or a near duplicate (`group_id`), used in one pool is used in all. A game takes unplayed questions first, whatever their level, then the ones drawn longest ago; general questions only fill in when the chosen pools hold fewer questions than the game needs. When a pool has to repeat, its next round starts (`live_pools.round_draw`). `total` counts a pool's usable questions with near duplicates once, and `left` those this round hasn't played.

`GET /v1/internal/live-pools/questions` returns `{ids}` of pooled questions to the bot, with the bot secret. A pooled question can't be flagged for the Daily Challenge (`409 in_live_pool`). A Topic Play round or duel already open when a question is pooled still shows it. The app's Demo mode uses the built-in bank and knows nothing of pools. Not built: scheduled, host-curated sessions (see `admin/BACKEND_GAPS.md`). The right answer is the bank's first choice, which the app already holds, so a modified app could read it; the coins are small.

### Categories

Staff manage the categories in the portal; the app takes the list from the server, so no release is needed. Admins change them, editors view.

| Method | Path | Notes |
|---|---|---|
| GET | `/v1/admin/categories` | Editor. Every category with `hidden`, `counts` by status, `servable`, `needed` and `used` |
| POST | `/v1/admin/categories` | `{name: {en, am}, icon, color}`. `201`. Starts hidden, at the end. The id comes from the English name and never changes |
| PATCH | `/v1/admin/categories/{id}` | Any of `name`, `icon`, `color`, `hidden`. `409 name_taken`; `409 last_category` when none would be left shown |
| PUT | `/v1/admin/categories/order` | `{ids}`, every category. `409 categories_changed` when the list isn't complete |
| DELETE | `/v1/admin/categories/{id}` | Only one never used. `409 category_used` otherwise: hide it instead |

- **Hidden** means out of every new game: Topic Play, practice, duels, live rooms (hand-picked pools too, shown as `paused`), Daily picking and the bot's `/quiz`. Rounds, duels and rooms already started, approved Daily days, scores and history stay. Showing it again brings everything back.
- **Icons and colours** come from a fixed set: `Icons` and `Colors` in `internal/question/category.go`, the same as in `app/src/lib/categories.ts` and `admin/src/features/categories/`. A new icon or colour does need a release.
- **Older copies of the app** know only the ten built-in categories. They don't send `categories=1`, so the server leaves other categories out of their lists, calls them `general` inside a shared room or the Daily, and answers `410 update_required` for a duel with questions they don't have (see `internal/client`).
- **`seed` only adds** missing categories. It never changes names, icons, order or visibility.
- **Pictures:** only questions in the category with id `flags` need one, whatever it is called.

### App sections

An admin chooses which parts of the app players see: `daily`, `categories`, `games`, `duels`, `live`, `street`, `leaderboard` and `ads`.

- `GET /v1/sections` needs no sign-in: the app asks at launch and on Home, and the bot asks before it sends reminders. It returns `{ "sections": { "daily": true, ... } }`.
- `PUT /v1/admin/sections` (admin only) takes the same shape and changes only the sections it names. It refuses an unknown one (`section_unknown`) and leaving nothing to play (`sections_empty`).

This hides screens and links in the app. The game endpoints still work.

## Layout

```
cmd/laynot/          CLI: serve, migrate, seed, promote, daily-check
internal/config/     env settings (+ .env loader)
internal/db/         pool, transactions, embedded SQL migrations
internal/httpx/      JSON/error helpers, middleware (logging, recover, CORS, per-IP rate limit)
internal/auth/       Telegram initData, OTP codes and how they are sent, JWTs, auth middleware
internal/user/       accounts, sessions, phone linking, admin user management
internal/question/   bank, review workflow, reports, practice, the Daily Challenge (schedule, scoring, leaderboard), calibration
internal/play/       Topic Play: the picker, level progression, rounds, hints, pool health
internal/wallet/     lives, coins, XP and the ledger
internal/minigame/   the five daily mini-games: spends, daily results, the points cap, practice
internal/prize/      weekly prizes: settling winners, sponsors, claims, manual payout and its audit trail
internal/referral/   invite-a-friend codes, qualifying, payouts through the wallet, caps, staff flag/revoke
internal/social/     friends and private leagues: lists, invites, boards over the weekly rules, staff remove/close
internal/duel/       async friend duels: server-picked questions, scoring, hidden answers, claims, staff void
internal/room/       Live Rooms: in-memory hub, phase clock, WebSocket, payouts through the wallet, staff close/kick
internal/scoring/    the points rule shared by duels and rooms
internal/picture/    question pictures: built-in flags, uploads, serving
internal/client/     what an older app can and can't show
internal/staffalert/ reminders to editors and admins through the bot
internal/server/     routing + end-to-end tests
```

## App cutover notes

The Mini App still plays offline: it ships all its questions with the right answer first, and it scores, keeps lives and coins, and builds the leaderboard on the phone. Moving it onto this API means:

- Sign in with `POST /v1/auth/telegram` and send the access token (the app's only call today is `/api/event` to the Node server).
- Stop using bundled answers. Daily play uses `/v1/daily*`, category play uses `/v1/topics/*` and `/v1/rounds/*`, and everything is answered by option position (the choices are shuffled per player), never by "correct".
- Replace the local lives, coins and XP with `GET /v1/wallet`. Starting balances are not imported by default; if local balances should carry over, do it once, capped, in a one-off endpoint.
- Mini-games: `finishGameDaily` becomes `POST /v1/games/{game}/result` (the server decides the day, so a game started just before midnight counts for the new day), `finishGamePractice` and the practice life stake become `POST /v1/games/{game}/practice` and `.../practice/{id}/result`, and each `spendCoins` for a hint, skip, extra time or four choices becomes `POST /v1/games/{game}/spend` with a fresh `requestId`. Use `GET /v1/games` to draw today's progress. The app keeps its own ad-continues (the extra mistake, guess or time), which share the daily ad cap on the phone only. Games points are not on the weekly board: see Known limits.
- The app's Level picker maps `mixed` to `auto`.
- Handle `GET /v1/daily` returning `status: "unavailable"` (an editor hasn't approved today) and `POST /v1/daily/next` answering `409 daily_unavailable`: show a message instead of a challenge.
- Leaderboards: the app's bot-seeded board goes away; `GET /v1/daily/leaderboard` and `GET /v1/weekly/leaderboard` ("best 5 of 7 days", the same rule as `BEST_OF_DAYS` in the app) are real.
- Prizes: replace the app's demo (`PRIZE_AMOUNTS`, `weeklySponsor()`, `lastWeekWinners`, `prizeEligibility`) with `GET /v1/prizes` (this week's sponsor and amounts, the caller's eligibility) and `GET /v1/prizes/last-week` (winners and the caller's own prize, so the Paid / In-review badge becomes the real `status`). The app's "I am 18 or older" box is `PATCH /v1/me {adult: true}`; a signed-up player has a display name (`PATCH /v1/me {displayName}`). A winner submits where to be paid with `POST /v1/prizes/{id}/claim`. Sponsors come from the API with `name`, `tagline {en, am}`, `color`, `logoUrl`, `linkUrl` and `phones` in `+251…` form (the app's list holds `0941…`); the app's `icon` field has no equivalent, so use `logoUrl`.
- The Node bot reads scores and streaks from its own SQLite database (`/api/event`). Moving `/quiz`, `/top` and the reminders to this API is a separate piece of work.
- Offline play is not supported: it would need the answers on the phone. If it is added, allow it only for practice with no coins or XP.

## Known limits

- **A portal password has no second step.** There is no e-mail to reset it either: an admin sets a new one, or `laynot set-password` does.
- **Someone who knows a staff number can use up its 5 codes an hour**, which keeps that person from getting a fresh one meanwhile. Staff stay signed in for 30 days, so this rarely matters.

- **The bank is small for what the rules ask.** The 160 daily questions (56 easy, 59 medium, 45 hard) last about 14 days before easy and medium ones repeat, so the "running low" reminder starts about a week after launch. A week of ten uses about 40% of the easy ones, so editors need to keep flagging new questions as they add them. General holds 100 of the 160, and Football, Music and Books have only 2 to 4 each, so a week leans on General and the day says so. General has no category questions until its daily ones are released, so it is hidden from Topic Play. Pool health shows all of this; the fix is more questions, not code.
- **An unfilled day breaks streaks.** A day nobody approved is unavailable to players, which is the chosen behaviour. The Daily page highlights it (days today and tomorrow that players would see as unavailable); the bot also [reminds staff](#reminders-to-staff), but someone still has to approve.
- **A released question can come back in a daily set.** The 30-day release means a question players met in category play can be picked for a later day. The picker and the day flag it (`In category play`, with how many players have seen it).
- **The rewarded-ad reward is trusted** (capped at 5 a day).
- **Mini-game results are trusted, within bounds.** The puzzles and answers live only in the app bundle, so the server can't check that a game was really solved. A modified app can claim any result a game can produce, worth at most 75 coins and 400 counted points a day, plus the practice cap. Spends (hints, skips) are not checked against what the game offers, only charged. Verifying results would mean moving the puzzle data to the server.
- **Practice pays at most 10 wins a day** (100 coins). The app has no limit, so this rule is new. A game left open keeps its staked life lost, as quitting does in the app.
- **Mini-game points are not on the leaderboards.** The app adds up to 400 games points to a day's score, but the weekly and daily boards count only the Daily Challenge. The raw points are stored, so adding them is possible; it would change who wins prizes, so it needs a decision.
- **The server decides the day** (`DAILY_TZ`). The app's own day is the phone's, so near midnight the two can disagree. The mini-games add no streak and no XP, as in the app's game rules.
- **Prize payout is manual, and "adult" is self-declared.** No money moves by itself, and a ticked box is weak evidence of age for cash prizes. If that matters, collect a birthdate (for example on the claim form) before paying.
- **Prizes have no claim deadline.** An unclaimed prize stays `awarded` forever; there is no forfeit state and nothing reminds the winner. "Signed up" means a display name, so a Telegram-only player can win without a verified phone and give a number when claiming.
- **Prize skip reasons only cover players on the board.** Banned and deleted players, and players whose attempts are all flagged, are left out of the weekly leaderboard, so they are not listed as skipped. The skipped list is capped at 100 players. A dead heat for a place is decided by account age.
- **Settling reads the whole week's standings** (not just the top 50). That is fine into the tens of thousands of players; beyond that the query wants a limit.
- **Deleting a user row removes their prizes** (`ON DELETE CASCADE`). Accounts are only ever soft-deleted, so this doesn't happen today.
- **Rounds are served in batches of 10 with the choice order derived from the round id**, so a modified client can read the questions ahead of time but never the answers.

