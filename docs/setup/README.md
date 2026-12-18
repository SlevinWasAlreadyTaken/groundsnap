# Setting up GroundSnap

Step-by-step guides, one per connector. Each says where to click, what to copy, where it goes, and ends with **Done when**: a state on the admin page or an answer you can check.

**Start here:** [first-test.md](first-test.md), your Google and Proton calendars on your own computer, for free, from start to finish.

> Links point to the pages as they were in December 2026. Google, Proton and others move their settings around; if a link lands somewhere else, the step names (in **bold**) are what to look for.

## 1. The server

1. Copy the examples: `cp .env.example .env` and `cp config/groundsnap.example.yaml config/groundsnap.yaml`.
2. Write the owner password (12+ characters) to `secrets/owner_password`. You sign in to `/admin` and approve apps with it.
3. Start it: `docker compose up -d --build` (or `npm install && npm run dev`).
4. Open `http://localhost:8080/admin` and sign in.

Everything secret (calendar links, client secrets, webhook secrets) goes in `.env` or in a file under `secrets/`, and `config/groundsnap.yaml` refers to it with `valueFrom` ([configuration.md](../configuration.md)). `.env`, `secrets/` and `config/groundsnap.yaml` stay out of git.

## 2. Make it reachable over https (for Claude, phones and push)

Claude, a phone away from home, and services that push (Google, Alertmanager on another network) need an https address. A tunnel gives you one without opening ports:

- **Tailscale Funnel**: <https://tailscale.com/kb/1223/funnel>
- **Cloudflare Tunnel**: <https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/>

Then in the Server object: `publicUrl: https://your-tunnel-address` and `trustProxy: loopback` (the tunnel client runs on the same machine).

Without a tunnel everything still works on your own network; only push updates and remote clients don't.

**Private access for your own devices (no public address):** Tailscale or WireGuard, with GroundSnap's network listener: [network-access.md](network-access.md). Devices you allow are identified by the network, so widgets need no token.

## 3. Sources: where data comes from

| Connector | Gives | Effort | Guide |
|---|---|---|---|
| Google Calendar (API) | Your Google calendar, fresh, with push updates | 15 min, a Google Cloud project | [google-calendar.md](google-calendar.md) |
| Google Calendar (iCal link) | The same, but can lag by hours | 2 min | [google-calendar.md](google-calendar.md#quick-option-the-secret-ical-address) |
| Proton Calendar | Your Proton calendar | 2 min | [proton-calendar.md](proton-calendar.md) |
| Prometheus Alertmanager | Alerts firing now, by push or pull | 10 min | [alertmanager.md](alertmanager.md) |
| YouTube, AniList, Spotify | Videos, anime episodes, music | 2–10 min | [media.md](media.md) |
| Tailscale or WireGuard (access, not a source) | Your phone and widgets reach GroundSnap privately, identified by the network | 10–30 min | [network-access.md](network-access.md) |
| iCloud Photos (external plugin) | Photos taken on this day in earlier years | 20 min, plus the first download | [icloud-photos.md](icloud-photos.md) |

## Writing or updating a guide

- One page per connector. Steps in the order a person does them, with a direct link to each page they visit, and the button or field name in **bold** so the step survives a moved link.
- Every guide ends with a **Done when** state that GroundSnap itself shows (admin page row, `curl` answer, audit line), and the messages a failure produces.
- Show config as the exact JSON and `.env` lines, with secrets as `env:` references.
- Mark what was not checked against the live service. Update the guide in the same commit as the connector.

## 4. Clients: who reads the data

| Client | How it connects | Guide |
|---|---|---|
| Claude (and other MCP clients) | OAuth: you approve it on a GroundSnap page | [claude.md](claude.md) |
| Widgets, screens, scripts | A device token you create on the admin page | [widgets.md](widgets.md) |

Writing your own connector: [../plugins.md](../plugins.md).
