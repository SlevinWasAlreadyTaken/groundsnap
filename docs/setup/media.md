# YouTube, AniList, Spotify

Personal media feeds, read with the `media:read` scope. Each is a `Feed` object in `config/groundsnap.yaml`.

## YouTube (no key)

1. Find a channel id (starts with `UC`): on the channel's page, **About** (the "more" link under the description) → **Share channel** → **Copy channel ID**. Your own: <https://www.youtube.com/account_advanced>.
2. Add:

   ```yaml
   ---
   apiVersion: groundsnap.dev/v1alpha1
   kind: Feed
   metadata:
     name: youtube
   spec:
     label: YouTube
     plugin: youtube
     options:
       channels: [UCxxxxxxxxxxxxxxxxxxxxxx]
       perChannel: 5
   ```

**Done when** the row on `/admin` shows *ok* and `/widgets/youtube-latest/data` lists videos from the last 14 days.

## AniList (no token): next anime episodes

Crunchyroll has no API; AniList tracks what you watch and knows air times.

1. Create an account and list what you watch: <https://anilist.co> (it can import a MyAnimeList export: <https://anilist.co/settings/import>).
2. Your list must not be private: <https://anilist.co/settings/lists>.
3. Add:

   ```yaml
   ---
   apiVersion: groundsnap.dev/v1alpha1
   kind: Feed
   metadata:
     name: anime
   spec:
     label: Anime
     plugin: anilist
     options:
       user: your-anilist-name
   ```

**Done when** `/widgets/anime-week/data` lists the next 7 days of episodes, with how many aired episodes you haven't watched.

## Spotify: now playing

1. Open the developer dashboard and **Create app**: <https://developer.spotify.com/dashboard>
   - **Redirect URI**: `<publicUrl>/plugins/spotify/callback`. Spotify refuses `localhost`: for a local test use `http://127.0.0.1:8080/plugins/spotify/callback` with `publicUrl: http://127.0.0.1:8080`.
   - API: **Web API**.
2. In the app's **Settings**, copy **Client ID** and **Client secret** to `.env` as `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET`.
3. Add:

   ```yaml
   ---
   apiVersion: groundsnap.dev/v1alpha1
   kind: Feed
   metadata:
     name: spotify
   spec:
     label: Spotify
     plugin: spotify
     options:
       clientId: { valueFrom: { env: SPOTIFY_CLIENT_ID } }
       clientSecret: { valueFrom: { env: SPOTIFY_CLIENT_SECRET } }
   ```

4. Restart, then `/admin` → **Connect** next to Spotify.

A new Spotify app is in development mode, which limits who can use it; check the current rules in the dashboard. For your own account it is enough.

**Done when** the Spotify row shows *connected*, and `/widgets/spotify-now/data` has a `highlight` while music plays.
