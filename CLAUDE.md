## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- For codebase questions, first run `graphify query "<question>"` when graphify-out/graph.json exists. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).

## Git and issue workflow

Branching, commits, PRs and deploys: [docs/git-workflow.md](docs/git-workflow.md). Work goes on a `feat/`, `fix/`, `chore/` or `docs/` branch from `main` (or into a `phase/` branch, which merges `main` in and is never rebased), never directly on `main`. Open PRs, never merge them. Starting an issue means a linked branch only: no empty commit, no draft PR.

- **Base branch:** `main`
- **Tests while working:** the commands below for each folder you changed
- **Tests before a merge:** all four:
  - `backend/`: `go test ./...` with `TEST_DATABASE_URL` set (without it, the Postgres tests are skipped)
  - `admin/`: `npm run lint && npm test && npm run build`
  - `app/`: `npm run lint && npm run typecheck && npm test`
  - `server/`: `npm test`
- **Docs:** `docs/`, and the README in `backend/`, `admin/` and `deploy/`
- **Extra merge checks:**
  - Migrations in `backend/internal/db/migrations/` are numbered after the newest on `main`, and none already on `main` is edited
  - API changes are in `backend/README.md`, and in `docs/social-api-contract.md` for the social features
  - New settings are in that folder's example file: `.env.example`, and `deploy/backend.env.example` for production
