# Architecture

GroundSnap is a hexagonal (ports and adapters) application split into workspace packages. The core holds the domain and the ports. Adapters implement the ports. The server wires them together and exposes them over HTTP and MCP.

## Packages

| Package | Path | Contains | May import |
|---|---|---|---|
| `@groundsnap/core` | `packages/core` | Domain model, calendar merge and sync, feeds, widgets, ports (`CalendarSource`, `EventRepository`, `FeedRepository`, `AuditLog`, `Clock`) | Nothing |
| `@groundsnap/plugin-api` | `packages/plugin-api` | The plugin contract (`GroundSnapPlugin`, `PluginContext`, webhooks), OAuth Connect helpers, the contract test kit (`./testing`) | `core` |
| `@groundsnap/plugin-<id>` | `plugins/<id>` | One adapter each: `google-calendar`, `alertmanager`, `youtube`, `anilist`, `spotify` (built in), `icloud-photos` (external) | `core`, `plugin-api` |
| `@groundsnap/server` | `packages/server` | HTTP (admin, widgets, webhooks), MCP, OAuth 2.1, SQLite storage, iCal source, plugin host, composition root (`src/main.ts`) | Everything above |

Deployment files are in `deploy/`: [deploy guide](deploy/README.md).

## Flows

- **Data flow (background).** The server pulls each source on its schedule (`SyncService` for calendars, `FeedService` for feeds) and stores a snapshot. Webhooks (`POST /hooks/<id>`) push changes or trigger an immediate pull.
- **Request flow.** A client (Claude over MCP, a widget with a device token or an allowed Tailscale identity on the tailnet listener) asks the server. The server checks the caller's scopes, answers from storage, and records the call in the audit log. A request never reaches an outside service.

```mermaid
flowchart LR
  subgraph Sources
    G[Google Calendar API]
    P[Proton / iCal links]
    A[Alertmanager]
    M[YouTube · AniList · Spotify]
    I[icloudpd folder]
  end
  subgraph Plugins["plugins/* (adapters)"]
    PG[google-calendar]
    PA[alertmanager]
    PM[youtube · anilist · spotify]
    PI[icloud-photos]
  end
  subgraph Server["packages/server"]
    ICS[iCal source]
    Host[Plugin host]
    Core[["packages/core<br/>merge · sync · feeds · widgets"]]
    DB[(SQLite)]
    HTTP[Widget API · admin · webhooks]
    MCP[MCP + OAuth 2.1]
  end
  G --> PG --> Host
  A --> PA --> Host
  M --> PM --> Host
  I --> PI --> Host
  P --> ICS --> Core
  Host --> Core
  Core <--> DB
  Core --> HTTP --> W[Widgets, screens]
  Core --> MCP --> C[Claude, agents]
```

## Ports and their adapters

| Port (in `core`) | Adapters |
|---|---|
| `CalendarSource` | iCal (`server/src/adapters/sources/ics-source.ts`), `google-calendar` plugin |
| `FeedSource` | `alertmanager`, `youtube`, `anilist`, `spotify`, `icloud-photos` plugins |
| `EventRepository`, `FeedRepository`, `AuditLog` | SQLite (`server/src/adapters/storage`), in-memory twins for tests |
| `WidgetProvider` | `AgendaTodayWidget` (core), `FeedListWidget` (core, used by plugins), plugin-defined widgets |

## Rules

- `packages/core` imports nothing. `packages/plugin-api` imports only `core`. A plugin imports only `core` and `plugin-api`, never the server.
- `packages/server/src/main.ts` is the only place that wires concrete adapters together.
- A new source is a plugin in `plugins/<id>` that passes the contract suite. A new storage is a class implementing the repository ports in the server.
- Every plugin runs the contract suite (`plugins/<id>/contract.test.ts`); CI fails if one does not pass.
