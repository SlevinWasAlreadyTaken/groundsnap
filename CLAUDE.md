# Project memory for Claude

ContextKeeper (working name; a self-hosted privacy platform): a server the owner runs, which merges their own data (calendars first) and exposes it to AI agents (MCP) and widgets through scoped, revocable, audited access. Spec: `docs/spec.md`. Decisions: `docs/decisions/`. Architecture: `docs/architecture.md`.

## Current state (MVP, phase 1 "calendar hub")

Done:
- Hexagonal core in `src/core` (merge/dedupe, sync, "now/next", widget descriptor v0 `agenda-today`).
- iCal source adapter (Proton share link, Google secret iCal address), SQLite storage + audit log (`node:sqlite`).
- MCP tools over Streamable HTTP at `POST /mcp`: `list_events`, `next_event`, `get_widget_data`, all `readOnlyHint: true`.
- Widget REST API: `GET /widgets`, `/widgets/{id}`, `/widgets/{id}/data`; `GET /audit`.
- Dockerfile + docker-compose. Tests: `npm test`.

Next, in order:
1. Replace `DevTokenGuard` with OAuth 2.1 (MCP authorization spec) so Claude can add the server as a custom connector. The dev token is a placeholder and breaks the "no secrets in clients" principle.
2. Client list with revoke.
3. Google Calendar API source (fresher than iCal).
4. Basic web dashboard on the widget feed; Claude iPhone widget.

## Conventions

- Language: English for code, docs and commits.
- `src/core` never imports from `src/adapters` or `src/interfaces`. Wiring only in `src/main.ts`.
- New integration = new adapter implementing a port, plus a test with a fixture.
- Secrets (feed URLs, tokens) only in `.env` / `config/sources.json`, both gitignored. Never log them.
- Record significant choices as a new file in `docs/decisions/`.

## Commands

- `npm test` — unit + MCP tests (in-memory, no network)
- `npm run typecheck`
- `npm run dev` — needs `.env` (see `.env.example`) and `config/sources.json` (see `config/sources.example.json`)

## Environment notes

- Remote: private GitHub repo `SlevinWasAlreadyTaken/self-hosted-privacy-platform`, branch `main`. Push there; local ZIP / bundle backups are no longer needed.
- The GitHub repo still has the old name; the user will rename it to `contextkeeper` in GitHub settings (Claude cannot: repo settings writes are blocked). GitHub redirects the old URL; then update the remote with `git remote set-url origin https://github.com/SlevinWasAlreadyTaken/contextkeeper`.
