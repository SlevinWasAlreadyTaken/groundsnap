# Self-hosted privacy platform — notes & spec

> Source: Claude Doc "Self-hosted privacy platform — notes & spec" (2026-12-14), imported as-is.
>
> The project is now called **ContextKeeper** (chosen 2026-12-14). This file keeps the original title.
> This file is now the reference copy; change it through pull requests.

## Vision

Build a self-hosted privacy layer: one server people or companies run themselves, which gathers their own data (calendars, mail, activity, files) and exposes it to the apps and AI assistants they choose, without handing it to another cloud.

The owner keeps the data, the keys and the off switch. Every client, from widgets on any screen to Claude and other AI agents, reaches the data only through an authenticated, scoped and revocable connection.

Widgets are a core product: one definition on the server, shown on phones, desktops, web dashboards, e-ink and smart displays, and readable by AI agents.

Working name: to be decided.

## Problem and principles

Privacy-focused services (Proton, self-hosted apps) are walled off from modern tools: they have no connectors, no open API, and share links that embed secret keys. Users pick between privacy and convenience.

Principles:

- **Self-hosted first.** Runs on the owner's hardware or VPS; no data leaves without an explicit rule.
- **No secrets in clients.** Widgets, scripts and AI tools never hold passwords, API keys or tokens; they authenticate through OAuth.
- **Least privilege.** Each client gets scoped, read-only access by default; writes need a separate scope and a tap.
- **Revocable.** Every connection can be listed and cut from one place.
- **Auditable.** Every read and write is logged where the owner can see it.
- **Open formats.** CalDAV, iCal, IMAP and MCP so data stays portable.

## Users and use cases

The same core serves two audiences; they differ in deployment and governance, not in features.

| Audience | Deployment | Main needs | Example uses |
|---|---|---|---|
| Individuals | Home server, NAS or small VPS, Docker | Easy install, one owner, mobile-first | One calendar across Proton and two Gmail accounts; private activity stats; a Home Screen widget fed by their own server |
| Enterprises | On-prem or private cloud, Kubernetes | SSO, roles, audit logs, data residency (GDPR) | AI assistants reading internal data without sending it to a vendor; team dashboards; compliance reporting |

## Architecture

```mermaid
flowchart LR
  subgraph Sources["Your data sources"]
    P[Proton Calendar]
    G1[Gmail calendar 1]
    G2[Gmail calendar 2]
    F[Fitness data]
  end
  subgraph Server["Your server (self-hosted)"]
    S["Sync worker<br/>pulls each source every 15 min"]
    DB["Encrypted store<br/>merged events + source secrets"]
    A["Access layer + OAuth<br/>MCP tools + widget data feeds"]
    L["Audit log + revoke<br/>every call logged, any client cut"]
    S --> DB --> A --> L
  end
  subgraph Clients["Clients (OAuth, scoped, revocable)"]
    C1[Claude + AI agents]
    C2[Phone widgets]
    C3[Desktop + web dashboard]
    C4[E-ink + smart displays]
    C5[CalDAV apps]
  end
  P & G1 & G2 & F --> S
  A --> C1 & C2 & C3 & C4 & C5
```

Sources sync into the owner's server; clients see only scoped MCP tools and widget feeds behind OAuth, and every call lands in the audit log.

## Universal widget interface

Widgets are defined once on the server and drawn by thin adapters on each surface. The Claude iPhone widget is the first adapter, not the centre of the design.

The interface has three parts:

1. **Widget descriptor:** what a widget shows, as semantic blocks (metric, list, timeline, chart, status), with a priority per block and hints per size (small, medium, large). Stored and versioned on the server.
2. **Data feed:** `GET /widgets/{id}/data` returns one typed snapshot for every surface: items, values, timestamps, next refresh. The same feed is exposed as the MCP tool `get_widget_data(id)`, marked read-only.
3. **Actions:** `POST /widgets/{id}/actions/{name}`. Each action declares whether it reads or writes, so every adapter knows when a tap or a confirmation is needed.

```json
{
  "id": "agenda-today",
  "title": "Today",
  "blocks": [
    {"type": "status", "field": "next_event", "priority": 1, "sensitive": true},
    {"type": "list", "field": "events", "priority": 2, "max": {"small": 1, "medium": 3, "large": 8}}
  ],
  "actions": [{"name": "refresh", "kind": "read"}],
  "refresh_minutes": 15
}
```

| Surface | Adapter | Refresh | Auth |
|---|---|---|---|
| Claude widget (iPhone, iPad) | widget.js calling the MCP connector | 15–30 min timeline | OAuth through the Claude connector |
| Native iOS and Android widgets | Companion app (WidgetKit, Jetpack Glance) | Background fetch or push | OAuth device flow, token in Keychain or Keystore |
| macOS and Windows widgets | Same companion app, desktop build | Background fetch | Same as native mobile |
| Web dashboard | Built-in web UI | Live, server-sent events | Browser session, SSO for enterprise |
| E-ink and smart displays | Server renders a PNG, or a Home Assistant integration | 15 min or more | Device token scoped to one widget |
| AI agents (Claude, other MCP clients) | MCP tools | On demand | OAuth |

Design rules for the interface:

- **Semantic, not pixels:** the descriptor says what matters; each adapter picks the layout for its screen.
- **Privacy per field:** fields marked `sensitive` are hidden on lock screens, shared displays and e-ink.
- **Offline first:** every adapter keeps the last snapshot and shows its age.
- **One permission model:** scopes are granted per widget, not per device, and revoked from the same audit page.

## Auth and security model

Clients authenticate with OAuth 2.1 through the MCP connector flow; no client ever stores a credential.

- **Identity:** built-in OAuth server for individuals; enterprises plug in their IdP (OIDC or SAML, e.g. Keycloak, Entra ID, Okta).
- **Scopes:** per source and per verb, e.g. `calendar:read`, `calendar:write`, `activity:read`.
- **Tool hints:** read tools carry `readOnlyHint: true` so widgets can load in the background; write tools run only on a user tap.
- **Upstream secrets:** Proton, Gmail and other source credentials live encrypted on the server (age or a KMS), never in clients.
- **Transport:** HTTPS only, behind a reverse proxy or Cloudflare Tunnel; no ports opened at home.
- **Revocation and audit:** one page lists every connected client with its scopes, last use and a revoke button; every tool call is logged.

## Integrations

The calendar hub comes first because it solves a problem no current tool does: Proton as the single source of truth, with Gmail calendars merged in.

| Source | How to reach it | Direction | Notes |
|---|---|---|---|
| Proton Calendar | Proton Bridge or its share link (iCal), held server-side | Read first, write later | No public API; the share link carries a key, so it stays on the server |
| Gmail calendars (2 accounts) | Google Calendar API with OAuth, or secret iCal address | Read and write | Merged into one timeline, deduplicated |
| Fitness data (Strava, Apple Health export) | Strava API or file import | Read | Kept on the server; clients see only aggregates the owner allows |
| Mail (Proton, Gmail) | Proton Bridge IMAP, Gmail API | Read | Later phase |
| Files | WebDAV, Nextcloud | Read | Later phase |

## MVP scope and first widget

The MVP is a single-user calendar hub, reachable from Claude as a custom connector and shown on the iPhone as a widget.

In scope:

- [ ] Docker image: API server, sync worker, SQLite or Postgres
- [ ] Sync Proton (iCal share link, read-only) and two Google calendars every 15 min
- [ ] Merged, deduplicated event store with source tags
- [ ] MCP server with OAuth: `list_events(from, to)` and `next_event()`, both `readOnlyHint: true`
- [ ] Added in Claude as a custom connector
- [ ] iPhone widget: next event with a "Now" state, today's agenda, colour by source
- [ ] Widget descriptor and data feed v0, used by both the iPhone widget and a basic web dashboard
- [ ] Client list with revoke, and a call log

Out of scope for the MVP: writing events, mail, files, multi-user, enterprise SSO.

## Roadmap

Five phases, each usable on its own; no dates set yet.

1. **Calendar hub (MVP):** read-only merge of Proton and Gmail, MCP connector, widget descriptor v0, iPhone widget and web dashboard.
2. **Universal widgets:** companion app with native iOS, Android, macOS and Windows widgets; e-ink and Home Assistant adapters; a widget builder in the web UI.
3. **Write and sync back:** create and move events from Claude or a widget tap; Proton as the master calendar; expose CalDAV so any app can subscribe.
4. **More sources:** mail digests, files, activity data; a plugin model for new sources and new widget types.
5. **Enterprise edition:** multi-tenant, SSO, roles, audit export, Helm chart, shared team widgets, support offer.

## Open questions and constraints

- **Writing to Proton:** Proton has no public calendar API; writes may need Proton Bridge or have to wait. Is read-only Proton acceptable for the MVP?
- **Fitness data in widgets:** Claude widgets cannot use health or fitness connectors, so fitness views need their own client (web page or native app).
- **Freshness:** subscribed iCal feeds refresh slowly; direct API sync is needed for near-real-time events.
- **Licence and business model:** open source core (AGPL?) with a paid enterprise edition, or source-available?
- **Hosting for individuals:** one-click VPS images, or a home box with a tunnel?
- **Name and positioning** versus existing tools (Nextcloud, Home Assistant, Proton itself).
- **Widget spec:** build our own descriptor, or extend an existing format such as Adaptive Cards or Home Assistant dashboards?
- **Companion app:** native per platform, or one cross-platform codebase (Flutter, Kotlin Multiplatform) with native widget shells?
