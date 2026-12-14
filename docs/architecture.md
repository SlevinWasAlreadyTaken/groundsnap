# Architecture: ports and adapters

The code follows a **hexagonal architecture** (ports and adapters). The business core, the calendar hub, sits in the middle and knows nothing about Proton, SQLite, HTTP or MCP. It only talks to **ports**: TypeScript interfaces, the equivalent of Go interfaces. **Adapters** at the edge implement those ports.

```mermaid
flowchart LR
  subgraph Driving["Who uses the data (driving side)"]
    Claude["Claude / AI agents"]
    Widget["iPhone widget"]
    Web["Web dashboard, e-ink…"]
  end

  subgraph In["Inbound adapters · src/interfaces"]
    MCP["MCP server<br/>list_events · next_event · get_widget_data"]
    HTTP["Widget REST API<br/>GET /widgets/{id}/data"]
    Guard["AccessGuard<br/>dev token → OAuth 2.1"]
  end

  subgraph Core["Business core · src/core"]
    Cal["CalendarService<br/>merged timeline, 'now / next'"]
    Merge["Merge & dedupe<br/>same meeting in 2 calendars = 1 event"]
    Sync["SyncService<br/>pull every source every 15 min"]
    Widgets["Widget descriptors & snapshots"]
    Ports{{"Ports (interfaces)<br/>CalendarSource · EventRepository · AuditLog · Clock"}}
  end

  subgraph Out["Outbound adapters · src/adapters"]
    Ics["IcsCalendarSource"]
    Sqlite["SQLite repository + audit log"]
    Mem["In-memory (tests)"]
  end

  subgraph Driven["Where the data lives (driven side)"]
    Proton["Proton Calendar"]
    Gmail["Gmail calendars"]
    DB[("Owner's disk")]
  end

  Claude --> Guard --> MCP
  Widget --> Guard --> HTTP
  Web --> Guard
  MCP --> Cal & Widgets
  HTTP --> Widgets --> Cal --> Merge
  Sync --> Ports
  Cal --> Ports
  Ports -.implemented by.-> Ics & Sqlite & Mem
  Ics --> Proton & Gmail
  Sqlite --> DB
```

## Rules

- `src/core` imports nothing from `src/adapters` or `src/interfaces`.
- `src/main.ts` is the only file that wires concrete adapters together (composition root).
- New data source = new class implementing `CalendarSource` + one line in `src/adapters/sources/registry.ts`.
- New storage (Postgres) = new class implementing `EventRepository` and `AuditLog`.
- New client surface = new inbound adapter calling the same services.

| Port | Role | Adapters today | Planned |
|---|---|---|---|
| `CalendarSource` | Fetch events from a calendar | `IcsCalendarSource` (Proton, Google secret iCal) | Google Calendar API, CalDAV, Proton Bridge |
| `EventRepository` | Store the merged timeline | SQLite, in-memory | Postgres (enterprise) |
| `AuditLog` | Record every client call | SQLite, in-memory | Export, SIEM |
| `AccessGuard` | Identify the caller | Dev bearer token | OAuth 2.1, OIDC/SAML |
| `WidgetProvider` | Produce a widget snapshot | `AgendaTodayWidget` | Fitness, mail digest, custom |
