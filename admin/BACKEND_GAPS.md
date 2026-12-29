# Backend gaps

Things the admin portal would like from the API but can't get today. `backend/` is off limits for the portal work, so each one is either left out or worked around. Each entry says what the portal does instead.

## Known when the portal was specified

| Gap | What the portal does instead |
| --- | --- |
| **No names behind user ids.** Revisions, reports and `createdBy`/`updatedBy`/`reviewedBy` carry only ids, and only admins can call `/v1/admin/users`. | Shows `User #id` everywhere. |
| **The dashboard's numbers are small.** `GET /v1/admin/dashboard` has player counts, what is waiting for staff and a week of Daily Challenge plays. There are no longer trends, no Topic Play or mini-game numbers, and no question counts by category or difficulty. | The **Dashboard** shows today and the last 7 days only. |
| **No list of flagged Daily Challenge attempts.** The server records `daily_attempts.flagged` but no endpoint returns it. | No review screen for flagged attempts. |
| **No bulk status changes and no question deletion.** | Submit, approve and retire work on one question at a time. Retiring a question is how you remove it. New questions can be added in bulk with **Import CSV** (drafts only). |
| **No daily leaderboard screen.** Prizes and sponsors now exist (see the **Prizes** and **Sponsors** screens), and the weekly board shows who is prize-eligible. The daily board (`GET /v1/daily/leaderboard`) is player-facing and has no portal screen. | The portal's **Leaderboard** screen shows the weekly board only. |

## Found while building

| Gap | Where it shows | What the portal does instead |
| --- | --- | --- |
| **The reports and users lists return no `total`.** The response is `{reports, page}` or `{users, page}`. | Reports and Users pagination | Previous / Next only. "Next" is enabled when a page comes back full (50 rows), so a list of exactly 50 shows one empty page at the end. No "page 3 of 9" and no total count. |
| **No count-only or grouped-count endpoint for questions.** | The status tabs on Questions (All, Draft, In review, Published, Retired) each show a count | Makes five parallel list requests and reads `total` from each. Each fetches a full page of rows it throws away. A `GET /v1/admin/questions/counts?...` returning `{draft, in_review, ...}` would replace all five. |
| **The questions list can't be sorted.** It is always ordered by `ord`. | Review queue is meant to be "oldest first" | Sorts only the 50 rows on the current page by `updatedAt`. Once more than 50 questions are in review, page 2 is not older than page 1. A `sort=updatedAt` parameter would fix this. |
| **A report's `questionText` is English only.** | Reports page | Shows English text. The Amharic text needs another request per question. |
| **No way to filter users by role.** | Users page | An admin who wants to see all editors has to scroll or search by name. A `role=` filter would help when promoting and reviewing access. |
| **`PATCH /v1/admin/questions/{id}` skips the conflict check when `version` is `0` or missing.** | Anything that calls the API directly | The portal always sends the version it loaded. Another client that forgets it silently overwrites. A missing version should probably be a `400`. |
| **Approve doesn't record who made the last edit.** A transition changes `updated_at` but not `updated_by`, and revisions are capped at 50. | "You made the last edit" check on Approve | Uses `updatedBy` from the question, which is correct for the server's own rule (the server checks the same field). It does not know about edits older than the newest revision. |
| **The detail endpoint returns open reports only.** | Question detail page | Resolved and dismissed reports for a question are visible only in the Reports page with the status filter and `?question=` set. |
| **No per-day participation numbers.** The schedule list shows how many started a played day, but not completions or average score. | Daily Challenge | Shows "N players have started it" only. |

## Endpoints the portal expects

All of them are served: Referrals (`/referrals`), Leagues (`/leagues`), Duels (`/duels`) and Live rooms (`/live`). The screens are written against [../docs/social-api-contract.md](../docs/social-api-contract.md); a server older than these endpoints still gets "isn't available on this server yet" in place of data.

The duel detail page shows question **ids** only: the admin API has no way to fetch a question by the shared-bank id a duel uses. There is also no repeated-pairing or abuse view for duels (the same kind of gap as the missing list of flagged Daily attempts).

Open rooms live in memory, so a server restart ends every open game. Started games are kept once they end, under Live rooms → History; a game is lost if the server is killed before saving it, and games from before the history existed aren't there. Staff closes and removals are kept in `room_events`, which the history doesn't show yet (who closed a game, and why). The monitor polls (5 s for the list, 3 s for a room) instead of using the players' WebSocket, which keeps staff on plain REST and needs no extra auth path.

**Live question pools and room settings are built** (Live question pools, and the settings panel on Live rooms). **Still not built: scheduled sessions** with a start time for a public game, which need endpoints that do not exist (`/v1/admin/sessions`) and an app screen to find and join one (contract §4, "Future").
