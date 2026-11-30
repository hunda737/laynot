# Laynot backend (Go)

The Go API for accounts, questions and the game engine: the Daily Challenge, Topic Play, and each player's lives, coins and XP. It runs alongside the Node bot in `../server`, which still handles the Telegram bot, reminders and broadcasts until those are ported.

The Mini App doesn't call it yet: it still plays from its own bundled questions. See [App cutover notes](#app-cutover-notes).

## Setup

Requires Go 1.25+ and PostgreSQL 14+.

```sh
createdb -h localhost -U postgres laynot
createdb -h localhost -U postgres laynot_test      # for go test
cp .env.example .env                              # then fill in the password, JWT_SECRET, BOT_TOKEN

go run ./cmd/laynot migrate up
go run ./cmd/laynot seed seed/questions.json      # 8 categories, 800 questions; safe to re-run
go run ./cmd/laynot serve                         # also applies pending migrations
go run ./cmd/laynot promote <userID> admin        # first admin (or list them in ADMIN_PHONES / ADMIN_TELEGRAM_IDS)
```

In dev, `SMS_PROVIDER=console` writes one-time codes to the server log instead of sending them.

### Refreshing the question seed from the app

The app's TypeScript bank (`app/src/data/bank`) is still the source the seed file comes from. After changing it, run from the repo root:

```sh
node --import ./server/src/register.js app/scripts/export-questions.mjs
```

This rewrites `seed/questions.json`. The server no longer mirrors the app's daily picker, so there is nothing else to keep in step. Then run `seed` again, adding `--overwrite` to replace existing questions' content. Once editors work in the admin API, the database becomes the source of truth instead.

## Tests

```sh
go test ./...
```

Tests that need Postgres use `TEST_DATABASE_URL`. Each test creates and drops its own schema, and these tests are skipped when the variable is unset.

## API

Every endpoint takes and returns JSON. Errors look like `{"error": {"code": "...", "message": "..."}}`. Endpoints marked 🔒 need `Authorization: Bearer <accessToken>`.

### Auth & account

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/v1/auth/telegram` | `{initData}` from the Mini App → session |
| POST | `/v1/auth/otp/request` | `{phone}` (Ethiopian mobile, any common format). Limits: 1/min and 5/hour per phone, 20/hour per IP |
| POST | `/v1/auth/otp/verify` | `{phone, code}` → session (the account is created on first sign-in) |
| POST | `/v1/auth/refresh` | `{refreshToken}` → new session. The old token stops working, and replaying it revokes the whole session family |
| POST | `/v1/auth/logout` | `{refreshToken}` |
| GET/PATCH/DELETE 🔒 | `/v1/me` | PATCH `{displayName, lang, tzOffset, adult}`. DELETE closes the account and clears personal data |
| POST 🔒 | `/v1/me/phone/request`, `/v1/me/phone/verify` | Link a phone. If an account without Telegram already owns the phone, this Telegram sign-in moves onto it (`merged: true`) |

A session is `{accessToken (15 min), refreshToken (30 days), user, isNew}`.

### Questions (player) 🔒

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/categories` | In the app's `CATEGORIES` order (duel codes depend on it). Each has `servable` and `playable` (30 servable questions or more) |
| GET | `/v1/practice?category=&level=easy\|medium\|hard\|mixed&n=5` | For unranked modes. Uses the app's shape, with the first choice correct. Leaves out today's daily questions |
| POST | `/v1/questions/{id}/report` | `{reason: wrong_answer\|typo\|unclear\|offensive\|other, note}` |
| GET | `/v1/daily` | Today's state, plus the waiting question if there is one. `status` is `unavailable` (with `total: 0`) when an editor hasn't filled and approved today, so the app can say so |
| POST | `/v1/daily/next` | Serves the next question and starts its 20s clock. The response never says which choice is correct. `409 daily_unavailable` when today isn't approved |
| POST | `/v1/daily/answer` | `{idx, pick, clientMs?}`, where `pick` is the display index or null. Returns the mark, `correctPick`, points, the time that was scored, and the fact |
| GET | `/v1/daily/leaderboard?day=` | Top 50 for the day (default today) and the caller's own rank. Ordered by score, then total time. Flagged attempts are left out, but a flagged player still sees a rank so the flag isn't given away |

### Topic Play 🔒

Rounds of 10 questions from one category, picked per player. Lives, coins and XP are held on the server.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/topics` | Every category with this player's `level`, `xp`, `accuracy`, `streak`, `playable` and `unseenLeft` |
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

The mini-games are still local to the app. When they move over they need their own spend and earn endpoints on this wallet.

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
| POST | `/v1/admin/questions` | Creates a draft. The id continues the category's numbering |
| POST | `/v1/admin/questions/import?dryRun=true` | Bulk-create drafts from a CSV sent as the raw body (`Content-Type: text/csv`, up to 2 MB and 500 rows). All or nothing. Always answers `{rows, created, dryRun, errors: [{row, message}]}`. A dry run checks the file and always answers 200. A real run with problems answers 422 and creates nothing. See [CSV import](#csv-import) |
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
| GET | `/v1/admin/pool/health` | Runway by category and level, and the daily reserve (see above) |
| GET | `/v1/admin/users?q=` | Admin only. Search by name, phone, id or Telegram id or username |
| PATCH | `/v1/admin/users/{id}` | Admin only. `{role, status: active\|banned}` |

#### CSV import

One header row, then one row per question. Header names are case-insensitive and may be in any order; `daily`, `tags`, `group_id` and `expires_at` are optional. Blank rows are skipped, and a UTF-8 byte order mark (what Excel adds) is accepted.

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

The rules are the same as for creating a question by hand. Extra checks: `text_en` must not repeat another row or a question already in the bank (case-insensitive). Every problem in the file is reported with its line number (the header is line 1; a row with line breaks inside quotes counts from its first line), and nothing is created if there is any. Imported questions are drafts with a "csv import" note on their first revision.

## Layout

```
cmd/laynot/          CLI: serve, migrate, seed, promote
internal/config/     env settings (+ .env loader)
internal/db/         pool, transactions, embedded SQL migrations
internal/httpx/      JSON/error helpers, middleware (logging, recover, CORS, per-IP rate limit)
internal/auth/       Telegram initData, OTP codes, JWTs, auth middleware
internal/user/       accounts, sessions, phone linking, admin user management
internal/question/   bank, review workflow, reports, practice, the Daily Challenge (schedule, scoring, leaderboard), calibration
internal/play/       Topic Play: the picker, level progression, rounds, hints, pool health
internal/wallet/     lives, coins, XP and the ledger
internal/server/     routing + end-to-end tests
```

## App cutover notes

The Mini App still plays offline: it ships all 800 questions with the right answer first, and it scores, keeps lives and coins, and builds the leaderboard on the phone. Moving it onto this API means:

- Sign in with `POST /v1/auth/telegram` and send the access token (the app's only call today is `/api/event` to the Node server).
- Stop using bundled answers. Daily play uses `/v1/daily*`, category play uses `/v1/topics/*` and `/v1/rounds/*`, and everything is answered by option position (the choices are shuffled per player), never by "correct".
- Replace the local lives, coins and XP with `GET /v1/wallet`. Starting balances are not imported by default; if local balances should carry over, do it once, capped, in a one-off endpoint.
- The app's Level picker maps `mixed` to `auto`.
- Handle `GET /v1/daily` returning `status: "unavailable"` (an editor hasn't approved today) and `POST /v1/daily/next` answering `409 daily_unavailable`: show a message instead of a challenge.
- Leaderboards: the app's bot-seeded board goes away; `GET /v1/daily/leaderboard` is real. The weekly "best 5 of 7 days" board and prizes are not built yet.
- The Node bot reads scores and streaks from its own SQLite database (`/api/event`). Moving `/quiz`, `/top` and the reminders to this API is a separate piece of work.
- Offline play is not supported: it would need the answers on the phone. If it is added, allow it only for practice with no coins or XP.

## Known limits

- **The bank is small for what the rules ask.** With 160 daily questions (56 easy, 59 medium, 45 hard) a week of ten uses about 40% of the easy ones, so editors need to keep flagging new questions as they add them. General holds 100 of the 160, and Football, Music and Books have only 2 to 4 each, so a week leans on General and the day says so. General has no category questions until its daily ones are released, so it is hidden from Topic Play. Pool health shows all of this; the fix is more questions, not code.
- **An unfilled day breaks streaks.** A day nobody approved is unavailable to players, which is the chosen behaviour. Only the Daily page highlights it (days today and tomorrow that players would see as unavailable); there is no reminder to editors yet.
- **A released question can come back in a daily set.** The 30-day release means a question players met in category play can be picked for a later day. The picker and the day flag it (`In category play`, with how many players have seen it).
- **The rewarded-ad reward is trusted** (capped at 5 a day).
- **Rounds are served in batches of 10 with the choice order derived from the round id**, so a modified client can read the questions ahead of time but never the answers.

