# Widgets, screens and scripts

Widgets can't open a sign-in page, so they use a **device token**: a long random key you create on the admin page, limited to what you tick, revocable at any time.

1. Open `/admin` → **Device tokens**.
2. Name it (e.g. `iPhone widget`), keep **widgets:read** ticked, **Create token**.
3. Copy the token now (`gs_dt_...`): it is shown once.
4. Try it:

   ```sh
   curl -H "Authorization: Bearer gs_dt_..." https://home.example.net/widgets
   curl -H "Authorization: Bearer gs_dt_..." https://home.example.net/widgets/agenda-today/data
   ```

**Done when** the second command returns `next_event` and today's `events`, each with the calendars it came from in `sources`.

Widgets available, depending on what you configured: `agenda-today` (calendars), `alerts-now` (Alertmanager), `youtube-latest`, `anime-week`, `spotify-now`. Each answer says when to refresh (`next_refresh_at`); feed widgets also give each feed's last sync.

Any app that can make an HTTP request with a header can show them: an iPhone widget, a Shortcuts or Scriptable script, an e-ink display, a dashboard.

The data goes from your server to the widget directly; it does not go through Anthropic or any other service.

Lost the phone? `/admin` → the token → **Revoke**. Its next request is refused.
