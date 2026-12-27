# Prompt: build the Laynot admin portal

You are building **the Laynot admin portal**, a web app that staff use to manage the quiz's question bank, handle player reports, preview the Daily Challenge, and manage users. The portal lives in `admin/` of this repo. It talks only to the existing Go API in `backend/`. Read this whole file before writing any code.

## 1. Context

Laynot is a bilingual (English / Amharic) daily trivia quiz for an Ethiopian audience. The repo has four parts:

```
trivia/
├── app/        Expo / React Native player app (also built for web as a Telegram Mini App).
│               app/src/data/bank/*.ts holds the original 800-question bank.
├── server/     Node Telegram bot: reminders, broadcasts. Not used by the portal.
├── backend/    Go + PostgreSQL API. The portal's only data source. See backend/README.md.
│   ├── cmd/laynot/          CLI: serve | migrate | seed | promote
│   └── internal/
│       ├── auth/            Telegram initData, phone OTP, JWTs, role middleware
│       ├── user/            accounts, sessions, admin user management
│       ├── question/        bank, review workflow, reports, practice, Daily Challenge
│       ├── httpx/           JSON + error envelope, CORS, rate limit
│       └── server/          routing (server.go) + end-to-end tests (server_test.go)
└── admin/      ← you build this
```

**Do not change `backend/`, `app/` or `server/`.** If a screen needs data the API doesn't return, leave the feature out and list it in `admin/BACKEND_GAPS.md` (section 9 already lists the known ones). When the code and this prompt disagree, trust the code: the handlers are in `backend/internal/question/handlers.go` and `backend/internal/user/handlers.go`.

## 2. Stack

- **Vite + React + TypeScript** (strict mode). Use current stable versions and npm.
- **React Router** for routes.
- **TanStack Query** for server state. Don't keep a separate copy of server data in a store.
- **react-hook-form + zod** for the question editor.
- **Tailwind CSS** for styling. Use one small set of shared components; no component library is required.
- **Vitest + React Testing Library** for tests.
- Fonts: Inter (or the system font) for Latin text and **Noto Sans Ethiopic** for Amharic. Amharic text has to render well everywhere it appears.

Config: `admin/.env.example` with `VITE_API_URL=http://localhost:8080`. The API's port comes from `PORT` in `backend/.env`. On some machines 8080 is taken, so the URL must be easy to change.

## 3. Project structure

```
admin/
├── PROMPT.md                 this file
├── BACKEND_GAPS.md           API features the portal needs but the backend lacks
├── README.md                 setup, scripts, how to sign in locally
├── .env.example
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
├── tailwind.config.ts
└── src/
    ├── main.tsx
    ├── app/
    │   ├── router.tsx        routes + role guards
    │   ├── Layout.tsx        sidebar nav, header with the signed-in user + sign out
    │   └── queryClient.ts
    ├── api/
    │   ├── client.ts         fetch wrapper: base URL, bearer token, error envelope, refresh (section 5)
    │   ├── types.ts          TypeScript types mirroring the Go JSON (section 4)
    │   ├── auth.ts           otp request/verify, refresh, logout, me
    │   ├── questions.ts      list, get, create, update, transition
    │   ├── reports.ts
    │   ├── daily.ts
    │   └── users.ts
    ├── auth/
    │   ├── AuthProvider.tsx  session state, current user, sign-in and sign-out
    │   ├── tokenStore.ts
    │   ├── RequireRole.tsx
    │   └── LoginPage.tsx
    ├── features/
    │   ├── questions/
    │   │   ├── QuestionsPage.tsx       list + filters
    │   │   ├── QuestionPage.tsx        detail: content, preview, workflow, history, reports
    │   │   ├── QuestionEditor.tsx      shared by create and edit
    │   │   ├── ChoicesEditor.tsx
    │   │   ├── PlayerPreview.tsx
    │   │   ├── WorkflowActions.tsx
    │   │   ├── RevisionHistory.tsx
    │   │   └── questionSchema.ts       zod rules that match the server's
    │   ├── reports/ReportsPage.tsx
    │   ├── daily/DailyPreviewPage.tsx
    │   └── users/UsersPage.tsx
    ├── components/          Button, Input, Select, Textarea, Badge, StatusBadge, DataTable,
    │                        Pagination, Dialog, ConfirmDialog, Toast, EmptyState, ErrorBanner,
    │                        BilingualField (en + am side by side)
    └── lib/
        ├── errors.ts         ApiError class + friendly messages for each error code
        ├── format.ts         dates (shown in Africa/Addis_Ababa), numbers
        └── eat.ts            today's date in EAT as YYYY-MM-DD
```

## 4. The API

The base URL is `VITE_API_URL`. Every body is JSON. Timestamps are RFC 3339 strings. IDs are JSON numbers, which are safe in JS.

### Errors

Every failure returns `{"error": {"code": string, "message": string}}`. The `message` is readable, so show it. Branch on `code`. Common codes:

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `bad_json`, `question_invalid`, `category_invalid`, `note_required`, `phone_invalid`, `otp_invalid`, `day_invalid`, `role_invalid`, `status_invalid`, `self_edit` | Bad input. `question_invalid` lists every problem, separated by `; ` |
| 401 | `unauthorized`, `token_invalid` | No access token, or an expired one. Refresh, then retry once |
| 403 | `forbidden`, `banned` | The role isn't allowed, or the account is banned |
| 404 | `not_found` | |
| 409 | `version_conflict`, `bad_status`, `already_reported` | The state changed under you |
| 429 | `rate_limited` | Slow down. OTP requests are limited to 1 a minute and 5 an hour per phone |
| 500 | `internal` | |

### Types (put these in `src/api/types.ts`)

```ts
type Localized = { en: string; am: string };
type Role = 'player' | 'editor' | 'admin';
type QuestionStatus = 'draft' | 'in_review' | 'published' | 'retired';
type Difficulty = 'easy' | 'medium' | 'hard';

interface User {
  id: number; displayName: string; phone: string | null; lang: 'en' | 'am'; tzOffset: number;
  adult: boolean; role: Role; status: 'active' | 'banned' | 'deleted';
  telegram: { id: number; username?: string } | null; createdAt: string; lastSeenAt: string;
}

interface Session {
  accessToken: string; accessTokenExpiresAt: string;   // 15 minutes
  refreshToken: string; refreshTokenExpiresAt: string; // 30 days; replaced on every refresh
  user: User; isNew: boolean;
}

interface Category { id: string; sortOrder: number; icon: string; name: Localized }

interface Question {
  id: string;                       // "bks-101", "gen-26"; assigned by the server
  category: string; difficulty: Difficulty;
  text: Localized;
  choices: [Localized, Localized, Localized, Localized]; // choices[0] IS ALWAYS THE CORRECT ANSWER
  fact: Localized;                  // shown after answering
  daily: boolean;                   // eligible for the Daily Challenge pool
  status: QuestionStatus; ord: number; version: number;
  createdBy: number | null; updatedBy: number | null; reviewedBy: number | null;
  createdAt: string; updatedAt: string; publishedAt: string | null;
}

interface QuestionListItem extends Question { openReports: number }

interface Revision {
  id: number; version: number;
  action: 'created' | 'edited' | 'submitted' | 'approved' | 'rejected' | 'retired' | 'reopened';
  snapshot: { category: string; difficulty: Difficulty; text: Localized;
              choices: Localized[]; fact: Localized; daily: boolean };
  actorId: number | null; note: string; createdAt: string;
}

interface Report {
  id: number; questionId: string; questionText: string; userId: number;
  reason: 'wrong_answer' | 'typo' | 'unclear' | 'offensive' | 'other'; note: string;
  status: 'open' | 'resolved' | 'dismissed'; createdAt: string;
  resolvedBy: number | null; resolvedAt: string | null;
}

interface QuestionDetail extends Question { revisions: Revision[]; reports: Report[] } // newest revision first, max 50; open reports only

interface DailyPreview {
  day: string; number: number;      // "Laynot #26"
  frozen: boolean;                  // true once served to players; it will not change
  items: { order: [number, number, number, number]; question: Question }[]; // order[k] = index into choices shown at position k
}
```

### Endpoints the portal uses

Authentication. Staff sign in with their phone. Telegram sign-in only works inside Telegram, so the portal doesn't offer it.

| Method | Path | Body → Response |
| --- | --- | --- |
| POST | `/v1/auth/otp/request` | `{phone}` → 204. Accepts `09…`, `9…`, `+2519…`, `07…` |
| POST | `/v1/auth/otp/verify` | `{phone, code}` → `Session` |
| POST | `/v1/auth/refresh` | `{refreshToken}` → `Session` (new refresh token) |
| POST | `/v1/auth/logout` | `{refreshToken}` → 204 |
| GET | `/v1/me` | → `User` |
| GET | `/v1/categories` | → `{categories: Category[]}`, in display order |

Questions (editor or admin):

| Method | Path | Body → Response |
| --- | --- | --- |
| GET | `/v1/admin/questions?status=&category=&difficulty=&q=&page=` | → `{questions: QuestionListItem[], total, page}`. 50 per page, sorted by `ord`. `q` matches an exact id or text in either language |
| POST | `/v1/admin/questions` | `{category, difficulty, text, choices, fact, daily}` → 201 `Question` (status `draft`) |
| GET | `/v1/admin/questions/{id}` | → `QuestionDetail` |
| PATCH | `/v1/admin/questions/{id}` | Any subset of `{category, difficulty, text, choices, fact, daily}` plus **`version`** (the version you loaded) → `Question`. A stale version → 409 `version_conflict` |
| POST | `/v1/admin/questions/{id}/{action}` | `{note?}` → `Question`. `action` is `submit`, `approve`, `reject` (note required), `retire` or `reopen` |
| GET | `/v1/admin/reports?status=open\|resolved\|dismissed\|all&question=&page=` | → `{reports: Report[], page}`. Defaults to `open`, oldest first |
| POST | `/v1/admin/reports/{id}/resolve` | `{status: 'resolved' \| 'dismissed'}` → 204 |
| GET | `/v1/admin/daily/{YYYY-MM-DD}` | → `DailyPreview` |

Users (admin only):

| Method | Path | Body → Response |
| --- | --- | --- |
| GET | `/v1/admin/users?q=&page=` | → `{users: User[], page}`. 50 per page, newest first. `q` matches name, phone (any format), user id, Telegram id or username |
| PATCH | `/v1/admin/users/{id}` | `{role?, status?: 'active' \| 'banned'}` → `User`. You can't change yourself (`self_edit`). A ban ends the user's sessions immediately |

### Workflow rules the server enforces (the UI should match them)

| Action | From → To | Who |
| --- | --- | --- |
| create | → `draft` | editor, admin |
| edit | `draft`, `in_review` | editor, admin |
| edit | `published`, `retired` | **admin only** (the change reaches players immediately) |
| submit | `draft` → `in_review` | editor, admin |
| approve | `in_review` → `published` | editor or admin, but **not the question's last editor (`updatedBy`)**, unless an admin |
| reject | `in_review` → `draft` | editor, admin. A note is required |
| retire | `published` → `retired` | editor, admin |
| reopen | `retired` → `draft` | editor, admin |

Validation, which the zod schema must mirror:
- Every `en` and `am` field is required.
- Length limits: text 300 characters, each choice 120, fact 500.
- The 4 choices must be distinct within each language (case-insensitive, after trimming).
- The server trims whitespace.

## 5. Auth and the API client (get this right)

- **Sign-in:** an editor or admin enters a phone number, receives a code, and enters it.
  - The Telegram bot sends the code, to staff only. The API answers the same for every number, so the page must not claim a code was sent.
  - Locally, `LOGIN_CODES=console` (the default) puts the code in the backend's log instead.
  - After verifying, check `session.user.role`. A `player` gets "This account doesn't have portal access" and is signed out.
- **Token storage:** keep the access token in memory and the refresh token in `localStorage` (an internal tool; accepted trade-off). On load, if a refresh token exists, refresh to restore the session.
- **Refresh:**
  - On a 401 `token_invalid`, refresh, then retry the request once.
  - Also refresh proactively about 1 minute before `accessTokenExpiresAt`.
- **Refresh must be single-flight.** The server replaces the refresh token on every use. If the same old token is sent twice (two tabs, or two requests that failed at once), the server sees a replay and **ends the whole session**. All concurrent callers must share one in-flight refresh promise. Across tabs, use `BroadcastChannel` or the `storage` event so only one tab refreshes and the others pick up the new token.
- **Ending a session:** if a refresh fails, clear everything and go to `/login`, keeping the page the user was on for after sign-in. Sign-out calls `/v1/auth/logout`.
- **Roles can change at any time.** The server checks the role on every request. A 403 on a page the user could open before means: refetch `/v1/me` and update the nav.
- **CORS:** the backend only allows origins listed in `CORS_ORIGINS` in `backend/.env`. Tell the user (in `admin/README.md`) to add the portal's origin, e.g. `http://localhost:5173`.

## 6. Screens

The sidebar shows: Questions · Review queue · Reports · Daily Challenge · Users (admins only). The header shows the user's name or phone, their role, and sign out.

1. **Login** (`/login`)
   - Phone step, then code step.
   - Show a countdown before "Resend code" is allowed (60s).
   - Show the server's message on `rate_limited` and `otp_invalid`.

2. **Questions** (`/questions`)
   - **Filters:** status tabs (All, Draft, In review, Published, Retired), each showing its `total` from a separate count call. Category select, difficulty select, and search. Keep all filters in the URL query string so views can be shared and survive reloads.
   - **Columns:** id, English text with the Amharic underneath in a smaller line, category, difficulty, a "Daily" badge, status, an open-reports count (highlighted when above 0), and when it was updated.
   - **Pagination:** 50 per page.
   - A "New question" button.

3. **Review queue** (`/review`): the Questions list filtered to `in_review`, oldest first in the UI, with approve/reject available from each row.

4. **Question detail** (`/questions/:id`):
   - **Content:** English and Amharic side by side. The correct answer is clearly marked: it is always `choices[0]`.
   - **Player preview:** shows the question the way players see it, in either language, with the choices shuffled. It reveals the correct answer and the fact after a click.
   - **Workflow buttons:** only the actions valid for the current status and role. Approve is disabled, with an explanation, when the current user is `updatedBy` and isn't an admin. Reject opens a dialog that requires a note. Retire asks for confirmation ("Players stop seeing this question").
   - **Revision history:** a timeline (action, version, who as `User #id`, when, note). Each entry can expand to a field-by-field diff against the previous snapshot.
   - **Open reports:** each with Resolve or Dismiss. Resolving often follows an edit, so "Edit question" sits right next to them.

5. **Create / edit** (`/questions/new`, `/questions/:id/edit`):
   - **Fields:** category, difficulty, a "Daily Challenge pool" toggle, the question text, 4 choices, and the fact. Every field has English and Amharic inputs side by side.
   - **Choices:** label the first one "Correct answer" and the other three "Wrong answer". Show a character counter against each limit.
   - **Validation:** validate in the browser with the zod schema. Also map a server `question_invalid` message back onto the matching fields where possible (e.g. `choices[2].am is required`).
   - **Editing:** send only the changed fields plus `version`.
   - **On `version_conflict`:** show a dialog ("Someone saved this question while you were editing") with two choices: reload their version, or keep your text and save again on top of the new version.
   - **Read-only cases:** for an editor viewing a published or retired question, the form is read-only and says why.
   - After create, go to the new question's detail page and offer "Submit for review".
   - Warn before leaving a form with unsaved changes.

6. **Reports** (`/reports`)
   - Status filter (Open by default).
   - Columns: question id with a link and its text, reason, note, reported (user id and date), and the actions.
   - Resolve and Dismiss update the row in place, with an optimistic update and a rollback on error.

7. **Daily Challenge** (`/daily`)
   - A date picker (defaults to today in EAT) and buttons for previous and next day.
   - Show "Laynot #N" and a badge: "Frozen — already served" or "Preview — may change until served".
   - List the 10 questions in order with their difficulty (easy → medium → hard) and choices in display order. Use `order` to mark which position is correct.
   - Note on the page: changing which questions are in the daily pool affects only days that haven't been served yet.

8. **Users** (`/users`, admins only)
   - Search box (name, phone, id, Telegram).
   - Columns: id, name, phone, Telegram username, role, status, joined, last seen.
   - Change role with a select; ban or unban with a confirmation that names the user. Both are disabled on your own row.

## 7. Quality bar

- **Rendering:** never use `dangerouslySetInnerHTML`. Question text is plain text.
- **Every data view has:** a loading skeleton, an empty state, and an error state with a retry. Every mutation gives toast feedback.
- **Accessibility:** works from the keyboard, with visible focus, labelled inputs, and dialogs that trap focus and close with Esc.
- **Layout:** usable from 1280px wide down to a 768px tablet. Phone width isn't needed.
- **Dates:** show them in Africa/Addis_Ababa time, with the full time on hover.
- **Amharic:** set `lang="am"` on Amharic text and fields so the Ethiopic font applies.
- **Code:** no `any` in API types. Every request goes through `api/client.ts`.

## 8. Verification

1. **Backend:** follow `backend/README.md` to migrate, seed, and run `serve`. Add `http://localhost:5173` to `CORS_ORIGINS`.
2. **First editor:** sign in once through the portal with a phone number, then make that user an editor or admin with `go run ./cmd/laynot promote <userID> admin` in `backend/`.
3. **Automated checks:** `npm run typecheck`, `npm run lint` and `npm test` all pass. At minimum, tests cover:
   - single-flight refresh: 3 parallel 401s produce exactly one `/v1/auth/refresh` call
   - the zod schema against the server's rules
   - which workflow actions are visible for each status and role
   - the version-conflict path
4. **Manual walkthrough** with two staff accounts:
   - (a) Editor A creates a question, then submits it.
   - (b) Editor A can't approve it.
   - (c) Editor B approves it.
   - (d) Editor B can't edit it now that it's published, but an admin can.
   - (e) Open the same question in two tabs, save in one, and the other shows the conflict dialog.
   - (f) A report filed by a player (`POST /v1/questions/{id}/report` with a player token) shows up, and resolving it removes it from Open.
   - (g) Daily preview: today is frozen and tomorrow isn't.
   - (h) The admin bans a user, and that user's next request fails.
   - (i) Leave a tab open for more than 15 minutes, keep working, and you stay signed in without the session being revoked.

## 9. Known backend gaps (don't build these; list them in BACKEND_GAPS.md)

- **No names behind user ids:** revisions and reports only give user ids, and only admins can look users up. Show `User #id` for now.
- **No dashboard or stats endpoints:** there are no counts by category or difficulty, no daily play numbers, and no question accuracy.
- **No list of flagged Daily Challenge attempts:** the server records flagged attempts (`daily_attempts.flagged`) but no endpoint exposes them for review.
- **No bulk actions or question deletion:** the API has neither. Retiring a question is the way to remove it.
- **No sponsors, prizes or leaderboards:** those are later backend phases.
