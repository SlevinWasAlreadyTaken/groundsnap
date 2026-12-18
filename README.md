# GroundSnap

*GroundSnap: a self-hosted gateway that connects AI agents, dashboards and widgets to the tools no official connector will ever cover: internal apps, private APIs and business data. One server you control, with scoped access, revocation and an audit log.*

## Why

AI assistants only reach the tools that have a connector. Most of a company's tools never will: an ERP, an in-house database, ticketing on its own servers, an old internal API. Meanwhile each employee wires AI to tools their own way, and nobody can see or revoke it in one place.

GroundSnap sits between those tools and every client:

- **Reach the long tail.** A plugin is one small file: connecting a business tool is a day's work. See [docs/plugins.md](docs/plugins.md).
- **One place for access.** Credentials stay on the server. Each AI client or screen gets read scopes per data domain, can be revoked in one click, and every call is logged.
- **Send less.** Feeds are synced into snapshots, so an agent can get a summary instead of a raw table.
- **No AI lock-in.** The same MCP endpoint serves Claude, other agents and local models; screens and widgets use the same data through a widget API.

To be clear about privacy: once an AI reads data, it goes to that AI's provider, whatever the connector. GroundSnap does not change that; it controls *what* leaves, *who* asked, and lets you cut it off.

**Open core.** The gateway is open source. A Pro offer for companies is planned: sign-in with company accounts (Google Workspace, Microsoft), per-person access, write actions with approval, Postgres and backups, isolated and signed plugins, support and managed hosting.

**Also for individuals.** The same server runs at home in one container, for your own calendars, feeds and widgets.

- Specification: [docs/spec.md](docs/spec.md)
- Architecture and packages: [docs/architecture.md](docs/architecture.md)
- Development, tests and CI: [docs/development.md](docs/development.md)
- Configuration (YAML): [docs/configuration.md](docs/configuration.md)
- Deployment (Docker Compose, Helm): [docs/deploy/](docs/deploy/README.md)
- Decisions: [docs/decisions/](docs/decisions/)

## Status

MVP in progress, single user:

- **Calendars:** Proton and Gmail merged read-only.
- **Calendars by API:** Google Calendar with push updates.
- **Feeds from plugins, by pull or by webhook:** Prometheus Alertmanager (alerts firing now), YouTube, AniList, Spotify, iCloud Photos ("on this day", through icloudpd). Write your own: [docs/plugins.md](docs/plugins.md).
- **Clients:** Claude and other AI agents over MCP with OAuth 2.1; widgets and screens over a widget API with device tokens.

## Run it

```sh
mkdir -p secrets && printf '%s' '<owner password, 12+ chars>' > secrets/owner_password
cp .env.example .env                            # secrets your YAML reads from the environment
cp config/groundsnap.example.yaml config/groundsnap.yaml   # then set publicUrl, calendars, feeds
docker compose up -d --build                    # or, from source: npm install && npm run dev
```

Docker Compose is the reference deployment; the Helm chart covers k3s and other clusters ([docs/deploy/](docs/deploy/README.md)). Configuration is declarative YAML, the same everywhere: [docs/configuration.md](docs/configuration.md).

Then open `http://localhost:8080/admin` and sign in with the owner password.

**Connect Claude.** In Claude, add a custom connector with the URL `<publicUrl>/mcp`. Claude registers itself, your browser opens GroundSnap's consent page, and you choose what Claude may read. Claude needs to reach the server, so `publicUrl` must be an https address it can open (for example a Tailscale Funnel or Cloudflare Tunnel URL).

**Connect a widget or a screen.** Widgets cannot open a sign-in page, so create a *device token* on the admin page (for example "iPhone widget", scope `widgets:read`). It is shown once. Then:

```sh
curl -H "Authorization: Bearer gs_dt_..." localhost:8080/widgets/agenda-today/data
```

A widget that cannot hold a token (a Claude iPhone widget) reaches GroundSnap through your private network instead, Tailscale or WireGuard: you allow the device on the admin page ([docs/setup/network-access.md](docs/setup/network-access.md)).

Every client, device token and Tailscale device can be revoked from the admin page, and every call is logged there.

**Add sources and feeds.** Step-by-step guides, with links to the pages to visit: [docs/setup/](docs/setup/README.md). Start with your calendars: [Google Calendar](docs/setup/google-calendar.md) (API with push updates, or the iCal link) and [Proton Calendar](docs/setup/proton-calendar.md). Writing your own: [docs/plugins.md](docs/plugins.md).

How access works: [docs/decisions/0004-oauth-authorization-server.md](docs/decisions/0004-oauth-authorization-server.md).

## Develop

```sh
npm install
npm run typecheck
npm test                 # unit and plugin contract tests, offline
```

Layout:

| Path | Contents |
|---|---|
| `packages/core` | Domain and ports, no dependencies |
| `packages/plugin-api` | Plugin contract, helpers, contract test kit |
| `packages/server` | HTTP, MCP, OAuth, storage, plugin host |
| `plugins/<id>` | One adapter per folder, each with its contract test |
| `deploy/` | Dockerfile, Docker Compose, Helm chart, CI configs and smoke test |
| `config/` | Example configuration and its JSON Schema ([docs/configuration.md](docs/configuration.md)) |

Details: [docs/development.md](docs/development.md).
