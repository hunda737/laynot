# Backend gaps

Things the admin portal would like from the API but can't get today. `backend/` is off limits for the portal work, so each one is either left out or worked around. Each entry says what the portal does instead.

## Known when the portal was specified

| Gap | What the portal does instead |
| --- | --- |
| **No names behind user ids.** Revisions, reports and `createdBy`/`updatedBy`/`reviewedBy` carry only ids, and only admins can call `/v1/admin/users`. | Shows `User #id` everywhere. |
| **No dashboard endpoint.** No counts by category or difficulty and no daily play numbers over time. (Per-question answer stats now come with the question detail, and **Pool health** shows what is running out.) | No dashboard screen. |
| **No list of flagged Daily Challenge attempts.** The server records `daily_attempts.flagged` but no endpoint returns it. | No review screen for flagged attempts. |
| **No bulk status changes and no question deletion.** | Submit, approve and retire work on one question at a time. Retiring a question is how you remove it. New questions can be added in bulk with **Import CSV** (drafts only). |
| **No sponsors, prizes or weekly leaderboard.** The daily leaderboard exists (`GET /v1/daily/leaderboard`); the weekly board and prizes are later backend phases. | The portal has no leaderboard screen. |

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

