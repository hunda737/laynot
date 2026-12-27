# Laynot browser test, 27 December 2026

## Verdict

The core of the product works against the real backend: sign-up, the Daily Challenge, Topic Play, friend duels, live rooms, leagues, the wallet and most of the admin portal. It is **not ready for players yet**, mainly because invite links fail for people who aren't signed in, and daily mini-games can be restarted after losing.

## How it was tested

- Visible Microsoft Edge driven by a script, with a clean profile. Phone-sized windows for two players, desktop windows for an admin and an editor.
- App in **Live** mode (web build) and admin portal, both against the Go backend and the local dev database.
- Branch `games`, including uncommitted changes. No code was changed.

## Results by area

| Area | Result | Notes |
| --- | --- | --- |
| Welcome tour, English and Amharic | Pass | |
| Phone sign-up, wrong code, field checks | Pass | |
| Session after reload, sign out, sign in | Pass | See bug 7 |
| Daily Challenge | Pass | Timeout, scoring, reload mid-question (timer keeps running), one attempt only |
| Daily result screen | **Fail** | Bug 4 |
| Topic Play, 50/50, skip, lives | Pass | Text is wrong, bug 5 |
| Out of lives, ad reward | Pass | Placeholder ad, not a real network |
| Mini-games | **Fail** | Bugs 2 and 3. All four games open and score. |
| Friends by code | Pass | Unknown code and own code are refused |
| Invite links, signed out | **Fail** | Bug 1 |
| Leagues (create, join, board) | Pass | |
| Friend duel between two players | Pass | Label is wrong, bug 6 |
| Live room, 2 players, 7 questions | Pass | |
| Weekly and daily ranks, prizes page | Pass | See bug 6 |
| Review mistakes, Flash Cards, Beat the Street | Opens | Not played through |
| Settings: language, theme, design, Demo/Live | Pass | |
| Server outage | Pass (app) | Clear retry screen. Portal: see bug 6 |
| Admin: login and roles | Pass | Player refused; editor cannot open Users |
| Admin: create, edit, submit, approve, retire | Pass | Editor cannot approve own question; admins may, by design |
| Admin: search, filters, CSV validation | Pass | No valid file was imported |
| Admin: Daily (pick, reorder, auto-fill, clear) | Pass | |
| Admin: sponsors | Pass | |
| Admin: pool, reports, leaderboard, prizes, referrals, leagues, duels, live, users | Loads | Read only, except closing the test league |

## Bugs, most serious first

### 1. Invite links do nothing for signed-out players (high)

**Steps:** open `/league/join?c=<valid code>` in a fresh browser and tap **Join league**.
**Expected:** join, or be asked to sign up first.
**Actual:** "That isn't a valid league invite". No request reaches the server.

The same happens to referrals: a new player opened `/invite/join?c=<code>`, then signed up. No referral was recorded, so neither side can ever be paid. Friend links probably behave the same way (not tested).

**Cause:** `getApi()` returns the on-phone fake until the player is signed in ([app/src/services/api/index.ts](../app/src/services/api/index.ts#L36-L49)), and a new visitor never is. See [invite/join.tsx](../app/src/app/invite/join.tsx) and [index.tsx](../app/src/app/index.tsx).

Telegram players sign in automatically and may not be affected. That was not tested.

### 2. A lost daily mini-game can be played again (high)

**Steps:** play the daily Word Game or Blitz until you lose. Before tapping **See result**, reload or leave the page. Open the game again.
**Expected:** the attempt is used up.
**Actual:** a fresh puzzle, the same one, with everything you learned. Reproduced with both games.

**Cause:** the result is sent only when the player finishes or closes through the game's own buttons ([blitz.tsx](../app/src/app/games/blitz.tsx#L170), [wordle.tsx](../app/src/app/games/wordle.tsx#L163)).

**Impact:** coins and games points can be farmed. It does not affect prize ranking today, because games points aren't on the server boards.

### 3. Paid hints are lost when you leave a game (medium)

Buy **Show 4 choices** (25 coins) in Guess the Player, then reload. The coins are gone and the choices are no longer shown. Game progress is not saved.

### 4. Reloading the Daily result sends you to Home (medium)

Reload `/daily/result`. You land on Home. "See result" still works from there. Seen once; [result.tsx line 59](../app/src/app/daily/result.tsx#L59) redirects while the live result is still loading.

### 5. Round length is wrong in Live (medium)

Topic Play says "5 questions a round" and shows "Best 0/5". Live rounds have 10 questions. See [en.ts line 251](../app/src/i18n/en.ts#L251).

### 6. Small fixes (low)

- A real friend is labelled **"Demo friend · plays back later"** when starting a duel in Live.
- "1 players / 20" in the live lobby, and "1 questions to review".
- "Last week's winners" shows a heading with nothing under it when there were no winners.
- The prizes page shows "Demo text. A local lawyer must review the real rules" in Live.
- Portal: reloading while the server is down shows the sign-in page with no message. The session is still there once the server returns.
- An unknown address shows the framework's default "Unmatched Route" page with a Sitemap link.

### 7. Signing out looks half done (low, may be intended)

After sign-out, Home still shows the player's name and offers today's Daily again as an on-phone game with 0 points.

## Missing features

### Promised in the documents, not found in the app

| Feature | Where promised | State |
| --- | --- | --- |
| "Report this question" button | Product plan | The server endpoint and the portal's Reports page exist, but the app has no button, so Reports stays empty |
| Streak freeze (save a missed day with coins) | Games plan, product plan | Not found |
| Reminders when a life returns or a streak is at risk | Product plan | Only the old Node bot, which doesn't use the Go backend |
| Small league grouped by activity level | Product plan | Only global, friends and private leagues |
| Weekly live show, community questions | Product plan, phase 3 | Not built |
| Advertiser login and self-serve ads, sponsored questions | Product plan | Staff can manage prize sponsors only |
| Real ad network | Product plan | Placeholder ads; the server trusts the app's claim |
| Usage measurement (installs, return rate, ad opt-in) | Product plan | Not found |
| Player photos for Guess the Player | Games plan | Every player tried shows "Photo not added yet" |
| Offline play for games | Games plan | Live shows the retry screen |

### Built, but incomplete in Live

- **No streak.** It stays at 0 after playing, although the streak is the main daily hook in the plan.
- **Games points don't count** toward the weekly board.
- **No lifetime history** on Profile beyond today.
- **Prize payout is manual.** This is by design for now.
- **Documented but not checked here:** editor-added questions don't appear in duels or live rooms.

### My suggestions

1. **Add account deletion to the app.** The server supports it, but players have no button. App stores generally require one.
2. **Warn when an Amharic field holds English text, or the reverse.** The editor accepted a question with the languages mixed up without complaint.
3. **Save game progress** so a reload resumes the puzzle. This fixes bugs 2 and 3 together.
4. **Show a "not found" page in the app's own style.**

## Not tested

- Telegram: sign-in, sharing, links and the bot.
- Real SMS, real ads, native Android and iOS, slow or poor networks.
- Weekly prize settling, claiming and marking paid.
- Referral payout (blocked by bug 1).
- Ban, role change, revoke and settings controls on real records.
- Amharic Word Game (keyboard viewed only), practice rounds other than Blitz, open-code duels, removing players from a live room.

## What the test left in the dev database

- Four test accounts, now closed.
- Two retired `[TEST]` questions (`gen-104`, `gen-105`).
- One inactive sponsor, one closed league, one finished duel, and the test accounts' play history.

A backup taken before the test is at `C:\Users\Coop\AppData\Local\Temp\claude\s\138676678960\scratchpad\laynot-before-test.dump`. It is in a temporary folder, so copy it elsewhere if you want to keep it.
