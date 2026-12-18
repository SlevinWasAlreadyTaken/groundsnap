# Proton Calendar

Proton Calendar is end-to-end encrypted and has no API. It can publish a calendar as a link that includes the key to read it; GroundSnap reads that link like any iCal feed.

1. Open Proton Calendar: <https://calendar.proton.me>
2. In the left column, hover the calendar, click **⋮** (more options) → **Share**.
3. Under **Share with anyone**, click **Create link**.
   - **Full view**: titles, times and places. Choose this one for widgets and Claude.
   - **Limited view**: busy / free only.
4. Copy the link. It contains the key: treat it like a password. You can delete it later from the same screen, which cuts GroundSnap off.
5. In `.env`: `PROTON_ICS_URL=https://calendar.proton.me/api/calendar/v1/url/...`
6. In `config/groundsnap.yaml`, add:

   ```yaml
   ---
   apiVersion: groundsnap.dev/v1alpha1
   kind: Calendar
   metadata:
     name: proton
   spec:
     label: Proton
     color: "#6d4aff"
     ics:
       url: { valueFrom: { env: PROTON_ICS_URL } }
   ```

7. Restart GroundSnap.

**Done when** the Proton row on `/admin` shows a last sync time and *ok*. An HTTP error there means the link was deleted or copied incompletely.

Freshness: GroundSnap reads the link at every sync (15 minutes by default, Server `spec.calendarSyncMinutes`). Proton has no push.

Proton's help page: <https://proton.me/support/share-calendar-via-link>
