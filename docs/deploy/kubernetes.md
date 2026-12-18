# Kubernetes (Helm)

Chart: `deploy/helm/groundsnap`. Example values for a single-node k3s server: `deploy/helm/examples/k3s.yaml`.

| Resource | When | Contents |
|---|---|---|
| Deployment `<release>` | always | 1 replica, `Recreate`, non-root (uid 1000), read-only root filesystem, probes on `/health` |
| ConfigMap `<release>-config` | always | `values.config` rendered as one multi-document `groundsnap.yaml`, mounted at `/config`. A change restarts the pod. The chart fails unless there is exactly one `Server`. |
| PersistentVolumeClaim `<release>-data` | always | `/app/data` (SQLite), `persistence.size` |
| Service `<release>` | always | port `service.port` → the Server's `spec.port` |
| Service `<release>-network` | when the Server has `spec.network` | ClusterIP only, for the network listener. Never route an Ingress to it. |
| Ingress `<release>` | `ingress.enabled` | host, class (`traefik` on k3s), TLS |
| icloudpd Deployment and PVCs | `icloudpd.enabled` | photos mounted read-only at `/photos` in the hub. Single node only. |

## Values

| Key | Default | Meaning |
|---|---|---|
| `config` | one minimal Server | The GroundSnap configuration documents ([configuration.md](../configuration.md)). |
| `secrets.mountSecret` | `groundsnap-secrets` | Secret mounted at `/run/secrets/groundsnap/<key>`: refer to keys with `valueFrom.file`. |
| `secrets.envFromSecret` | empty | Secret whose keys become environment variables: refer to them with `valueFrom.env`. |
| `image.repository`, `image.tag` | `ghcr.io/slevinwasalreadytaken/groundsnap`, `main` | |
| `imagePullSecrets` | `[]` | The registry is private: `[{ name: ghcr }]`. |
| `ingress.*` | off | |
| `icloudpd.enabled`, `icloudpd.usernameKey` | off, `icloud_username` | The Apple ID is read from that key of `secrets.mountSecret`. |

The Secret is yours to create, by hand or with External Secrets, Sealed Secrets or any tool that writes a Secret; the chart only mounts it.

## Install on k3s

1. Install k3s: <https://docs.k3s.io/quick-start>. Point `kubectl` and `helm` at it.
2. Copy `deploy/helm/examples/k3s.yaml` to a values file of your own, outside the repository, and set the host, `publicUrl` and your calendars and feeds. The example's Ingress expects a TLS Secret `groundsnap-tls` (cert-manager, or your own certificate).
3. Create the namespace, the pull secret for the private registry (a GitHub token with `read:packages`) and the secrets:

   ```sh
   kubectl create namespace groundsnap
   kubectl -n groundsnap create secret docker-registry ghcr --docker-server=ghcr.io \
     --docker-username=<github user> --docker-password=<token>
   kubectl -n groundsnap create secret generic groundsnap-secrets \
     --from-file=owner_password=./secrets/owner_password \
     --from-literal=proton_ics_url='https://calendar.proton.me/...' \
     --from-literal=icloud_username='you@icloud.com'
   ```

4. `helm upgrade --install groundsnap deploy/helm/groundsnap -n groundsnap -f <your values file>`
5. Check: `kubectl -n groundsnap rollout status deployment/groundsnap`, then `curl -fsS https://<host>/health`.

## iCloud Photos sign-in

icloudpd's sign-in page has no login: reach it only through a port-forward, then type the Apple ID password and the 2FA code at <http://127.0.0.1:8081>.

```sh
kubectl -n groundsnap port-forward deployment/groundsnap-icloudpd 8081:8080
```

## Operate

| Task | Command |
|---|---|
| Logs | `kubectl -n groundsnap logs deployment/groundsnap -f` |
| Change the config | edit your values file, `helm upgrade ...` (the pod restarts) |
| Update to the latest `main` image | `kubectl -n groundsnap rollout restart deployment/groundsnap` |
| Change a secret | update the Secret, then `kubectl -n groundsnap rollout restart deployment/groundsnap` |
| Back up | `kubectl -n groundsnap exec deployment/groundsnap -- cat /app/data/hub.sqlite > hub-backup.sqlite` |
