# Project memory for Claude

GroundSnap (a self-hosted platform that grounds AI agents and widgets in the owner's data): a server the owner runs, which merges their own data (calendars first) and exposes it to AI agents (MCP) and widgets through scoped, revocable, audited access. Spec: `docs/spec.md`. Decisions: `docs/decisions/`. Architecture: `docs/architecture.md`.

## Current state (MVP, phase 1 "calendar hub")

Done:
- Hexagonal core in `src/core` (merge/dedupe, sync, "now/next", widget descriptor v0 `agenda-today`).
- iCal source adapter (Proton share link, Google secret iCal address), SQLite storage + audit log (`node:sqlite`).
- MCP tools over Streamable HTTP at `POST /mcp`: `list_events`, `next_event`, `get_widget_data`, all `readOnlyHint: true`.
- Widget REST API: `GET /widgets`, `/widgets/{id}`, `/widgets/{id}/data`; `GET /audit`.
- Dockerfile + docker-compose. Tests: `npm test`.
- OAuth 2.1 authorization server (`src/auth`, decision 0004): discovery, dynamic registration, PKCE, owner consent page, rotating refresh tokens, RFC 8707 audience, scopes per data domain. Device tokens for widgets. Admin page `/admin` (clients, device tokens, revoke, audit). Verified with the MCP SDK's own OAuth client: `scripts/oauth-smoke.ts`.

Next, in order (agreed with the user 2026-12-14):
1. Plugin system + generic feed sources: YouTube (RSS, no key), AniList (anime schedule, no token), Spotify (OAuth app).
2. Mail source via Proton Mail Bridge (IMAP), with optional Claude extraction of Leboncoin / Jinka / Trainline alert emails.
3. "Morning" widget combining calendar, media and mail, with an optional Claude summary line.
4. Later: Google Calendar API source, web dashboard, Claude iPhone widget (needs the server reachable over https, e.g. a tunnel).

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

- Remote: private GitHub repo `SlevinWasAlreadyTaken/groundsnap`, branch `main`. Push there.
- The old repos `self-hosted-privacy-platform` and `contextgate` hold earlier copies of the same history and are no longer used (the user may archive or delete them).
