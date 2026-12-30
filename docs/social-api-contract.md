# Social API contract

What the app (`app/`) and the admin portal (`admin/`) expect from the backend for the social features. Both were built against this before the endpoints existed. The app runs on an on-phone fake until `EXPO_PUBLIC_API_URL` is set; the admin shows "isn't available on this server yet".

Conventions follow the existing API: JSON, bearer token, errors as `{"error":{"code","message"}}`, paged lists use `page` with 50 rows.

Status: **Phases 1 to 4 are specified** (referrals, friends and leagues, duels, the Live Room). **Served by the Go backend:** all four: referrals (§1), friends and leagues (§2), duels (§3), the Live Room (§4).

TypeScript sources of truth: `app/src/services/api/contracts.ts` (player side) and `admin/src/api/types.ts` (staff side).

---

## Pictures on questions

The app sends `?pictures=1` on every request and on the room socket. Question objects (`ServedQuestion`, round items, room `question`) may carry `picture`, a key to show with `GET /v1/pictures/{key}` or from the bundled flags. Without the parameter, picture questions are left out of new content and anything already holding one answers `410 update_required`; see "Pictures" in `backend/README.md`.

## 1. Referrals

### Rules the server must enforce

- A player has one referral code. The app uses an 8-character lowercase base-36 string, `[0-9a-z]{6,12}` accepted.
- A player can be invited **once**, and only while **new**: they must not have finished a Daily Challenge yet.
- Your own code is refused.
- A friend **qualifies** when they have signed up (a verified phone) **and** finished their first Daily Challenge. The server works this out itself from its Daily record. The app never claims it.
- On qualifying, both sides are paid through the wallet: the friend gets `refereeCoins`, the inviter gets `referrerCoins`. Use the idempotency key `referral:<refereeUserId>` so a repeat can never pay twice.
- The inviter is paid only while `dailyCap` (per day) and `lifetimeCap` allow. Past a cap the friend stays `qualified` and is paid if room opens up.
- If `enabled` is false: no claims, no payouts.
- Suggested fraud checks (staff see the result as `flagged`): same device or phone as the inviter, many invites from one network, bursts of sign-ups.

### Player endpoints (`requireUser`)

| Call | Response |
| --- | --- |
| `GET /v1/referrals/config` | `ReferralConfig` |
| `GET /v1/referrals/me` | `ReferralSummary` |
| `POST /v1/referrals/claim` body `{code}` | `200 {ok:true}`, or **`409`** with the refusal reason as the error code: `self`, `already`, `unknown_code`, `disabled`, `capped`, `not_new` |
| `POST /v1/referrals/qualified` | `{coins}`. A hint that the player may have qualified. The server re-checks and returns the coins the player earned as the friend, or 0 |

```ts
interface ReferralConfig { enabled: boolean; referrerCoins: number; refereeCoins: number; dailyCap: number; lifetimeCap: number }

type ReferralStatus = 'pending' | 'qualified' | 'rewarded';   // player side

interface Invitee { id: string; name: string; status: ReferralStatus; joinedAt: number /* epoch ms */; rewardedAt?: number }

interface ReferralSummary {
  code: string;              // the player's own code
  invited: number; qualified: number; coinsEarned: number;
  leftToday: number; leftTotal: number;      // rewards still available after the caps
  invitees: Invitee[];                       // newest first
  referredBy: string | null;                 // the code of whoever invited this player
}
```

### Links

- Telegram Mini App: `startapp=f_<code>` (letter `f`, then the code as it is).
- Other: `/invite/join?c=<code>`.
- The app claims the code on first launch. A referral link does **not** skip the welcome tour.

### Staff endpoints (`/v1/admin/...`, editor or admin unless noted)

| Call | Notes |
| --- | --- |
| `GET /v1/admin/referrals/settings` | `ReferralSettings` (the config plus `limits`) |
| `PUT /v1/admin/referrals/settings` | **Admin only.** Body is the five config fields. `400 referral_invalid` when out of bounds. Applies from now on; coins already paid are unchanged |
| `GET /v1/admin/referrals?status=&q=&flagged=true&page=` | `{referrals: AdminReferral[], stats: ReferralStats}`. `q` matches either player's name or user id. `stats` are whole-program totals |
| `POST /v1/admin/referrals/{id}/revoke` | **Admin only.** Body `{note}` (required). Removes the inviter's coins, sets status `revoked`, returns the referral. `409 referral_settled` if already revoked |
| `PATCH /v1/admin/referrals/{id}` | **Admin only.** Body `{flagged: boolean}`. Does not touch coins |

```ts
interface ReferralSettings extends ReferralConfig { limits: { maxCoins: number; maxDailyCap: number; maxLifetimeCap: number } }

type AdminReferralStatus = 'pending' | 'qualified' | 'rewarded' | 'revoked';

interface AdminReferral {
  id: number;
  referrerId: number; referrerName: string | null;
  refereeId: number;  refereeName: string | null;
  status: AdminReferralStatus;
  flagged: boolean; flagReason: string | null;
  coinsPaid: number;                         // to the inviter
  createdAt: string; rewardedAt: string | null;   // RFC 3339
}

interface ReferralStats { invited: number; qualified: number; rewarded: number; flagged: number; coinsPaid: number }
```

### Error codes added

`referral_invalid` (400), `referral_settled` (409), `note_invalid` (400, a staff note is missing or over 500 characters), plus the claim refusals above.

### How the Go backend settles the open points

- Both sides use the idempotency key `referral:<refereeUserId>`; the wallet ledger's unique index is per user, so the inviter's and the friend's rows do not clash.
- `capped` on a claim means the inviter has already been paid for `lifetimeCap` friends. The daily cap never refuses a claim: it only delays the inviter's payout.
- The friend's coins are paid on `POST /v1/referrals/qualified` (or the daily sweep); the inviter's on the friend's hint, on the inviter's own `GET /v1/referrals/me`, or the sweep.
- Revoke removes at most the coins the inviter still has. `coinsPaid` on the row then shows what could not be taken back (0 when all of it was).
- A revoked referral shows to the player as `pending` or `qualified`, never `revoked`.
- Fraud check implemented: 10 invites from one inviter inside an hour flag the newest. Device and network checks need data the server does not keep yet.

---

## 2. Friends and leagues

### Friends

- A player's **friend code is their referral code** (same 8-character string), so one code can be shared for both.
- Friendship is **mutual**: adding a code puts each player on the other's list. Rules: a real code, not your own, no duplicates, at most **50** friends.
- The **Friends league** is the caller's friends plus the caller. It has the fixed id `friends` and no league record.

| Call | Response |
| --- | --- |
| `GET /v1/friends` | `{code, friends: Friend[]}` |
| `POST /v1/friends` body `{code}` | `201 {ok:true, friend}`, or an error whose code is the reason: **400** `bad_code`, **404** `unknown_code`, **409** `self` / `already` / `full` |
| `DELETE /v1/friends/{id}` | `204`. `id` is the friend's code. Removes the friendship both ways |

```ts
interface Friend { id: string /* the friend's code */; name: string; city: string }
```

Links: Telegram `startapp=u_<code>`; other `/friends/add?c=<code>`.

### Leagues

- A league has an owner, members, and an **invite**: an opaque string the server returns and the app shares as it is. The server may make it just the league id. (The on-phone fake encodes the name into it, because it cannot look a league up.)
- The owner can remove members. Anyone can leave. A closed league (see admin) refuses joins.
- `memberCount` includes the caller.

| Call | Response |
| --- | --- |
| `GET /v1/leagues` | `{leagues: League[]}` the caller's leagues |
| `POST /v1/leagues` body `{name}` | `201 League`. Name 2-24 characters, else **400** `league_invalid` |
| `POST /v1/leagues/join` body `{invite}` | `200 {ok:true, league, already}`, or **400** `bad_invite`, **404** `not_found`, **409** `full`, **410** `closed` |
| `GET /v1/leagues/{id}` | `LeagueDetail`, or **404** if the caller is not a member |
| `POST /v1/leagues/{id}/leave` | `204` |
| `DELETE /v1/leagues/{id}/members/{memberId}` | `204`. Owner only (**403** otherwise) |
| `GET /v1/leagues/{id}/leaderboard?period=week\|today\|lastWeek` | `{entries: BoardRow[]}` |

```ts
interface League { id: string; name: string; invite: string; owner: boolean; memberCount: number; joinedAt: number /* epoch ms */ }
interface LeagueMember { id: string; name: string; city: string; you: boolean; owner: boolean }
interface LeagueDetail { league: League; members: LeagueMember[] }
interface BoardRow { id: string; name: string; city: string; score: number; daysPlayed: number; rank: number; me: boolean }
```

### The league board

Reuses the weekly board query, filtered to the league's members (`GET /v1/leagues/friends/leaderboard` filters to the caller's friends). Same scoring as `GET /v1/weekly/leaderboard`: a player's week is the **sum of their best 5 of 7 daily scores** (Monday to Sunday), a day's score is the Daily Challenge plus the capped games points. `period=today` ranks today's score only. `period=lastWeek` is the last full week, used for the crown on the previous winner. `rank` is competition ranking (ties share a rank). `me` marks the caller's row. Players with no score in the period are left out.

### Staff endpoints (`/v1/admin/...`)

| Call | Notes |
| --- | --- |
| `GET /v1/admin/leagues?q=&status=open\|closed&page=` | `{leagues: AdminLeague[]}`. `q` matches the league name, or the owner's name or user id |
| `GET /v1/admin/leagues/{id}` | `{league, members}`. **404 `league_not_found`** when missing (the portal tells that apart from a server with no leagues) |
| `POST /v1/admin/leagues/{id}/members/{userId}/remove` | **Admin only.** Body `{note}` (required). Returns the updated `{league, members}`. The owner cannot be removed (**409**). **409 `not_a_member`** if already gone |
| `POST /v1/admin/leagues/{id}/close` | **Admin only.** Body `{note}` (required). Returns the league with `status:'closed'`. **409 `league_closed`** if already closed |

```ts
type LeagueStatus = 'open' | 'closed';
interface AdminLeague { id: string; name: string; ownerId: number; ownerName: string | null; memberCount: number; status: LeagueStatus; createdAt: string; closedAt: string | null }
interface AdminLeagueMember { userId: number; name: string | null; role: 'owner' | 'member'; joinedAt: string }
interface AdminLeagueDetail { league: AdminLeague; members: AdminLeagueMember[] }
```

### Error codes added

`league_invalid` (400), `league_not_found` (404), `league_closed` (409), `not_a_member` (409), plus the refusals above.

### How the Go backend settles the open points

- Players are named to each other by their **code** (`Friend.id`, `LeagueMember.id`, `BoardRow.id`, the `memberId` in the owner's remove call). `city` is always `""`: the server stores no city.
- The league `invite` is a separate random 8-character string. The league `id` is its numeric id as a string.
- Limits: 50 friends each, 50 members a league, 10 open leagues owned per player (`409 league_limit`).
- `GET /v1/leagues/{id}` and the board are `404 not_found` for a non-member, a missing id and a **closed** league alike. A closed league also drops out of `GET /v1/leagues`.
- Leaving: the owner leaving passes ownership to the longest-standing member; the last member out closes the league. A removed player can rejoin with the invite.
- Extra errors: `409 cannot_remove_owner` (owner removes themselves), `409 owner_cannot_be_removed` (staff), `400 period_invalid`, `400 note_invalid`.
- Boards leave out flagged attempts and banned or deleted players. Unlike the public weekly board, a flagged player does not see their own row either.
- Staff's `memberCount` and member list include every member, banned ones too; players' counts do not.

---

## 3. Async friend duels

A duel is five questions, played by two players at different times. **The server is the referee**: it picks the questions, scores each turn, hides the opponent's answers until you have played, decides the outcome and pays once.

### Rules the server must enforce

- **Questions:** 5, chosen by the server from the shared question bank (the ids are the ones in the export made by `app/scripts/export-questions.mjs`), by `category` (`mixed` or a category id) and `level` (`mixed`, `easy`, `medium`, `hard`). **Never today's Daily Challenge questions**, so a duel cannot leak answers that count for prizes.
- **Opponent:** a friend (from section 2) or **open**. A friend sees the challenge in their list at once. An open challenge is accepted by whoever uses its link; the first to accept takes it (**409 `taken`** for anyone after).
- **Turns:** each player plays once. Replays are refused (**409 `already_played`**). The app sends, per question, the choice index it picked and the time in ms; the server scores it. A turn must answer all 5 (**400 `bad_turn`**).
- **Scoring** (same as the app, `app/src/lib/scoring.ts`): a right answer is 100 points plus a speed bonus of up to 50, `round(50 * (15000 - ms) / 15000)` with `ms` clamped to 0..15000. A wrong answer or a timeout (`pick: null`) is 0. In the question bank the first choice is the correct one, so a pick of `0` is right.
- **Hidden answers:** `theirs` is returned to a player **only once that player has played**. Before that it is omitted, otherwise reading the network would reveal which answers were right.
- **Outcome:** compare the two totals. Higher wins; equal is a draw.
- **Expiry:** an unplayed challenge expires 2 days after it was created (`expiresAt`). Expired duels are left out of lists, and a turn on one is refused (**410 `duel_expired`**).
- **Coins:** win 30, draw 15, loss 5, paid to each player when they claim. Use the wallet's idempotency key `duel:<duelId>:<userId>`, so a repeat claim pays nothing more. `claim` before both have played is **409 `not_finished`**.
- A voided duel (see staff) pays nothing, and any coins it paid are taken back.

### Player endpoints (`requireUser`)

| Call | Response |
| --- | --- |
| `GET /v1/duels` | `{duels: ApiDuel[]}`, newest activity first (`updatedAt`) |
| `POST /v1/duels` body `{category, level, opponent}` | `201 ApiDuel`. `opponent` is `{friendId}` or `{open: true}`. **404 `unknown_friend`** if not a friend |
| `POST /v1/duels/join` body `{invite}` | `200 ApiDuel` for the accepted duel. `invite` is the `share.code` from the challenger's `ApiDuel`. Refusals: **400 `bad_invite`**, **404** not found, **409** `own` / `already` / `taken`, **410** expired |
| `GET /v1/duels/{id}/questions` | `{questions}`: the content of the duel's five questions, first choice right, for its two players only. Staff may have written them after the app was built, so the app doesn't look them up in its own bank. **410 `update_required`** for an app too old to show them |
| `POST /v1/duels/{id}/turn` body `{answers: [{pick, ms}]}` | `ApiDuel` with `mine` filled in (and `theirs` if the opponent has played) |
| `POST /v1/duels/{id}/claim` | `ApiDuel` with `claimed: true` and `coins` |

The app polls `GET /v1/duels` about every 15 seconds while it is open (and on screen focus) to see a reply arrive. Push notifications are a later option.

```ts
type DuelCategory = string;   // 'mixed' or a category id from GET /v1/categories
type DuelStatus = 'yourTurn' | 'waiting' | 'finished' | 'expired';   // from the caller's point of view

type DuelOpponent =
  | { kind: 'friend'; id: string; name: string }
  | { kind: 'player'; name: string }        // someone who accepted an open challenge
  | { kind: 'open' };                       // nobody has yet

interface DuelAnswer { mark: 'correct' | 'wrong' | 'timeout'; points: number; pick?: number | null }

interface ApiDuel {
  id: string;
  questions: string[];                       // 5 ids, in play order
  category: DuelCategory; level: 'mixed' | 'easy' | 'medium' | 'hard';
  role: 'challenger' | 'challenged';
  opponent: DuelOpponent;
  status: DuelStatus;
  createdAt: number; updatedAt: number; expiresAt: number;   // epoch ms
  mine?: DuelAnswer[];                       // present once the caller has played
  theirs?: DuelAnswer[];                     // present only once the caller has played AND the opponent has
  claimed: boolean; coins: number;           // coins this duel paid the caller; 0 until claimed
  share: { kind: 'challenge'; code: string } | null;   // an open challenge's link code. Null otherwise
}
```

Status, for the caller: `yourTurn` (they have not played, and it has not expired), `waiting` (they have played, the opponent has not), `finished` (both played), `expired`.

Links: Telegram `startapp=d_<base64url of the code>`; other `/duel/join?c=<code>`. The code is opaque; a server can use the duel id.

**On-phone fake only:** answers travel inside pasted codes (`LAYNOT:1.…`), so there is also a `reply` share kind and a "paste their reply" step. A real server has neither.

### Staff endpoints (`/v1/admin/...`)

| Call | Notes |
| --- | --- |
| `GET /v1/admin/duels?status=&q=&page=` | `{duels: AdminDuel[]}`. `status` is `open`, `waiting`, `finished`, `expired` or `voided`. `q` matches either player's name or user id |
| `GET /v1/admin/duels/{id}` | `AdminDuelDetail`. **404 `duel_not_found`** when missing (the portal tells that apart from a server with no duels) |
| `POST /v1/admin/duels/{id}/void` | **Admin only.** Body `{note}` (required). Cancels the duel and takes back any coins it paid. Returns the detail. **409 `duel_voided`** if already voided |

```ts
type AdminDuelStatus = 'open' | 'waiting' | 'finished' | 'expired' | 'voided';

interface AdminDuel {
  id: string; category: string; level: string; status: AdminDuelStatus;
  challengerId: number; challengerName: string | null;
  opponentId: number | null; opponentName: string | null;     // null while open
  challengerScore: number | null; opponentScore: number | null;  // null until that player has played
  winnerId: number | null;                                       // null for a draw or while unfinished
  createdAt: string; finishedAt: string | null;
}
interface AdminDuelDetail {
  duel: AdminDuel;
  questions: string[];
  challengerAnswers: { mark: 'correct' | 'wrong' | 'timeout'; points: number }[] | null;
  opponentAnswers: { mark: 'correct' | 'wrong' | 'timeout'; points: number }[] | null;
  voidNote: string | null;
}
```

### Error codes added

`duel_not_found` (404), `duel_expired` (410), `duel_voided` (409), `already_played` (409), `not_finished` (409), `bad_turn` (400), `unknown_friend` (404), `taken` (409).

### How the Go backend settles the open points

- `friendId` is the friend's code. `invite` / `share.code` is a random 8-character string, not the duel id.
- The duel `id` is its numeric id as a string. A join that finds nothing is `404 not_found`; the staff 404 is `duel_not_found`.
- Questions come from the practice pool: published, not expired, and **not** reserved for or scheduled in the Daily Challenge. `level` filters on the effective level. Fewer than 5 available is `409 not_enough_questions`.
- A player may have 20 unfinished duels at once (`409 duel_limit`). Extra errors: `400 opponent_invalid` (neither or both of `friendId` / `open`), `400 category_invalid`, `400 level_invalid`, `400 note_invalid`.
- The challenger of an open challenge can play before anyone accepts. Until they accept, the other player gets 404 on `turn`.
- A turn's `ms` must be 0 to an hour; over 15000 scores as 15000. `pick` is 0 to 3 or `null`.
- Expired duels and cancelled (voided) duels are left out of `GET /v1/duels`; a finished duel stays whatever its age, and can still be claimed.
- Void takes back at most the coins each player still has (coins never go below zero). A voided duel refuses `turn` and `claim` (`409 duel_voided`).
- Staff statuses: `voided`, else `finished`, else `expired`, else `open` (an open challenge nobody has accepted), else `waiting`.

---

## 4. Live Room

Real multiplayer: up to 200 players answer the same questions at the same time. **The server is the referee**: it issues the room code, picks the questions, runs the phase clock, scores every answer, hides other players' picks until the reveal, decides the ranks and pays. The phones only show what the server says, so a phone cannot cheat the clock or the score.

Transport is a **WebSocket** with small JSON messages, plus two REST calls to create and look up a room. (React Native has no native `EventSource`, and the app ships a native build as well as the web Mini App.) The app runs against an in-process fake that speaks exactly this protocol until `EXPO_PUBLIC_API_URL` is set; the fake's engine is `app/src/lib/live.ts` and its server is `app/src/services/api/local/roomServer.ts`, so they are the reference for the rules below.

### Rules the server must enforce

- **Room code:** 4 digits, `1000`–`9999`, issued by the server and not in use by another open room. Codes are **reused** once a room has closed, so a code never identifies a game: every game also gets a unique `gameId`, which is what coins and stats are keyed on.
- **Size:** at most **200** players, the host included, or fewer if staff set a lower largest size (50 until they change it) or the host chose a smaller room. Joining a full room is refused (`room_full`). The host needs **at least 2 players** to start (`need_players`).
- **Lobby:** the host creates the room and is its first player. Anyone with the code can join until the host starts. The host can **remove** a player (`kick`, lobby only). A removed player cannot rejoin that room (`kicked`).
- **Start:** host only (`not_host`), from the lobby. The server freezes who is playing. After the start, a **new** player is refused (`room_started`); a player who was already in **resumes** (see Resume).
- **Start countdown:** the host may set one in the lobby (`countdown {seconds}`, 10 to 600), change it by setting it again, or cancel it (`0`). It runs on the server's clock. At zero the game starts if 2 or more players are in the lobby; with fewer the countdown is cleared and the host is sent `need_players`. The host can still start by hand at any time.
- **Event room:** staff may mark one open room as the current event room. `GET /v1/event-room` says which it is, and one permanent link (`?startapp=e_live`) always leads there. When the event room's game is over, or its host closed it, the **next room the same host opens** becomes the event room. A room that staff closed is not followed by another. The event stays on, with no room, until staff end it.
- **Who opens a room:** admins only, unless a staff setting opens it to everyone. An admin also chooses the size (up to the setting's largest) and the topic: a named question pool or a category.
- **Questions:** 7 unless an admin has set another number (3 to 20; `total` in the snapshot), chosen by the server when the room opens, easy to hard, from the room's topic (else the active pool), topped up with general questions when it is short, with a shuffled choice order per question. **Never today's Daily Challenge questions**, as in duels. The snapshot carries the question's bank id, its content and the display `order` (indexes into its choices); the first choice is the right one, so a pick of `0` is correct.
- **Phase clock** (all on the server's clock):
  1. `question` for **15 s** (`QUESTION_TIME_MS`), or less if **every** player has answered. A player who has dropped counts as not answered, so the question runs the full time unless they answer. A player who has left counts as answered. If someone still hasn't answered at 15 s, the server **waits up to 2 s more** for an answer on its way: the phase stays `question`, `endsAtServer` stays at 15 s so the phones' timers end there, and nothing is revealed. The reveal starts when the last answer arrives or the wait runs out.
  2. `reveal` for **3 s**: the right answer, each player's own result, and how the room answered.
  3. The next question, or `final` after the last reveal. The ranking is shown only there.
  Nobody can skip a reveal: it belongs to the whole room, so there is no "next" message.
- **Answering:** `answer {index, pick, clientMs}` for the **current** question only. Refused when the question is not the current one or is over (`too_late`), when it arrives after 15 s and was tapped after 15 s (`clientMs` > 15000, also `too_late`), when `index` or `pick` is not valid (`bad_answer`: `pick` is `0`–`3`), or when the player already answered (`already_answered`); the first answer stands. A player who never answers scores 0 (a timeout).
- **Scoring** (same as the app, `app/src/lib/scoring.ts`): a right answer is 100 points plus a speed bonus of up to 50, `round(50 * (15000 - ms) / 15000)`; a wrong answer or a timeout is 0. `ms` is **not trusted**: the phone reports `clientMs` (how long it showed the question), but the server uses `clamp(clientMs, elapsed − 3000, elapsed)`, never below 0, where `elapsed` is how long after the question started the server received the answer, at most 15000. So a phone may claim up to 3 s of network delay but can never claim to have answered earlier than the server could have seen it.
- **Hidden until the reveal:** during a question a snapshot says only **who has answered** (`players[].answered`), never what anyone picked. A player's own `points` for the current question are also withheld until the reveal. `standings` and `picks` are `null` outside their phases.
- **Ranking:** by total points, highest first. Equal totals **share a rank** (1, 1, 3) and are listed by name, then player id, so every phone and the server agree.
- **Coins:** **5 per right answer, plus 25 for first place** (a tie for first pays the bonus to each). Sent to each player in their `final` snapshot as `coins`, and paid with the wallet's idempotency key **`room:<gameId>:<userId>`**, so a repeat can never pay twice. Do not key on the room code: codes are reused. Until the server wallet exists the app pays through `grantReward` with that same key.
- **Leaving:** `leave` in the lobby removes the player, and **a host who leaves the lobby closes the room for everyone** (`closed`, `host_left`). `leave` mid-game removes the player from the standings and pays nothing; the others are not held up. If nobody is left, the room closes. After `final`, `leave` is only a disconnect.
- **Closing:** a room closes when the host leaves the lobby (`host_left`), when staff close it (`admin`), when a lobby sits **30 minutes** with no activity, or **2 minutes after `final`** (`expired`). Everyone connected is sent `closed` and disconnected. A player who comes back to a closed room is sent `closed` again, so keep the reason for about 10 minutes.
- **Resume:** a dropped player keeps their place. Reconnecting with the same room code and the same user sends a fresh snapshot of the current phase. While away the player is shown as `connected: false`. The clock does not pause for them. A second connection by the same user replaces the first, which is sent `closed`, `replaced` so that it stops reconnecting; the room stays open, and that phone can take the game back by joining again. `join` may carry `instance`, a random id for one run of the app: a new connection with the same `instance` as the old one replaces it silently.

### Player endpoints (`requireUser`)

| Call | Response |
| --- | --- |
| `GET /v1/rooms/options` | `200 RoomOptions`: whether the caller may open a room and, for an admin, the size limit, the range for the number of questions, and topics |
| `GET /v1/rooms/pool-count?pools=1,2` | Admins. `200 {total, left}`: the pools counted together, each question once |
| `POST /v1/rooms` | Optional body `{maxPlayers?, questions?, poolId?, poolIds?, category?}` (admins). `poolIds` mixes several pools. `201 RoomInfo`. The caller is the host and the room is in the lobby. **403** `rooms_admin_only` / `forbidden`, **400** `max_players_invalid` / `questions_invalid` / `topic_invalid`, **409** `not_enough_questions` |
| `GET /v1/rooms/{code}` | `200 RoomInfo`. Does not join. Refusals: **404** `room_not_found`, **409** with code `full` or `started` (the caller is not in it), **410** `room_closed` |
| `GET /v1/rooms/{code}/live` | WebSocket upgrade (see below) |
| `GET /v1/event-room` | `200 {on: boolean, room: RoomInfo \| null, canJoin: boolean}`. `canJoin` is for the caller: someone already in a started event room may go back in, a finished game is never joinable. The app asks about every 3 s while a player waits, at slightly different times. **404** from an older server means no event |

A caller who is **already in** a room that is full or started gets `200`, so a dropped player can reopen it.

### The socket

`wss://<api>/v1/rooms/{code}/live`. The browser WebSocket API cannot set headers, and a token in the URL ends up in logs, so **the first message is `join` with the access token**. Messages are JSON, one per frame.

```ts
type ClientMessage =
  | { type: 'join'; token?: string; name?: string; compact?: boolean; roster?: boolean; instance?: string }   // first message, and again after every reconnect
  | { type: 'start' }                                  // host only
  | { type: 'answer'; index: number; pick: number; clientMs: number }
  | { type: 'kick'; playerId: string }                 // host only, lobby only
  | { type: 'countdown'; seconds: number }              // host only, lobby only. 0 cancels
  | { type: 'ping'; id: number }                        // answered with pong, to measure the connection
  | { type: 'leave' };

type ServerMessage =
  | RoomSnapshot
  | { type: 'answered'; index: number; ids: string[] }   // only to a client that joined with compact
  | { type: 'players'; set: Player[]; left: string[] }                          // only with roster
  | { type: 'countdown'; startsAtServer: number | null; serverNow: number }     // only with roster
  | { type: 'pong'; id: number; serverNow: number }                             // only after a ping
  | { type: 'error'; code: RoomErrorCode; message: string }
  | { type: 'closed'; reason: 'host_left' | 'admin' | 'expired' | 'replaced' }
  | { type: 'kicked'; by: 'host' | 'admin' };

type RoomErrorCode = 'room_not_found' | 'room_full' | 'room_started' | 'kicked'      // the server hangs up after these
                   | 'not_host' | 'need_players' | 'bad_answer' | 'already_answered' | 'too_late';   // the game goes on

interface RoomInfo { code: string; hostName: string; players: number; maxPlayers: number; phase: 'lobby' | 'question' | 'reveal' | 'final' }

interface RoomSnapshot {
  type: 'state';
  code: string;
  gameId: string;                        // unique per game; the key for coins
  you: string;                           // the receiving player's id
  hostId: string;
  maxPlayers: number;
  phase: 'lobby' | 'question' | 'reveal' | 'final';
  index: number;                         // current question, 0-based. -1 in the lobby. The last question in `final`
  total: number;                         // questions in this game: 7 by default
  question: {
    id: string; order: number[];
    category: string; difficulty: 'easy' | 'medium' | 'hard';
    text: { en: string; am: string }; choices: { en: string; am: string }[]; fact: { en: string; am: string };
  } | null;                              // null in the lobby and in `final`. The fake sends only id and order
  topic?: { poolId?: number; poolIds?: number[]; category?: string };   // the host's choice; pools are sent to the host only. One pool is poolId, several are poolIds
  startedAtServer: number;               // when this phase began, server clock, epoch ms
  endsAtServer: number | null;           // when it ends. null in the lobby and in `final`
  startsAtServer: number | null;         // lobby countdown, server clock; null when none. Missing on an older server
  serverNow: number;                     // the server's clock when this snapshot was made
  players: { id: string; name: string; host: boolean; connected: boolean; answered: boolean }[];
  yours: ({ pick: number | null; points: number | null } | null)[];   // the receiver's answers so far; null = no answer
  standings: { id: string; name: string; score: number; correct: number; rank: number }[] | null;   // final only
  picks: number[] | null;                // % of the room per choice. reveal only
  coins: number | null;                  // final only: what this game paid the receiver
}
```

**Snapshots are whole.** Send one at once to a player on `join` (including a resume) and after their own answer, and to everyone on each phase change and kick. Other players joining, leaving, dropping or answering are sent together at most 4 times a second. To a client that joined with `compact: true`, answers alone are sent as `answered`: mark those players as having answered question `index`, and ignore it if that isn't the current question. A message that fails (`error`) goes only to the sender.

**Large rooms.** Sending the whole list for every arrival costs each phone about 1.7 MB in a room of 200. So a client that joined with `roster: true` is sent only what changed: `players`, where you first remove the ids in `left`, then replace or add those in `set` by `id` (new ones go last). Applying the same message twice does no harm. It still gets a whole snapshot on `join`, on each phase change and after its own answer. A client without `roster` gets whole snapshots as before.

**New messages and older copies.** A client must ignore a message type it does not know. The presence of `startsAtServer` tells the app that the server understands `countdown` and `ping`; without it the app sends neither. `endsAtServer` stays `null` in the lobby, countdown or not, because older apps expect that.

**Clock.** Phones do not use their own clock to decide what phase it is. Each snapshot carries `serverNow`; the app keeps `serverNow − localReceiveTime` for the last 8 snapshots and uses the **largest**, because delay can only make a sample smaller. It then counts down to `endsAtServer` on that clock, and sends `clientMs = serverClock − startedAtServer` with an answer.

**Reconnect.** The app reconnects after an unclean close with the same code, waiting 1 s, 2 s, 4 s, then 5 s each time until the room is gone or the player leaves. After three failures it shows "offline" with a Retry button, and keeps trying. It sends `join` each time and expects a snapshot; an attempt without one after 15 s counts as failed. After `unauthorized` it renews its access token and tries again. (Older copies of the app stop after the third failure.) It does **not** reconnect after `closed`, `kicked` or an error that ends the connection. Send a WebSocket ping about every 20 s, so a silently dead connection is noticed and the player shown as `connected: false`.

**Unconfirmed answers.** The app keeps an answer until a snapshot shows it in `yours` or the question ends. After a reconnect, if the first snapshot is still that question and `yours` has no answer, it sends the same `answer` again, with the `clientMs` of the original tap. `already_answered` means an earlier copy got through.

### Staff endpoints (`/v1/admin/...`, editor or admin unless noted)

| Call | Notes |
| --- | --- |
| `GET /v1/admin/rooms` | `{rooms: AdminRoom[]}`: the rooms open now, newest first. Ended games are in the history |
| `GET /v1/admin/rooms/{id}` | `AdminRoomDetail`. **404 `room_not_found`** once it has closed (the portal tells that apart from a server with no live rooms). `{id}` is the game id, not the code. Once started, `players` are highest score first |
| `GET /v1/admin/room-history?page=` | `{games: RoomGame[], total, page}`: started games that have ended, the latest started first, 50 a page |
| `GET /v1/admin/room-history/{id}` | `{game: RoomGame, players, questions}`, players highest score first. **404 `game_not_found`** |
| `GET /v1/admin/event-room` | `{link: string, on: boolean, gameId: string \| null}`. `link` is empty until the server has `TG_BOT` and `TG_APP` |
| `PUT /v1/admin/event-room` | **Admin only.** Body `{gameId}`: that open room becomes the event room; `null` ends the event. Same answer as GET. **404 `room_not_found`**, **409 `room_finished`** |
| `POST /v1/admin/rooms/{id}/close` | **Admin only.** Body `{note}` (required). Closes the room for everyone (`closed`, `admin`). The game pays no coins. `204` |
| `POST /v1/admin/rooms/{id}/players/{userId}/kick` | **Admin only.** Body `{note}` (required). Removes the player (`kicked`, `admin`) and bars them from the room. Works in any phase. Returns `AdminRoomDetail`. **404 `room_player_not_found`** |

```ts
interface RoomGame {
  id: string; code: string;
  hostId: number; hostName: string | null;
  category: string; poolIds: number[]; poolNames: string[];   // the host's choice, if any
  poolId: number | null; poolName: string;  // the first pool and all the names in one text, for older portals
  maxPlayers: number; questions: number; players: number;
  createdAt: string; startedAt: string; endedAt: string;
  ended: 'finished' | 'closed' | 'abandoned' | 'shutdown';
}
// GET /v1/admin/room-history/{id} also returns:
//   players:   { userId, name | null, host, left, rank | null, score, correct, coins }[]
//   questions: { index, questionId, text: { en, am }, right, wrong, noAnswer }[]   // those asked

interface AdminRoom {
  id: string; code: string;
  hostId: number; hostName: string | null;
  phase: 'lobby' | 'question' | 'reveal' | 'final';
  index: number; total: number;          // index is -1 in the lobby
  players: number; maxPlayers: number;
  createdAt: string; startedAt: string | null;
}
interface AdminRoomPlayer { userId: number; name: string | null; host: boolean; connected: boolean; score: number | null; correct: number | null }
interface AdminRoomDetail { room: AdminRoom; players: AdminRoomPlayer[] }
```

The portal polls these (5 s for the list, 3 s for one room) rather than using the socket.

### Error codes added

`room_not_found` (404), `room_full` (409), `room_started` (409), `room_closed` (410), `kicked`, `not_host`, `need_players`, `bad_answer`, `already_answered`, `too_late` (socket `error` messages), `room_player_not_found` (404), `room_finished` (409).

### How the Go backend settles the open points

- **Player ids are referral codes** (8 characters), in `you`, `hostId`, `players[].id`, `standings[].id` and `kick {playerId}`; never a user id. `city` is always `""`. Staff endpoints use real user ids.
- The game id is `<code>-<base36 start time>`; the staff `{id}` is that game id. A code may be reused once its room has closed, as a new game.
- The first socket message must be `join {token}` (optionally `name`, used only if the player has no display name), within 10 s. Extra socket errors: `unauthorized`, `bad_message`. `GET /v1/rooms/{code}` answers `409 kicked` for a player removed from that room, and `409 full` / `started` are not applied to players already in the room.
- A player may host 3 rooms at once (`409 room_limit`). If no code is free: `503 no_codes`.
- Questions: unplayed ones of the room's topic first, then its longest unused; only a topic with too few is filled up from the practice pool (never Daily-reserved), 30% easy, 40% medium, 30% hard (2, 3 and 2 of 7). A question in a live pool appears in live rooms only. Staff manage pools and the three room settings under `/v1/admin/live-pools` and `/v1/admin/live-rooms/settings` (see `backend/README.md`).
- Phase clock: tick every 250 ms; a late tick does not stretch the game (each phase starts when the previous one was due to close). A question ends at once when every player has answered, dropped ones included. Players who left don't count. Otherwise it closes 2 s after its time (`LateAnswerMs`).
- `clientMs` is clamped to within 3000 ms of the server's own measure and never above it. Points are `scoring.Points`, shared with duels.
- Coins at the final: 5 per correct answer plus 25 to everyone tied for first, paid once per player (ledger kind `room`, request id `room:<gameId>:<userId>`). A failed payment is retried every tick. Closing by staff pays nothing.
- Staff: `409 host_cannot_be_removed`, `400 note_invalid`; closes and kicks are written to `room_events`. A kicked player is barred from that game.
- Whether an event is on is saved (setting `live_event_on`); its current room is not, since rooms aren't. After a restart, players on the event link wait until an admin marks a new room. Marking and ending are written to `room_events`.
- Rooms are in memory: a server restart ends every game. Closed rooms are remembered for 10 minutes so a late joiner hears `closed`; a finished room closes 2 minutes after the final, an idle lobby after 30 minutes.

### On-phone fake only

- Other players are **bots** (up to 7, joining over the first few seconds). Any unused code from `1000` up opens a **bot-hosted demo room** that starts on its own once the bots are in. A real server has neither.
- Rooms live in memory and are gone when the app restarts, so resuming after a reload says the room was not found.
- The fake's questions and bot answers are derived from the code and the date. A real server may choose freely.
- The demo screen has "Drop the Live Room connection" (to see the reconnect banner and resume) and "Close my room as an admin". It can also turn on a demo event, whose bot host opens a new room a while after each game starts.

### Known limits

- The right answer is the first choice in the shared bank, which the app already holds, so a modified app could read it. Live Room coins are small; if they ever carry prizes the server should hold the answers and the app should send picks only.
- Coins are still paid by the app through `grantReward` until the server wallet takes over. When it does, the app must stop paying them itself, or players are paid twice.

### Future: host-curated scheduled sessions

Not built. An editor would choose a question set and a start time for a public session players can find and join from the app, reusing the Daily schedule's question picker. That needs a question-set model, `/v1/admin/sessions` endpoints, and an app screen to list and join sessions. Recorded in `admin/BACKEND_GAPS.md`.
