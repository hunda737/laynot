# Git workflow

The aim: at any time you can answer "what is on the server?" and "where did I do X?".

## The rules

1. **`main` is what gets deployed.** Nobody commits directly on it.
2. **Every task gets its own branch, made from a fresh `main`**, and lands back through a pull request (PR).
3. **`main` gets one squashed commit per task.** The PR page keeps the step-by-step history.
4. **A person merges.** Claude Code opens PRs and never merges them.

## Branch names

| Prefix | For |
|---|---|
| `feat/` | new behaviour |
| `fix/` | a bug |
| `chore/` | tooling, dependencies, cleanup |
| `docs/` | docs only |
| `phase/` | a group of issues tested together before `main` |

Name the branch after the task. With an issue, put its number first: `feat/12-short-name`.

## Issues and PRs

1. **Plan:** one issue per task, with one type label (`enhancement`, `bug`, `chore`, `documentation`), a priority (`P0` to `P3`), one or two `area:*` labels, and `migration` or `frontend-impact` if they apply.
2. **Start:** `/start-task N`, or `gh issue develop N --base main --name feat/N-short-name --checkout`. The issue tracks the work: no empty commit and no draft PR.
3. **Finish:** when there is work to review, push and open the PR, ending its description with `Closes #N`.

Parts of one change that go live together share the first part's branch and PR, with one `Closes #N` line per part.

## Commits

An imperative summary of what the commit does (72 characters at most), plus a body for the why when it isn't obvious. If you can't say what a commit does, split it.

## Before merging

All four must pass:

| Folder | Command |
|---|---|
| `backend/` | `go test ./...` |
| `admin/` | `npm run lint && npm test && npm run build` |
| `app/` | `npm run lint && npm run typecheck && npm test` |
| `server/` | `npm test` |

Set `TEST_DATABASE_URL` for the backend tests (see [backend/README.md](../backend/README.md)). Without it, the tests that need Postgres are skipped and the run still passes.

Then **Squash and merge**, and locally:

```bash
git switch main
git pull
git branch -D <branch>
```

## Keeping a branch up to date

```bash
git fetch
git rebase origin/main
git push --force-with-lease
```

Rebase when the PR has conflicts, when you need something new on `main`, or before a final test. Force-push only your own feature branch, never `main`. Don't rebase a branch someone else also works on; merge `main` into it.

## Phase branches

For a group of issues that must be tested together: `git switch -c phase/<name> main`. Work on it, or branch from it and open PRs into it. Bring `main` in with `git merge origin/main`, never rebase it. When it passes testing, open one PR into `main` with a `Closes #N` line per issue.

## Migrations on parallel branches

Migrations are in `backend/internal/db/migrations/`, named `NNNN_name.sql`. The Go API runs the pending ones in file name order and remembers each by its full file name.

- Never edit or rename a migration that is already on `main`.
- When two branches add one, whoever merges second renumbers theirs to come after. Nothing warns about two files with the same number: both would run.
- A renumbered file counts as new, so it runs again on a local database that already had it. Recreate that database, or undo the old version by hand first.

## Deploying

Deploy from `main`, following [deploy/README.md](../deploy/README.md). Then tag the deployed commit so it can be traced (`/release-notes` reads these tags):

```bash
git tag deploy-YYYY-MM-DD
git push origin deploy-YYYY-MM-DD
```

## Claude Code commands

`/new-issue`, `/bug-to-issue`, `/start-task N`, `/commit-msg`, `/pr-description`, `/pre-merge-check`, `/rebase-branch`, `/release-notes` and `/plan-week`. These are personal skills (`~/.claude/skills`), so other people need their own copy.
