# Google Calendar

Two ways in. Pick one per calendar.

| | Calendar API (recommended) | Secret iCal address |
|---|---|---|
| Freshness | Within seconds with push; otherwise every sync (15 min) | Google refreshes it every few hours |
| Setup | ~15 min: a Google Cloud project and a one-time sign-in | ~2 min: copy one link |
| Access | Read-only events of the calendar you choose, revocable from your Google account | Anyone with the link can read the calendar |

## Recommended: the Calendar API

What you will have at the end: a client id and secret in `.env`, one `Calendar` object in `config/groundsnap.yaml`, and a **Connect** done from the admin page.

### 1. Create a Google Cloud project

1. Open **New project**: <https://console.cloud.google.com/projectcreate>
2. Name it (e.g. `groundsnap`), **Create**, and make sure it is selected in the top bar.

State now: an empty project. Nothing is billed: the Calendar API is free.

### 2. Turn on the Calendar API

1. Open **Google Calendar API**: <https://console.cloud.google.com/apis/library/calendar-json.googleapis.com>
2. Click **Enable**.

### 3. Describe your app (the consent screen)

Google calls this the **Google Auth Platform**.

1. **Branding**: <https://console.cloud.google.com/auth/branding> — app name (`GroundSnap`), your email as support and developer contact. Save.
2. **Audience**: <https://console.cloud.google.com/auth/audience>
   - With Google Workspace, choose **Internal**: only your organisation's accounts can connect, and nothing expires.
   - With a personal Gmail account, choose **External**, then under **Test users** add your own address.
     While the app is in **Testing**, Google expires the sign-in after **7 days**. To avoid reconnecting every week, click **Publish app**: your own unverified app keeps working for you (Google shows a warning when you sign in, see step 7).
3. **Data access**: <https://console.cloud.google.com/auth/scopes> — **Add or remove scopes**, filter on `calendar.events.readonly`, tick it, **Update**, **Save**.

State now: Google knows the app and the one read-only permission it will ask for.

### 4. Create the OAuth client

1. **Clients** → **Create client**: <https://console.cloud.google.com/auth/clients/create>
2. **Application type**: Web application. Name: `GroundSnap`.
3. **Authorized redirect URIs** → **Add URI**: `<publicUrl>/plugins/google/callback`
   e.g. `https://home.example.net/plugins/google/callback`. Here `google` is the `metadata.name` you will give the calendar in step 5; if you choose another id, use it here too. For a test on your own machine, `http://localhost:8080/plugins/google/callback` also works.
4. **Create**. Copy the **Client ID** and **Client secret** (the secret is shown once; you can add a new one later from the client's page).

### 5. Tell GroundSnap

In `.env`:

```sh
GOOGLE_CLIENT_ID=1234567890-abc.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-...
# For push updates (optional): any random string of 24+ characters
GOOGLE_CALENDAR_WEBHOOK_SECRET=   # e.g. the output of: openssl rand -hex 32
```

In `config/groundsnap.yaml`, add:

```yaml
---
apiVersion: groundsnap.dev/v1alpha1
kind: Calendar
metadata:
  name: google
spec:
  label: Google
  color: "#1a73e8"
  plugin: google-calendar
  webhookSecret: { valueFrom: { env: GOOGLE_CALENDAR_WEBHOOK_SECRET } }
  options:
    clientId: { valueFrom: { env: GOOGLE_CLIENT_ID } }
    clientSecret: { valueFrom: { env: GOOGLE_CLIENT_SECRET } }
```

- `options.calendarId` picks another calendar than your main one: find it in Google Calendar, **Settings** → the calendar → **Integrate calendar** → **Calendar ID**. One `Calendar` per calendar; each one needs its own Connect.
- Leave out `webhookSecret` for pull only (every sync, 15 minutes by default, Server `spec.calendarSyncMinutes`).
- Secrets can also be files: `{ valueFrom: { file: /run/secrets/google_client_secret } }` ([configuration.md](../configuration.md#secrets)).

Restart GroundSnap.

### 6. Connect

1. Open `/admin`. Under **Sources and feeds**, the Google row says *Not connected* with a **Connect** link.
2. Click **Connect**. Google asks you to choose an account.
3. If the app is External and not verified, Google warns *Google hasn't verified this app*. It is your own app: **Advanced** → **Go to GroundSnap (unsafe)**.
4. Allow the read-only calendar permission (Google words it along the lines of *View events on all your calendars*). Google sends you back to a GroundSnap page: *Google is connected*.

### 7. Check

**Done when**, back on `/admin` (click the link on that page), the Google row shows:

- **Last sync**: a time, and *ok*. Click **Sync all now** if you don't want to wait.
- One of:
  - *Push on until …*: Google will call GroundSnap when the calendar changes. Change an event in Google Calendar: GroundSnap has it within seconds (the audit log shows a `webhook` line).
  - *Pull only: Google push needs an https publicUrl* (the Server's `spec.publicUrl` starts with `http://`): see [README.md](README.md#2-make-it-reachable-over-https-for-claude-phones-and-push).
  - *Push failed, pull still works: …*: the message says why. The address must be https with a valid certificate and reachable from the internet.

GroundSnap renews the push channel a day before Google closes it (about a week), at a normal sync.

### Undo

- Revoke GroundSnap's access: <https://myaccount.google.com/connections>
- Delete the project: <https://console.cloud.google.com/iam-admin/settings> → **Shut down**.

Reference: Google's guide to push notifications, <https://developers.google.com/workspace/calendar/api/guides/push>

## Quick option: the secret iCal address

1. Open Google Calendar **Settings**: <https://calendar.google.com/calendar/r/settings>
2. On the left, under **Settings for my calendars**, click the calendar, then **Integrate calendar**.
3. Copy **Secret address in iCal format** (it ends in `basic.ics`). Treat it like a password: anyone with it can read the calendar. **Reset** on the same page invalidates it.
4. In `.env`: `GMAIL_1_ICS_URL=https://calendar.google.com/calendar/ical/.../basic.ics`
5. In `config/groundsnap.yaml`, add:

   ```yaml
   ---
   apiVersion: groundsnap.dev/v1alpha1
   kind: Calendar
   metadata:
     name: gmail-perso
   spec:
     label: Gmail (personal)
     color: "#1a73e8"
     ics:
       url: { valueFrom: { env: GMAIL_1_ICS_URL } }
   ```

**Done when** the row on `/admin` shows a last sync time and *ok*.

If the **Secret address** is missing on a work account, your Workspace admin has turned it off; use the Calendar API instead.
