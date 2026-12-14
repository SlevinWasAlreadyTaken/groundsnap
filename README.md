# GroundSnap

*GroundSnap: one self-hosted server that plugs in your calendars, mail, fitness or company tools and lets widgets, dashboards and AI agents snap on through MCP or a widget API. For makers who like to self-host and build, and for small businesses that want to connect their tools without sending data to another cloud. Privacy is built in by default, not sold as a feature.*


One server you run yourself that gathers your own data (calendars, mail, activity, files) and exposes it to the apps, widgets and AI assistants you choose, through scoped, revocable, audited connections. Your data, your keys, your off switch.

- Specification: [docs/spec.md](docs/spec.md)
- Architecture (ports and adapters): [docs/architecture.md](docs/architecture.md)
- Decisions: [docs/decisions/](docs/decisions/)

## Status

MVP in progress, single user:

- **Calendars:** Proton and Gmail merged read-only.
- **Feeds from plugins:** YouTube (latest videos), AniList (next anime episodes), Spotify (now playing). Write your own: [docs/plugins.md](docs/plugins.md).
- **Clients:** Claude and other AI agents over MCP with OAuth 2.1; widgets and screens over a widget API with device tokens.

## Run it

```sh
cp .env.example .env                            # set OWNER_PASSWORD and the calendar feed URLs
cp config/sources.example.json config/sources.json
docker compose up --build                       # or: npm install && npm run dev
```

Then open `http://localhost:8080/admin` and sign in with the owner password.

**Connect Claude.** In Claude, add a custom connector with the URL `<PUBLIC_URL>/mcp`. Claude registers itself, your browser opens GroundSnap's consent page, and you choose what Claude may read. Claude needs to reach the server, so `PUBLIC_URL` must be an https address it can open (for example a Tailscale Funnel or Cloudflare Tunnel URL).

**Connect a widget or a screen.** Widgets cannot open a sign-in page, so create a *device token* on the admin page (for example "iPhone widget", scope `widgets:read`). It is shown once. Then:

```sh
curl -H "Authorization: Bearer gs_dt_..." localhost:8080/widgets/agenda-today/data
```

Every client and device token can be revoked from the admin page, and every call is logged there.

**Add feeds.** Under `feeds` in `config/sources.json`; see [docs/plugins.md](docs/plugins.md). Spotify needs a one-time **Connect** on the admin page.

How access works: [docs/decisions/0004-oauth-authorization-server.md](docs/decisions/0004-oauth-authorization-server.md).

## Develop

```sh
npm install
npm test
npm run typecheck
```
