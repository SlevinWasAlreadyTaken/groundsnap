# Docker Compose

The reference deployment. `compose.yaml` at the repository root includes `deploy/compose/compose.yaml`, so every command runs from the root.

## Services

| Service | Image | Starts | Ports | Volumes |
|---|---|---|---|---|
| `hub` | built from `deploy/Dockerfile` (`groundsnap:local`) | always | `127.0.0.1:8080`, `127.0.0.1:8090` (tailnet listener, when `TAILNET_PORT=8090`; [setup/tailscale.md](../setup/tailscale.md)) | `./config` → `/config` (read-only), `hub-data` → `/data`, `icloud-photos` → `/photos` (read-only) |
| `icloudpd` | `icloudpd/icloudpd:latest` | with `--profile photos` | `127.0.0.1:8081` (its sign-in page) | `icloud-photos` → `/data`, `icloudpd-session` → `/config` |

The image contains the built-in plugins and the external plugins in `plugins/` (for example `./plugins/icloud-photos/index.ts`).

## Run

1. `cp .env.example .env`, then set `OWNER_PASSWORD` (12+ characters) and `PUBLIC_URL`.
2. `cp config/sources.example.json config/sources.json`, then keep the sources and feeds you use.
3. `docker compose up -d --build`
4. Open <http://localhost:8080/admin>.

With iCloud Photos: set `ICLOUD_USERNAME` in `.env`, then `docker compose --profile photos up -d` ([setup/icloud-photos.md](../setup/icloud-photos.md)).

## Operate

| Task | Command |
|---|---|
| Logs | `docker compose logs -f hub` |
| Update | `git pull && docker compose up -d --build` |
| Restart after a config change | `docker compose restart hub` |
| Back up | `docker compose cp hub:/data/hub.sqlite ./hub-backup.sqlite` |
| Stop | `docker compose down` (add `-v` to delete the volumes and all data) |
| Health | `curl -fsS localhost:8080/health` |

The hub listens on `127.0.0.1` only. Expose it through a tunnel or a reverse proxy: [setup/README.md](../setup/README.md#2-make-it-reachable-over-https-for-claude-phones-and-push).
