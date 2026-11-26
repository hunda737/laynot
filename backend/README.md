# Laynot backend (Go)

The Go API for accounts and questions. It runs alongside the Node bot in `../server`, which still handles the Telegram bot, reminders and broadcasts until those are ported.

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

This rewrites `seed/questions.json` and `internal/question/testdata/daily_golden.json`, the app's own daily picks, which the Go port is tested against. Then run `seed` again, adding `--overwrite` to replace existing questions' content. Once editors work in the admin API, the database becomes the source of truth instead.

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
| GET | `/v1/categories` | In the app's `CATEGORIES` order (duel codes depend on it) |
| GET | `/v1/practice?category=&level=easy\|medium\|hard\|mixed&n=5` | For unranked modes. Uses the app's shape, with the first choice correct. Leaves out today's daily questions |
| POST | `/v1/questions/{id}/report` | `{reason: wrong_answer\|typo\|unclear\|offensive\|other, note}` |
| GET | `/v1/daily` | Today's state, plus the waiting question if there is one |
| POST | `/v1/daily/next` | Serves the next question and starts its 15s clock. The response never says which choice is correct |
| POST | `/v1/daily/answer` | `{idx, pick}`, where `pick` is the display index or null. The server times the answer and returns the mark, `correctPick`, points and fact |

Scoring and the question picks match the app. The day is the EAT calendar day, and each day's set is fixed the first time it's served. Answers later than 15s + 1.5s count as timeouts. Finished attempts are flagged when the answers come implausibly fast; players aren't told.

### Admin 🔒 (editor or admin)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/admin/questions?status=&category=&difficulty=&q=&page=` | |
| POST | `/v1/admin/questions` | Creates a draft. The id continues the category's numbering |
| GET | `/v1/admin/questions/{id}` | Includes revisions and open reports |
| PATCH | `/v1/admin/questions/{id}` | Send `version` to detect conflicting edits. Published and retired questions can only be edited by an admin |
| POST | `/v1/admin/questions/{id}/{submit\|approve\|reject\|retire\|reopen}` | `{note}` (required for reject). Approval must come from someone other than the last editor, unless that person is an admin |
| GET | `/v1/admin/reports?status=open\|resolved\|dismissed\|all` | |
| POST | `/v1/admin/reports/{id}/resolve` | `{status: resolved\|dismissed}` |
| GET | `/v1/admin/daily/{day}` | Preview a day's set (`frozen` once it has been served) |
| GET | `/v1/admin/users?q=` | Admin only. Search by name, phone, id or Telegram id or username |
| PATCH | `/v1/admin/users/{id}` | Admin only. `{role, status: active\|banned}` |

## Layout

```
cmd/laynot/          CLI: serve, migrate, seed, promote
internal/config/     env settings (+ .env loader)
internal/db/         pool, transactions, embedded SQL migrations
internal/httpx/      JSON/error helpers, middleware (logging, recover, CORS, per-IP rate limit)
internal/auth/       Telegram initData, OTP codes, JWTs, auth middleware
internal/user/       accounts, sessions, phone linking, admin user management
internal/question/   bank, review workflow, reports, practice, Daily Challenge (rng.go ports the app's picker)
internal/server/     routing + end-to-end tests
```
