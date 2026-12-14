# Architecture: ports and adapters

The code follows a **hexagonal architecture** (ports and adapters). The business core sits in the middle and knows nothing about Proton, Strava, SQLite, HTTP or MCP. It only talks to **ports**: TypeScript interfaces, the equivalent of Go interfaces. **Adapters** at the edge implement those ports.

Two flows meet in the core:

- **Request flow (teal, two-way, on request).** A client, such as the iPhone widget or an AI agent, asks a question through an inbound adapter. The core checks the caller's scopes, answers from its own store and logs the call.
- **Data flow (amber, one-way, in the background).** On a schedule, outbound adapters pull each source into the server. A client request never reaches Proton or Strava directly.

Data comes in from your sources on the left, and clients ask on the right (the slide deck shows the same picture mirrored). Dashed boxes and lines are planned. Today the calendar adapter, the widget API, the MCP server and SQLite storage run.

```mermaid
flowchart LR
  Core["<b>Business core · src/core</b><br/>Normalise every source<br/>Merge and remove duplicates<br/>Check scopes, read-only<br/>Build widget snapshots<br/>Log every call<br/><i>Ports: Source · Repository · AccessGuard · AuditLog</i>"]

  subgraph Out["Outbound adapters · src/adapters"]
    CalAd["Calendar<br/>iCal, Google"]
    FitAd["Fitness<br/>(planned)"]
    MailAd["Mail & files<br/>(planned)"]
    Store["Storage<br/>SQLite + audit log"]
  end

  subgraph Sources["Your sources"]
    Cal["Proton, Gmail"]
    Fit["Strava, Apple Health"]
    Mail["Mail, Nextcloud"]
  end

  Disk[("Your own disk")]

  subgraph Clients["Clients"]
    Widget["iPhone widget"]
    Claude["Claude & AI agents"]
    Eink["E-ink & dashboards"]
  end

  subgraph In["Inbound adapters · src/interfaces"]
    WidgetAPI["Widget API<br/>widget snapshots"]
    MCP["MCP server<br/>read-only tools"]
    Display["Display feed<br/>(planned)"]
  end

  Core <--> WidgetAPI
  Core <--> MCP
  Core <-.-> Display
  WidgetAPI <--> Widget
  MCP <--> Claude
  Display <-.-> Eink

  Cal --> CalAd
  Fit -.-> FitAd
  Mail -.-> MailAd
  CalAd --> Core
  FitAd -.-> Core
  MailAd -.-> Core

  Disk <--> Store
  Store <--> Core

  classDef planned stroke-dasharray: 5 5,color:#666
  classDef core fill:#E6F2EF,stroke:#1F7A6C,stroke-width:2px,color:#0F1E2E
  class Display,FitAd,MailAd,Fit,Mail planned
  class Core core

  linkStyle 0,1,2,3,4,5 stroke:#1F7A6C,stroke-width:2px
  linkStyle 6,7,8,9,10,11 stroke:#C27A1A,stroke-width:2px
  linkStyle 12,13 stroke:#888,stroke-width:1.5px
```

Storage (grey) is used by both flows: sync writes into it, and requests read from it.

## How the code maps to the diagram

| Diagram box | Code |
|---|---|
| Widget API | `src/interfaces/http/server.ts` (`GET /widgets`, `/widgets/{id}`, `/widgets/{id}/data`, `/audit`) |
| MCP server | `src/interfaces/mcp/server.ts` (`list_events`, `next_event`, `get_widget_data`) |
| Check scopes | `src/adapters/auth/access-guard.ts` (`DevTokenGuard`, to be replaced by OAuth 2.1) |
| Business core | `src/core`: `merge.ts`, `calendar-service.ts`, `sync-service.ts`, `widgets.ts`, `ports.ts` |
| Calendar adapter | `src/adapters/sources/ics-source.ts`, registered in `src/adapters/sources/registry.ts` |
| Storage | `src/adapters/storage/sqlite.ts` (in-memory twin for tests: `memory.ts`) |
| Wiring | `src/main.ts`, the composition root |

## Rules

- `src/core` imports nothing from `src/adapters` or `src/interfaces`.
- `src/main.ts` is the only file that wires concrete adapters together (composition root).
- New data source = new class implementing the source port + one line in `src/adapters/sources/registry.ts`. Today the only source port is `CalendarSource`; fitness and mail will get their own ports and models when they are built.
- New storage (Postgres) = new class implementing `EventRepository` and `AuditLog`.
- New client surface = new inbound adapter calling the same services.

| Port | Role | Adapters today | Planned |
|---|---|---|---|
| `CalendarSource` | Fetch events from a calendar | `IcsCalendarSource` (Proton, Google secret iCal) | Google Calendar API, CalDAV, Proton Bridge |
| Fitness / mail sources | Fetch activities, messages, files | none | Strava, Apple Health, IMAP, Nextcloud |
| `EventRepository` | Store the merged timeline | SQLite, in-memory | Postgres (enterprise) |
| `AuditLog` | Record every client call | SQLite, in-memory | Export, SIEM |
| `AccessGuard` | Identify the caller and its scopes | Dev bearer token | OAuth 2.1, OIDC/SAML |
| `WidgetProvider` | Produce a widget snapshot | `AgendaTodayWidget` | Fitness, mail digest, custom |
