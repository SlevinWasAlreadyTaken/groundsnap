# Docker Compose

The reference deployment. `compose.yaml` at the repository root includes `deploy/compose/compose.yaml`, so every command runs from the root.

## Services

| Service | Image | Starts | Ports | Volumes |
|---|---|---|---|---|
| `hub` | built from `deploy/Dockerfile` (`groundsnap:local`) | always | `127.0.0.1:8080`; `127.0.0.1:8090` for the network listener, when configured ([setup/network-access.md](../setup/network-access.md)) | `config/groundsnap.yaml` → `/config/groundsnap.yaml` (read-only), `hub-data` → `/app/data`, `icloud-photos` → `/photos` (read-only) |
| `icloudpd` | `icloudpd/icloudpd:latest` | with `--profile photos` | `127.0.0.1:8081` (its sign-in page) | `icloud-photos` → `/data`, `icloudpd-session` → `/config` |

Secrets: `owner_password` from `secrets/owner_password`, mounted at `/run/secrets/owner_password`. Add one entry under `secrets:` (top level and in `hub`) for each other secret file you use. `.env` is optional and passed to `hub` as environment variables.

The image contains the built-in plugins and the external plugins in `plugins/` (for example `./plugins/icloud-photos/index.ts`).

## Run

1. `cp config/groundsnap.example.yaml config/groundsnap.yaml`, then set the Server's `publicUrl` and keep the calendars and feeds you use.
2. `mkdir -p secrets && printf '%s' '<owner password, 12+ characters>' > secrets/owner_password`. The file must be readable by uid 1000 (the image's user): `chmod 644`, or `chown 1000`.
3. `cp .env.example .env`, and fill the variables your YAML refers to with `valueFrom.env`.
4. `docker compose up -d --build`
5. Open <http://localhost:8080/admin>.

With iCloud Photos: set `ICLOUD_USERNAME` in `.env`, then `docker compose --profile photos up -d` ([setup/icloud-photos.md](../setup/icloud-photos.md)).

## Operate

| Task | Command |
|---|---|
| Check the config | `npm run config:check` (needs the secrets available locally) |
| Logs | `docker compose logs -f hub` |
| Update | `git pull && docker compose up -d --build` |
| Restart after a config change | `docker compose restart hub` |
| Back up | `docker compose cp hub:/app/data/hub.sqlite ./hub-backup.sqlite` |
| Stop | `docker compose down` (add `-v` to delete the volumes and all data) |
| Health | `curl -fsS localhost:8080/health` |

The hub listens on `127.0.0.1` only. Expose the main port through a tunnel or a reverse proxy: [setup/README.md](../setup/README.md#2-make-it-reachable-over-https-for-claude-phones-and-push). Never expose the network listener.
