# Laynot admin portal

A web app for staff to manage the quiz's question bank, handle player reports, preview the Daily Challenge, run the weekly prizes and their sponsors, and manage users. It talks only to the Go API in `../backend`.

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

Staff sign in with a phone number and a one-time code. There is no SMS:

- **In production the Laynot bot sends the code in Telegram**, to the account that shared that phone number. Only staff get one. For any other number the page looks the same and nothing is sent.
- **Locally** (`LOGIN_CODES=console`, the default in dev) the code is printed in the backend's log. Look for the line after you press "Send code".

Only `editor` and `admin` accounts get in. Anyone else sees "This account doesn't have portal access" and is signed out.

**In production**, follow [Set up the first admin](../backend/README.md#set-up-the-first-admin). To add more staff, have each person open the Mini App from the bot and share their phone number, then set their role on the **Users** page.

**Locally**, to create the first staff account:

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
| `/categories` | editor, admin | The categories players choose from, with question counts by status. Admins add, rename, pick an icon and colour, reorder, hide and show; delete only one never used |
| `/review` | editor, admin | Questions in review, oldest first, with Approve and Reject on each row |
| `/questions/:id` | editor, admin | Content, player preview, workflow buttons, open reports, revision history with diffs |
| `/questions/new`, `/questions/:id/edit` | editor, admin | The editor. Read-only for editors on published and retired questions |
| `/reports` | editor, admin | Resolve or dismiss player reports |
| `/daily` | editor, admin | The 10 questions for any day, in Addis Ababa time |
| `/pool` | editor, admin | Pool health: where questions are running out, and which need fixing |
| `/leaderboard` | editor, admin | The weekly board (best 5 of 7 daily scores), one Monday-to-Sunday week at a time. The week lives in the URL |
| `/prizes` | editor, admin | Every week's prizes: settled or waiting, how many winners have given a payout number and how many are paid |
| `/prizes/:week` | editor, admin | One week: winners, the players who were skipped and why, and the history. Admins also settle or re-settle the week, set its sponsor and prizes before it settles, see the payout numbers and mark each prize paid |
| `/sponsors` | editor, admin | Add, edit and deactivate the sponsors that fund the weekly prizes (they are never deleted) |
| `/referrals` | editor, admin | Referral rewards: the program's rules and totals, and every invited friend with their status. Admins change the rules, flag referrals and take rewards back. Served by the backend |
| `/leagues` | editor, admin | Private leagues players made: search by league or owner, filter open or closed. Served by the backend |
| `/leagues/:id` | editor, admin | One league and its members. Admins remove members and close the league, each with a written reason |
| `/duels` | editor, admin | Friend duels: search by player, filter by status. Served by the backend |
| `/duels/:id` | editor, admin | One duel with both players' answers question by question. Admins can void it, with a written reason |
| `/live` | editor, admin | Live Room monitor: the rooms open now (code, host, players, stage). Refreshes every 5 seconds, the only page that does. Shows the permanent event link and its QR code (drawn in the browser, to copy or download); admins choose which open room it leads to and end the event |
| `/live/:id` | editor, admin | One room and its players, refreshing every 3 seconds. Admins can close the room or remove a player, each with a written reason. Editors see it read-only. A list of more than 20 players has a search box |
| `/users` | **admin** | Search, change roles, ban and unban |

**On a phone.** Every screen works from 360px wide:

- Below 1024px (Tailwind's `lg`) the sidebar becomes a drawer behind the menu button, the account controls fold into one button, and buttons and fields grow to touch size. Fields use 16px text, as iOS Safari zooms in on anything smaller.
- Below 768px (`md`) each table row becomes a card of "label: value" lines. `DataTable` does this from the column's `header`. Set `label` when the header isn't plain text, or `label: ''` to give a column of buttons the whole width. A hand-written table uses the classes in `src/components/cards.ts`.

**Social screens.** The Referrals, Leagues, Duels and Live Room screens are written against the contract in [../docs/social-api-contract.md](../docs/social-api-contract.md) and the Go backend now serves all of them. Against an older server they show "isn't available on this server yet" in place of data. The tests use a fake of the contract; the backend's own tests cover the real endpoints. Live rooms are held in memory, so a server restart empties the monitor.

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
10. **Prizes.** With two or more players who have finished three days in a past week (and ticked 18+): on `/sponsors` add a sponsor, then open `/prizes`. The finished week says "Needs settling" until a player opens their prizes or an admin presses **Settle this week**. As the winner, `POST /v1/prizes/{id}/claim` with a phone number; as an admin the row becomes "Ready to pay" with the number shown. Mark it paid with a note: the row shows who paid and when, **Work out the winners again** disappears, and an editor sees "Number given" instead of the number.
