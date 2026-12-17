# Deploying GroundSnap

| Target | Use it for | Files | Guide |
|---|---|---|---|
| Docker Compose | Every install: a home server, a VPS, one server per customer. The reference deployment. | `deploy/compose/compose.yaml`, `compose.yaml` | [compose.md](compose.md) |
| k3s | A single-node Kubernetes server. | `deploy/k8s/base`, `deploy/k8s/overlays/k3s` | [k3s.md](k3s.md) |
| Kind | CI only: the Kubernetes deployment test. | `deploy/k8s/overlays/kind` | [../development.md](../development.md#continuous-integration) |

All targets run the same image, built from `deploy/Dockerfile`, and read the same configuration: environment variables (`.env`, see `.env.example`) and `config/sources.json`.

The server keeps its state in one SQLite file (`/data/hub.sqlite`): run one replica, on one volume.
