# First test: your calendars, on your own computer, for free

Goal: on one computer, GroundSnap merges your Google and Proton calendars. Claude answers "what's my next meeting?" from it, a `curl` shows the widget data, and a change in Google Calendar reaches GroundSnap within seconds.

Cost: nothing. Time: about 45 minutes, most of it the Google Cloud setup.

Each step ends with **Done when**: a state you can check. Move on only once it holds; the step that fails is the one to fix.

## What you need

- A computer that stays on during the test, with Docker, or Node.js 22 or later.
- A Google account, and a Proton account if you use Proton Calendar. One of the two is enough.
- A free Tailscale account, for the https address. Claude, Google's push and a phone away from home can only reach GroundSnap over https.

Why Tailscale Funnel and not a Cloudflare quick tunnel: Funnel's address stays the same, while a quick tunnel (`cloudflared tunnel --url http://localhost:8080`) gets a new random address every time it starts, and Google's redirect URI and `PUBLIC_URL` must then be changed each time. A quick tunnel is fine for a one-off check of everything except Google sign-in.

## 1. Get an https address

1. Install Tailscale and sign in: <https://tailscale.com/download>
2. Turn on HTTPS certificates and Funnel for your tailnet. The first `tailscale funnel` command prints a link to do it, or see <https://tailscale.com/kb/1223/funnel>.
3. Run `tailscale funnel 8080` and leave it running (or `tailscale funnel --bg 8080`).

**Done when** the command prints an address like `https://my-laptop.tail1234.ts.net`. It answers with an error until GroundSnap starts, which is expected. This is your `PUBLIC_URL`.

## 2. Start GroundSnap

```sh
git clone https://github.com/SlevinWasAlreadyTaken/groundsnap && cd groundsnap
git switch feat/oauth-and-sources        # until it is merged into main
cp .env.example .env
cp config/sources.example.json config/sources.json
```

In `.env`:

- `OWNER_PASSWORD`: 12 characters or more.
- `PUBLIC_URL`: the address from step 1.
- `TRUST_PROXY`: `loopback` with `npm run dev`, `1` with Docker. The tunnel's requests then count as coming from their real sender, so rate limits and the audit log see real addresses.

In `config/sources.json`, delete the entries you won't set up in this test: under `sources`, `gmail-perso` and `gmail-work`; under `feeds`, all of them. Every `env:` name left in the file must have a value in `.env`, or the server refuses to start and names the missing one.

Start it: `docker compose up --build`, or `npm install && npm run dev`.

**Done when** `<PUBLIC_URL>/admin` shows the sign-in page and your password opens the admin page.

Always open the admin page at `PUBLIC_URL`, not at `localhost`. With an https `PUBLIC_URL` the session cookie is https-only and admin forms are accepted only from that origin, so a `localhost` tab signs in to nothing.

## 3. Add your calendars

- Google: [google-calendar.md](google-calendar.md), the Calendar API part. The redirect URI is `<PUBLIC_URL>/plugins/google/callback`. Set `GOOGLE_CALENDAR_WEBHOOK_SECRET` to turn on push.
- Proton: [proton-calendar.md](proton-calendar.md).

Restart GroundSnap after editing `.env` or `config/sources.json`.

**Done when**, on the admin page under **Sources and feeds**:

- Google shows *connected*, a last sync time, *ok*, and *Push on until …*.
- Proton shows a last sync time and *ok*.

## 4. Read it with a device token

On the admin page, **Device tokens**: create one with `widgets:read` and copy it.

```sh
curl -H "Authorization: Bearer gs_dt_..." <PUBLIC_URL>/widgets/agenda-today/data
```

**Done when** today's events from both calendars are listed, and a meeting that is in both is listed once, with both calendars in its `sources`.

## 5. Check push

In Google Calendar, add an event today, then run the `curl` again.

**Done when** the new event is listed within a few seconds and **Recent calls** on the admin page has a `webhook` line. If it only shows up after the next sync (15 minutes), push is off: the Google row on the admin page says why.

## 6. Connect Claude

Follow [claude.md](claude.md). Then ask Claude: *"What's my next meeting?"*

**Done when** Claude answers with the right meeting, and **Recent calls** shows its `next_event` call.

## If a step fails

| What you see | Likely cause |
|---|---|
| Server stops at start-up: `Environment variable X is not set` | An `env:X` in `config/sources.json` without a value in `.env`. |
| Admin page: *This form must be sent from this server's own page* | The page was opened at `localhost` while `PUBLIC_URL` is the tunnel address. |
| Google: `redirect_uri_mismatch` | The redirect URI in Google Cloud differs from `<PUBLIC_URL>/plugins/<source id>/callback`, often by a missing `s` in https or a trailing `/`. |
| Google: `access_denied`, or *app is in testing* | Your address is not in the **Test users** of the Audience page. |
| *Pull only: Google push needs an https PUBLIC_URL* | `PUBLIC_URL` starts with `http://`. |
| *Push failed, pull still works: …* | The message comes from Google. Most often: the tunnel is down, or the address is not reachable from the internet. |
| Proton row shows an HTTP error | The share link was deleted, or copied incompletely. |
| Claude can't add the connector | The tunnel is down, or the URL lacks `/mcp`. |

## After the test

To keep it running, any always-on machine works: a Raspberry Pi or old laptop at home with the same tunnel, or a small cloud VM. Oracle Cloud's Always Free tier is one free option: <https://www.oracle.com/cloud/free/>. Changing the address means updating `PUBLIC_URL` and the Google redirect URI, and reconnecting Claude.
