# iCloud Photos: "on this day"

Photos taken on today's date in earlier years, for a widget or for Claude. Read with the `media:read` scope (or `widgets:read` through the widget).

This connector is an **external plugin** (`plugins/icloud-photos/`): it implements the plugin contract and the server loads it from your config.

Apple has no public iCloud Photos API. The photos are downloaded by [icloudpd](https://github.com/icloud-photos-downloader/icloud_photos_downloader), an open-source tool that signs in like icloud.com does. It runs in its own container; GroundSnap only reads the folder it fills and never sees your Apple ID password.

> **Unofficial and fragile.** Apple asks for your 2FA code again about every two months, and can change its sign-in without notice. When that happens the widget keeps showing the last photos and the admin page shows the error; icloudpd's maintainers usually follow within days.

## 1. Prepare your Apple account (on your iPhone)

1. **Settings** → *your name* → **iCloud** → turn on **Access iCloud Data on the Web**.
2. If **Advanced Data Protection** is on (same page), either turn it off or add `--adp-web-access` to icloudpd's command in `deploy/compose/compose.yaml` (see [icloudpd's authentication guide](https://icloud-photos-downloader.github.io/icloud_photos_downloader/authentication.html#adp)).

## 2. Start icloudpd and sign in

1. In `.env`: `ICLOUD_USERNAME=your-apple-id@example.com` and check `TZ` (folders are dated in that time zone; GroundSnap uses the same).
2. Start it: `docker compose --profile photos up -d icloudpd`.
3. On the server, open <http://127.0.0.1:8081> (icloudpd's page, local only: it has no login), type your Apple ID password, then the 2FA code your iPhone shows.
4. The first download can take hours for a large library. icloudpd keeps the **medium** size (smaller JPEGs, enough for a widget), skips videos and Live Photo clips, and checks for new photos every hour. Change these in `deploy/compose/compose.yaml` (or `deploy/helm/groundsnap/templates/icloudpd.yaml` on Kubernetes).

Photos land in the `icloud-photos` volume as `YYYY/MM/DD/IMG_….JPG`.

## 3. Add the plugin to GroundSnap

In `config/groundsnap.yaml`, list the plugin under the Server's `spec.plugins`, and add a `Feed`:

```yaml
# in the Server object:
spec:
  plugins:
    - ./plugins/icloud-photos/index.ts
---
apiVersion: groundsnap.dev/v1alpha1
kind: Feed
metadata:
  name: photos
spec:
  label: Photos
  plugin: icloud-photos
  options:
    directory: /photos
    perYear: 6
    max: 30
```

- The image contains `./plugins/icloud-photos/index.ts`. Compose and the Helm chart (`icloudpd.enabled: true`) mount icloudpd's folder at `/photos`, read-only.
- Outside Docker (`npm run dev`), set `directory` to the folder icloudpd writes to.
- The plugin is TypeScript that Node runs directly: Node 22.18 or later.

Restart: `docker compose up -d hub`. On k3s, sign in through a port-forward: [deploy/kubernetes.md](../deploy/kubernetes.md#icloud-photos-sign-in).

## 4. Use it

- Widget: `GET /widgets/photos-on-this-day/data`. Each photo has an `image_url`: `/plugins/photos/photo/YYYY/MM/DD/<file>`.
- Claude: `get_feed_items` with `feed_ids: ["photos"]`.
- Every request, data or image, needs GroundSnap's authorization with `widgets:read` or `media:read`: an OAuth token, a device token, or a device you allowed on your private network ([network-access.md](network-access.md)). Each image request is in the audit log. There is no public link.

**Done when** the *Photos* row on `/admin` shows *connected* with a count of years, and on a day you took photos in an earlier year, `/widgets/photos-on-this-day/data` lists them and an `image_url` opens the photo in a browser.

## Not yet

- A Claude iPhone widget cannot hold a token: it reads GroundSnap through your private network, Tailscale or WireGuard ([network-access.md](network-access.md)). That the Claude app's widgets reach a private address over the iPhone's VPN is not tested yet.
- HEIC files (if you download `original` size) are served as they are; most browsers and widgets cannot show them. Keep `--size medium`.
