# Deploying GroundSnap

| Target | Use it for | Files | Guide |
|---|---|---|---|
| Docker Compose | Every install: a home server, a VPS, one server per customer. The reference deployment. | `compose.yaml`, `deploy/compose/compose.yaml` | [compose.md](compose.md) |
| Helm (k3s or any cluster) | Kubernetes, from a single-node k3s server to a company cluster. | `deploy/helm/groundsnap`, `deploy/helm/examples/k3s.yaml` | [kubernetes.md](kubernetes.md) |
| Kind | CI only: the Helm chart's deployment test. | `deploy/ci/helm-values.yaml` | [../development.md](../development.md#continuous-integration) |

All targets run the same image (`deploy/Dockerfile`) and read the same configuration: YAML documents ([configuration.md](../configuration.md)) with secrets referenced from environment variables or files.

The server keeps its state in one SQLite file (`/app/data/hub.sqlite` in the image): run one replica, on one volume.
