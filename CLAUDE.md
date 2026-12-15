# Project memory for Claude

GroundSnap (a self-hosted gateway that connects AI agents, dashboards and widgets to tools no official connector covers; business-first, individuals second): a server the owner runs, which merges their own data (calendars first) and exposes it to AI agents (MCP) and widgets through scoped, revocable, audited access. Spec: `docs/spec.md`. Decisions: `docs/decisions/`. Architecture: `docs/architecture.md`.

## Current state (MVP, phase 1 "calendar hub")

Done:
- Hexagonal core in `src/core` (merge/dedupe, sync, "now/next", widget descriptor v0 `agenda-today`).
- iCal source adapter (Proton share link, Google secret iCal address), SQLite storage + audit log (`node:sqlite`).
- MCP tools over Streamable HTTP at `POST /mcp`: `list_events`, `next_event`, `get_widget_data`, all `readOnlyHint: true`.
- Widget REST API: `GET /widgets`, `/widgets/{id}`, `/widgets/{id}/data`. Audit log on the admin page.
- Dockerfile + docker-compose. Tests: `npm test`.
- OAuth 2.1 authorization server (`src/auth`, decision 0004): discovery, dynamic registration, PKCE, owner consent page, rotating refresh tokens, RFC 8707 audience, scopes per data domain. Device tokens for widgets. Admin page `/admin` (clients, device tokens, revoke, audit). Verified with the MCP SDK's own OAuth client: `scripts/oauth-smoke.ts`.
- Feeds + plugin system (decision 0005, `docs/plugins.md`): generic `FeedItem` domain in `src/core/feeds.ts`, plugin contract in `src/plugins/types.ts`, host in `src/plugins/host.ts`. Built-ins: Alertmanager (push + pull, `ops` domain), YouTube (RSS), AniList (GraphQL), Spotify (OAuth app, Connect on admin page). MCP tools `list_feeds`, `get_feed_items` (media:read / mail:read / ops:read). Config `feeds` + `plugins` in `config/sources.json`.
- Webhooks (decision 0007): `POST /hooks/<feed id>`, Bearer `webhookSecret` per feed. Core takes snapshots (pull) and `FeedChanges` (push, `FeedService.ingest`); plugins only translate payloads (`webhook.receive`). A push never moves the pull schedule: the pull resyncs.
- Calendar plugins (decision 0008): `domain: "calendar"`, configured under `sources`. Google Calendar plugin (Calendar API pull + watch-channel push; notify-only pushes return `RESYNC` and GroundSnap pulls that source now). Shared OAuth Connect helper `src/plugins/oauth-connect.ts`.
- User setup guides: `docs/setup/` (one page per connector, steps and links, no screenshots).

Next, in order (agreed with the user 2026-12-14; observability plugin + webhooks, then Google Calendar API, done first on 2026-12-15). The first real use case is the calendar: keep it in mind.
1. Gmail via Pub/Sub push, as the example of a signed (OIDC JWT) webhook.
2. Mail source via Proton Mail Bridge (IMAP), with optional Claude extraction of Leboncoin / Jinka / Trainline alert emails.
3. "Morning" widget combining calendar, media and mail, with an optional Claude summary line.
4. Teams (positioning is business-first, decision 0006): sign-in with company accounts (OIDC: Google Workspace, Microsoft Entra), per-person data access, write actions with human approval, Postgres.
5. Later: web dashboard, Claude iPhone widget (needs the server reachable over https, e.g. a tunnel).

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
