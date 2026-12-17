# GroundSnap

A self-hosted gateway the owner runs. It connects AI agents (MCP), dashboards and widgets to tools that no official connector covers, with scoped, revocable, audited access. The positioning is business-first (decision 0006); individuals self-hosting it are a secondary audience. Calendars are the first real use case: when choosing what to build or test next, favour what makes the calendar path work end to end.

The owner is French-speaking and writes in French; reply in English, and keep code, docs and commits in English.

## Commands

- `npm test`: all tests, offline and in memory. One file: `npx vitest run test/google-calendar.test.ts`.
- `npm run typecheck`
- `npm run dev`: needs `.env` (from `.env.example`) and `config/sources.json` (from `config/sources.example.json`).
- `OWNER_PASSWORD=... npx tsx scripts/oauth-smoke.ts http://localhost:8080`: the OAuth flow against a running server, with the MCP SDK's own client.

Run typecheck and the tests before every commit.

## Where to start reading

- Product and scope: `docs/spec.md`. Choices and their reasons: `docs/decisions/` (one file per decision; add one for each significant choice).
- Plugin contract and how push and pull work: `docs/plugins.md`, `src/plugins/types.ts`. Reference plugins: `google-calendar` (calendar plugin, OAuth Connect, notify-only push), `alertmanager` (feed with push carrying data), `spotify` (OAuth Connect).
- External plugins (not part of the server, loaded from the config): `plugins/`. Reference: `icloud-photos` (reads a folder kept by icloudpd, serves signed image links).
- User setup guides, one per connector, steps with links and a checkable state: `docs/setup/`. The end-to-end test of the calendar path: `docs/setup/first-test.md`. When a connector changes, update its guide in the same commit.

## Rules, and why

- `src/core` imports nothing from `src/adapters`, `src/interfaces` or `src/plugins`; wiring lives in `src/main.ts`. This keeps every integration replaceable and the core testable without a network.
- A new integration is a plugin or an adapter, plus a test with a recorded fixture and a fake `fetch`. Tests must run offline because CI and cloud sessions have no access to most third-party APIs.
- Secrets (calendar links, tokens, client secrets, webhook secrets) live only in `.env` and `config/sources.json`, both gitignored, and are never logged or echoed in errors. A calendar share link is as sensitive as a password.
- Webhook errors never echo the payload, and config errors name the bad field, never its value: both reach logs and HTTP answers.
- Anything that sends the owner's data to the Claude API is opt-in and off by default. The product promise is that data leaves the server only when the owner asks.
- Plugins run with the server's rights. Built-ins are reviewed code; the docs tell owners to install only plugins they trust.
- Commit messages and repository files contain no model identifiers.

## Gotchas

- With an https `PUBLIC_URL`, the admin page works only when opened at that address: the session cookie is https-only and owner forms are checked against that origin.
- A push never moves a source's `lastAttemptAt`, so the scheduled pull still runs as the resync. Keep it that way when touching `FeedService` or SQLite storage.
- Google Calendar push needs an https `PUBLIC_URL`; Google's notifications carry no data, so the plugin answers `RESYNC` and the source is pulled again.
- Cloud sessions reach googleapis.com and raw.githubusercontent.com, but not youtube.com, anilist.co or spotify.com. Check API shapes against Google's discovery documents and the projects' docs on GitHub; mark anything unverified as such.

## Roadmap (agreed with the owner)

1. Gmail through Google Pub/Sub push: the example of a signed webhook (verify the OIDC JWT, audience and service account).
2. Mail through Proton Mail Bridge (IMAP), with optional, opt-in Claude extraction of alert emails (Leboncoin, Jinka, Trainline).
3. A "morning" widget combining calendar, media and mail.
4. Teams: company sign-in (OIDC with Google Workspace and Microsoft Entra), per-person access, write actions with human approval, Postgres.
5. Later: web dashboard, Claude iPhone widget.

## Repository

Private repo `SlevinWasAlreadyTaken/groundsnap`; work happens on feature branches, merged into `main` when the owner says so. The older repos `contextgate` and `self-hosted-privacy-platform` hold earlier copies of the history; the owner decides whether to delete them.
