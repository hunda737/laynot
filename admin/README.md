# Laynot admin portal

A web app for staff to manage the quiz's question bank, handle player reports, preview the Daily Challenge and manage users. It talks only to the Go API in `../backend`.

Vite · React 19 · TypeScript (strict) · React Router · TanStack Query · react-hook-form + zod · Tailwind CSS · Vitest.

## Run it locally

You need Node 22+ and the backend running.

```bash
cd admin
npm install
cp .env.example .env     # then edit VITE_API_URL if your API isn't on :8080
npm run dev              # http://localhost:5173
```

### 1. Point the portal at the API

`VITE_API_URL` is the API's base URL. It comes from `PORT` in `backend/.env`, and **8080 is taken on some machines**, so change it here if yours differs:

```
VITE_API_URL=http://localhost:8091
```

Restart `npm run dev` after changing `.env`.

### 2. Allow the portal's origin in the backend (CORS)

The API only accepts browser requests from origins listed in `CORS_ORIGINS`. Add the portal's:

```
# backend/.env
CORS_ORIGINS=http://localhost:8081,http://localhost:5173
```

Real environment variables override `backend/.env`, so for a one-off run you can skip the file:

```bash
cd backend
PORT=8091 CORS_ORIGINS=http://localhost:5173 go run ./cmd/laynot serve
```

If the portal says "Can't reach the server" and the browser console mentions CORS, this is the cause.

### 3. Sign in

Staff sign in with a phone number and a one-time code. The portal has no Telegram sign-in (that only works inside Telegram).

With `SMS_PROVIDER=console` (the local default) **no SMS is sent. The code is printed in the backend's log.** Look for the line after you press "Send code".

Only `editor` and `admin` accounts get in. Anyone else sees "This account doesn't have portal access" and is signed out. To create the first staff account:

- **Easiest:** list your number in `ADMIN_PHONES` (for example `ADMIN_PHONES=+251911000001`). That account becomes an admin the next time it signs in.
- **Or:** sign in once (you'll be refused), then promote that user from `backend/`:
  ```bash
  go run ./cmd/laynot promote <userID> admin     # or: editor
  ```
  Find the user id in the backend log, or from another admin on the Users page.

After that, admins can change anyone's role on the **Users** page.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Dev server on `:5173` |
| `npm run build` | Typecheck, then production build into `dist/` |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | ESLint. Fails on `any`, `dangerouslySetInnerHTML`, and `fetch` outside `src/api/client.ts` |
| `npm test` | Vitest |

## Screens

| Route | Who | |
| --- | --- | --- |
| `/login` | anyone | Phone, then code. 60 s before "Resend code" |
| `/questions` | editor, admin | List with status tabs (each with a count), category, difficulty and search. Filters live in the URL |
| `/review` | editor, admin | Questions in review, oldest first, with Approve and Reject on each row |
| `/questions/:id` | editor, admin | Content, player preview, workflow buttons, open reports, revision history with diffs |
| `/questions/new`, `/questions/:id/edit` | editor, admin | The editor. Read-only for editors on published and retired questions |
| `/reports` | editor, admin | Resolve or dismiss player reports |
| `/daily` | editor, admin | The 10 questions for any day, in Addis Ababa time |
| `/users` | **admin** | Search, change roles, ban and unban |

What the API can't do yet, and how the portal copes, is in [BACKEND_GAPS.md](BACKEND_GAPS.md).

## How sign-in stays alive

The access token lasts 15 minutes and is kept **in memory**. The refresh token lasts 30 days and is kept in `localStorage` (accepted for an internal tool). The server **replaces the refresh token on every use, and treats a reused one as theft and ends the whole session**, so the portal never sends the same token twice:

- All requests that fail at once share one refresh (`src/api/client.ts`).
- Across tabs, a Web Lock makes only one tab refresh at a time. The others adopt the new access token over a `BroadcastChannel`.
- The portal refreshes about a minute before the token expires, and before any request made in the last 30 seconds (browsers slow timers in background tabs).
- A refresh the server rejects ends the session and returns you to `/login`, remembering the page. A refresh that fails only because the network is down keeps you signed in.

## Troubleshooting

- **"Can't reach the server":** wrong `VITE_API_URL`, the backend isn't running, or the origin isn't in `CORS_ORIGINS`.
- **Tests fail with "Vitest failed to find the runner" on Windows:** your terminal started in a path with a lower-case drive letter (`d:\...`). Node and Vite then see two copies of every module. Open the terminal at `D:\...` (capital) and rerun.
- **Amharic shows as boxes:** the Noto Sans Ethiopic font files ship with the app (`@fontsource/noto-sans-ethiopic`). If they're missing, run `npm install` again.

## Manual walkthrough

The automated tests cover the logic. This checks the whole thing with a real backend and two staff accounts (A and B) plus an admin. Use two browsers or profiles so each keeps its own session.

1. **A creates and submits.** As editor A: New question, fill every field in both languages, Create draft. On the detail page press **Submit for review**.
2. **A can't approve.** On that question (and in **Review queue**) **Approve** is disabled, with the reason beside it.
3. **B approves.** As editor B: Review queue, Approve. The status becomes Published.
4. **B can't edit, an admin can.** As B, the question's detail page says only an admin can edit it, and `/questions/<id>/edit` is read-only. As an admin, it's editable, with a warning that changes reach players immediately.
5. **Conflict.** As admin, open the question's edit page in two tabs. Change the text and save in tab 1. Change something and save in tab 2: the "Someone saved this question while you were editing" dialog appears. Try both buttons.
6. **A player report.** With a player's token: `POST /v1/questions/{id}/report` with `{"reason":"typo","note":"..."}`. It appears under **Reports** and on the question page. Resolve it: it leaves **Open**.
7. **Daily preview.** `/daily`: today shows "Frozen — already served" once a player has opened it. Tomorrow shows "Preview — may change until served".
8. **Ban.** As admin, Users: ban someone who is signed in elsewhere. Their next request fails and they land on the login page with a message.
9. **Stay signed in.** Leave a tab open for over 15 minutes and keep working. You stay signed in, and the backend log shows one `POST /v1/auth/refresh` per refresh, not one per request.
