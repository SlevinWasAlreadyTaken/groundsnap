# Setting up GroundSnap

Step-by-step guides, one per connector. Each says where to click, what to copy, and where it goes.

> Links point to the pages as they were in December 2026. Google, Proton and others move their settings around; if a link lands somewhere else, the step names (in **bold**) are what to look for.

## 1. The server

1. Copy the examples: `cp .env.example .env` and `cp config/sources.example.json config/sources.json`.
2. In `.env`, set `OWNER_PASSWORD` (12+ characters). You sign in to `/admin` and approve apps with it.
3. Start it: `docker compose up --build` (or `npm install && npm run dev`).
4. Open `http://localhost:8080/admin` and sign in.

Everything secret (calendar links, client secrets, webhook secrets) goes in `.env`, and `config/sources.json` refers to it as `"env:NAME"`. Both files stay out of git.

## 2. Make it reachable over https (for Claude, phones and push)

Claude, a phone away from home, and services that push (Google, Alertmanager on another network) need an https address. A tunnel gives you one without opening ports:

- **Tailscale Funnel**: <https://tailscale.com/kb/1223/funnel>
- **Cloudflare Tunnel**: <https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/>

Then in `.env`: `PUBLIC_URL=https://your-tunnel-address` and `TRUST_PROXY=loopback` (the tunnel client runs on the same machine).

Without a tunnel everything still works on your own network; only push updates and remote clients don't.

## 3. Sources: where data comes from

| Connector | Gives | Effort | Guide |
|---|---|---|---|
| Google Calendar (API) | Your Google calendar, fresh, with push updates | 15 min, a Google Cloud project | [google-calendar.md](google-calendar.md) |
| Google Calendar (iCal link) | The same, but can lag by hours | 2 min | [google-calendar.md](google-calendar.md#quick-option-the-secret-ical-address) |
| Proton Calendar | Your Proton calendar | 2 min | [proton-calendar.md](proton-calendar.md) |
| Prometheus Alertmanager | Alerts firing now, by push or pull | 10 min | [alertmanager.md](alertmanager.md) |
| YouTube, AniList, Spotify | Videos, anime episodes, music | 2–10 min | [media.md](media.md) |

**First test: your calendars.** Set up [Google Calendar](google-calendar.md) and [Proton Calendar](proton-calendar.md), then check the admin page: each source shows its last sync. A meeting that is in both calendars appears once.

## 4. Clients: who reads the data

| Client | How it connects | Guide |
|---|---|---|
| Claude (and other MCP clients) | OAuth: you approve it on a GroundSnap page | [claude.md](claude.md) |
| Widgets, screens, scripts | A device token you create on the admin page | [widgets.md](widgets.md) |

Writing your own connector: [../plugins.md](../plugins.md).
