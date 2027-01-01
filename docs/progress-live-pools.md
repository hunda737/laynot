# Progress: live question pools, then rooms of 50

Branch `games`. Not committed (this file). Plan: live pools + admin-only rooms (commit 1), rooms of 50 (commit 2).

## Status
- [x] Part 1: migration, backend, bot, portal, app, docs
- [x] Part 2: 50 players, rate limit, fewer updates, screens
- [x] Verification

## Log
- Started. Plan approved, including admin-only room creation with size and topic.
- Part 1 done: go test all pass; bot 123; app jest 275, types, lint; admin vitest 232, types, lint, build. Browser check, DB-copy upgrade and screenshots still to run.
- Part 2 done. 50 players, one address, real program: refusals 86 -> 0; KB/player 1977 -> 195 (old client 1026); sign-in burst 10/50 refused (unchanged, by design).
- C: drive nearly full; Go cache/temp moved to D:/claude-scratch-laynot.
- [x] Verification: DB-copy upgrade (0011 -> 0014, row counts unchanged), two-profile game with a portal-made question, 50-player screens light/dark at 360px. Screenshots in D:/claude-scratch-laynot/shots.
