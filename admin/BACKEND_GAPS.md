# Backend gaps

Things the admin portal would like from the API but can't get today. `backend/` is off limits for the portal work, so each one is either left out or worked around. Each entry says what the portal does instead.

## Known when the portal was specified

| Gap | What the portal does instead |
| --- | --- |
| **No names behind user ids.** Revisions, reports and `createdBy`/`updatedBy`/`reviewedBy` carry only ids, and only admins can call `/v1/admin/users`. | Shows `User #id` everywhere. |
| **No dashboard or stats endpoints.** No counts by category or difficulty, no daily play numbers, no per-question accuracy. | No dashboard screen. |
| **No list of flagged Daily Challenge attempts.** The server records `daily_attempts.flagged` but no endpoint returns it. | No review screen for flagged attempts. |
| **No bulk actions and no question deletion.** | Questions are handled one at a time. Retiring a question is how you remove it. |
| **No sponsors, prizes or leaderboards.** These are later backend phases. | Not built. |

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
