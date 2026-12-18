# First test: your calendars, on your own computer, for free

Goal: on one computer, GroundSnap merges your Google and Proton calendars. Claude answers "what's my next meeting?" from it, a `curl` shows the widget data, and a change in Google Calendar reaches GroundSnap within seconds.

Cost: nothing. Time: about 45 minutes, most of it the Google Cloud setup.

Each step ends with **Done when**: a state you can check. Move on only once it holds; the step that fails is the one to fix.

## What you need

- A computer that stays on during the test, with Docker, or Node.js 22 or later.
- A Google account, and a Proton account if you use Proton Calendar. One of the two is enough.
- A free Tailscale account, for the https address. Claude, Google's push and a phone away from home can only reach GroundSnap over https.

Why Tailscale Funnel and not a Cloudflare quick tunnel: Funnel's address stays the same, while a quick tunnel (`cloudflared tunnel --url http://localhost:8080`) gets a new random address every time it starts, and Google's redirect URI and `publicUrl` must then be changed each time. A quick tunnel is fine for a one-off check of everything except Google sign-in.

## 1. Get an https address

1. Install Tailscale and sign in: <https://tailscale.com/download>
2. Turn on HTTPS certificates and Funnel for your tailnet. The first `tailscale funnel` command prints a link to do it, or see <https://tailscale.com/kb/1223/funnel>.
3. Run `tailscale funnel 8080` and leave it running (or `tailscale funnel --bg 8080`).

**Done when** the command prints an address like `https://my-laptop.tail1234.ts.net`. It answers with an error until GroundSnap starts, which is expected. This is your `publicUrl`.

## 2. Start GroundSnap

```sh
git clone https://github.com/SlevinWasAlreadyTaken/groundsnap && cd groundsnap
cp .env.example .env
cp config/groundsnap.example.yaml config/groundsnap.yaml
mkdir -p secrets && printf '%s' 'your owner password, 12+ characters' > secrets/owner_password
```

In `config/groundsnap.yaml`, in the `Server` object:

- `publicUrl`: the address from step 1.
- `trustProxy`: `loopback` with `npm run dev`, `1` with Docker. The tunnel's requests then count as coming from their real sender, so rate limits and the audit log see real addresses.
- With `npm run dev`, change the owner password to `{ valueFrom: { env: OWNER_PASSWORD } }` and set it in your shell, or point `file` at `secrets/owner_password`.

Delete the objects you won't set up in this test: every `Feed`, and the calendars other than `proton` and `google`. Every secret reference left must resolve (a variable in `.env`, a file under `secrets/`), or the server refuses to start and names the missing one. Check without starting: `npm run config:check`.

Start it: `docker compose up -d --build`, or `npm install && npm run dev`.

**Done when** `<publicUrl>/admin` shows the sign-in page and your password opens the admin page.

Always open the admin page at `publicUrl`, not at `localhost`. With an https `publicUrl` the session cookie is https-only and admin forms are accepted only from that origin, so a `localhost` tab signs in to nothing.

## 3. Add your calendars

- Google: [google-calendar.md](google-calendar.md), the Calendar API part. The redirect URI is `<publicUrl>/plugins/google/callback`. Set `GOOGLE_CALENDAR_WEBHOOK_SECRET` to turn on push.
- Proton: [proton-calendar.md](proton-calendar.md).

Restart GroundSnap after editing `.env` or `config/groundsnap.yaml`.

**Done when**, on the admin page under **Sources and feeds**:

- Google shows *connected*, a last sync time, *ok*, and *Push on until …*.
- Proton shows a last sync time and *ok*.

## 4. Read it with a device token

On the admin page, **Device tokens**: create one with `widgets:read` and copy it.

```sh
curl -H "Authorization: Bearer gs_dt_..." <publicUrl>/widgets/agenda-today/data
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
| Server stops at start-up: `... environment variable X is not set` or `secret file ... cannot be read` | A secret reference in `config/groundsnap.yaml` without its variable in `.env` or its file under `secrets/`. |
| Admin page: *This form must be sent from this server's own page* | The page was opened at `localhost` while `publicUrl` is the tunnel address. |
| Google: `redirect_uri_mismatch` | The redirect URI in Google Cloud differs from `<publicUrl>/plugins/<calendar name>/callback`, often by a missing `s` in https or a trailing `/`. |
| Google: `access_denied`, or *app is in testing* | Your address is not in the **Test users** of the Audience page. |
| *Pull only: Google push needs an https publicUrl* | `publicUrl` starts with `http://`. |
| *Push failed, pull still works: …* | The message comes from Google. Most often: the tunnel is down, or the address is not reachable from the internet. |
| Proton row shows an HTTP error | The share link was deleted, or copied incompletely. |
| Claude can't add the connector | The tunnel is down, or the URL lacks `/mcp`. |

## After the test

To keep it running, any always-on machine works: a Raspberry Pi or old laptop at home with the same tunnel, or a small cloud VM. Oracle Cloud's Always Free tier is one free option: <https://www.oracle.com/cloud/free/>. Changing the address means updating `publicUrl` and the Google redirect URI, and reconnecting Claude.
