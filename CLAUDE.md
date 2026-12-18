# GroundSnap

A self-hosted gateway the owner runs. It connects AI agents (MCP), dashboards and widgets to tools that no official connector covers, with scoped, revocable, audited access. The positioning is business-first (decision 0006); individuals self-hosting it are a secondary audience. Calendars are the first real use case: when choosing what to build or test next, favour what makes the calendar path work end to end.

The owner is French-speaking and writes in French; reply in English, and keep code, docs and commits in English.

## Commands

Run from the repository root (npm workspaces).

- `npm test`: unit and contract tests, offline and in memory. One file: `npx vitest run packages/server/test/google-calendar.test.ts`. Contracts only: `npm run test:contract`.
- `npm run typecheck`: all packages and plugins, against their sources.
- `npm run build`: each package to `dist/` (production only; dev and tests use sources through the `groundsnap-source` condition).
- `npm run dev`: needs `config/groundsnap.yaml` (from `config/groundsnap.example.yaml`) and the secrets it refers to.
- `npm run config:check -- <file or dir>`: validates a configuration and resolves its secrets. `npm run config:schema`: regenerates `config/groundsnap.schema.json` after changing the config schema (a test checks it).
- `docker compose up -d --build`: the reference deployment (`compose.yaml` includes `deploy/compose/compose.yaml`).
- `OWNER_PASSWORD=... npx tsx --conditions=groundsnap-source packages/server/scripts/oauth-smoke.ts http://localhost:8080`: the OAuth flow against a running server, with the MCP SDK's own client.
- `./deploy/ci/smoke.sh http://127.0.0.1:8080`: smoke test of a running server.

Run typecheck and the tests before every commit.

## Layout

- `packages/core` (`@groundsnap/core`): domain and ports. Imports nothing.
- `packages/plugin-api` (`@groundsnap/plugin-api`): plugin contract (`src/contract.ts`), OAuth Connect helpers, contract test kit (`src/testing.ts`, entry `./testing`). Imports only core.
- `packages/server` (`@groundsnap/server`): HTTP, MCP, OAuth, SQLite, iCal source, plugin host; composition root `src/main.ts`.
- `plugins/<id>` (`@groundsnap/plugin-<id>`): one adapter each, with `fixtures/` and `contract.test.ts`. Built in: google-calendar, alertmanager, youtube, anilist, spotify. External (loaded by path from the config): icloud-photos.
- `deploy/`: `Dockerfile`, `compose/`, `helm/groundsnap` (chart) and `helm/examples/k3s.yaml`, `ci/` (smoke test, CI config, Kind values). CI: `.github/workflows/ci.yml` (tests, contracts, Compose smoke, Helm on Kind), `image.yml` (GHCR).
- Configuration: `packages/server/src/config.ts` (YAML kinds Server, Calendar, Feed; secret references). Reference: `docs/configuration.md`.

## Where to start reading

- Product and scope: `docs/spec.md`. Choices and their reasons: `docs/decisions/` (one file per decision; add one for each significant choice).
- Plugin contract and how push and pull work: `docs/plugins.md`, `packages/plugin-api/src/contract.ts`. Packages, tests and CI: `docs/development.md`. Deployment: `docs/deploy/`. Reference plugins: `google-calendar` (calendar plugin, OAuth Connect, notify-only push), `alertmanager` (feed with push carrying data), `spotify` (OAuth Connect).
- External plugin reference: `icloud-photos` (TypeScript run directly by Node, reads a folder kept by icloudpd, serves photos behind `requireScope`).
- Authorization: `packages/server/src/interfaces/http/bearer.ts` (tokens on any listener; network identity on the network listener only). Network identity adapters: `auth/network-identity.ts` (interface), `adapters/network/tailscale.ts`, `adapters/network/wireguard.ts`; grants in `auth/provider.ts`. Guide: `docs/setup/network-access.md`.
- User setup guides, one per connector, steps with links and a checkable state: `docs/setup/`. The end-to-end test of the calendar path: `docs/setup/first-test.md`. When a connector changes, update its guide in the same commit.

## Rules, and why

- `core` imports nothing; `plugin-api` imports only `core`; a plugin imports only `core` and `plugin-api`, never the server. Wiring lives in `packages/server/src/main.ts`.
- A new integration is a plugin in `plugins/<id>` with recorded fixtures and a `contract.test.ts` that passes `pluginContract`. Tests run offline: use `fakeFetch`; the contract suite disables the global `fetch`.
- All configuration is declarative YAML (Kubernetes-style objects, no CRDs, no controller); the same files serve Compose and Helm. New settings go into the schema in `config.ts`, not into environment variables.
- Docker Compose is the reference deployment. Keep `deploy/compose`, `deploy/helm` and the docs in `docs/deploy/` in step when the image, ports, volumes or configuration change.
- Secrets (calendar links, tokens, client secrets, webhook secrets) never appear in the YAML: only `{ valueFrom: { env } }` or `{ valueFrom: { file } }` references, filled from `.env`, `secrets/` (Compose secrets) or a Kubernetes Secret. They are never logged or echoed in errors. A calendar share link is as sensitive as a password.
- Webhook errors never echo the payload, and config errors name the bad field, never its value: both reach logs and HTTP answers.
- Anything that sends the owner's data to the Claude API is opt-in and off by default. The product promise is that data leaves the server only when the owner asks.
- Every route that returns the owner's data goes through the authorization layer and the audit log: plugins use `requireScope`. No public or signed links (decision 0011).
- Network identity (Tailscale login, WireGuard tunnel address) is trusted only on the network listener; nothing but the network's front (`tailscale serve`, the TLS proxy on the WireGuard interface) may reach it.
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
