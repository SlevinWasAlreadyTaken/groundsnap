# k3s (single node)

Kustomize files in `deploy/k8s`:

| Path | Contains |
|---|---|
| `base/` | `hub` Deployment (1 replica, `Recreate`, non-root, read-only root filesystem, probes on `/health`), `hub` Service (port 8080), `hub-data` PVC (1 Gi) |
| `components/icloud-photos/` | `icloudpd` Deployment, `icloud-photos` PVC (50 Gi) and `icloudpd-session` PVC, `/photos` mounted read-only in the hub. Single node: both pods share a ReadWriteOnce volume. |
| `overlays/k3s/` | Namespace `groundsnap`, image `ghcr.io/slevinwasalreadytaken/groundsnap:main`, Traefik Ingress, the `icloud-photos` component, `groundsnap-config` ConfigMap from `sources.json` |

The Deployment reads its environment from the Secret `groundsnap-env` and `config/sources.json` from the ConfigMap `groundsnap-config`.

## Install

1. Install k3s on the server: <https://docs.k3s.io/quick-start>. Point `kubectl` at it.
2. Set your domain in `deploy/k8s/overlays/k3s/ingress.yaml` (it has no TLS section: add a certificate with cert-manager, or put a tunnel in front) and the same https address as `PUBLIC_URL` in `.env`. Add `TRUST_PROXY=1` (Traefik is one hop).
3. Copy your configuration into the overlay (gitignored): `cp config/sources.json deploy/k8s/overlays/k3s/sources.json`
4. Create the namespace and the Secret from `.env`:

   ```sh
   kubectl create namespace groundsnap
   kubectl -n groundsnap create secret generic groundsnap-env --from-env-file=.env
   ```

5. The image is in the private GitHub Container Registry. Create a pull secret with a GitHub token that has `read:packages`, and reference it:

   ```sh
   kubectl -n groundsnap create secret docker-registry ghcr --docker-server=ghcr.io \
     --docker-username=<github user> --docker-password=<token>
   kubectl -n groundsnap patch serviceaccount default -p '{"imagePullSecrets":[{"name":"ghcr"}]}'
   ```

6. Apply: `kubectl apply -k deploy/k8s/overlays/k3s`
7. Check: `kubectl -n groundsnap rollout status deployment/hub`, then `curl -fsS https://<your domain>/health`.

Without iCloud Photos, remove the `components` line from `overlays/k3s/kustomization.yaml`.

## iCloud Photos sign-in

icloudpd's sign-in page has no login: reach it only through a port-forward.

```sh
kubectl -n groundsnap port-forward deployment/icloudpd 8081:8080
```

Then open <http://127.0.0.1:8081>, type the Apple ID password and the 2FA code. `ICLOUD_USERNAME` comes from the `groundsnap-env` Secret.

## Operate

| Task | Command |
|---|---|
| Logs | `kubectl -n groundsnap logs deployment/hub -f` |
| Update to the latest `main` image | `kubectl -n groundsnap rollout restart deployment/hub` |
| Change `.env` | recreate the Secret (`kubectl -n groundsnap create secret generic groundsnap-env --from-env-file=.env --dry-run=client -o yaml \| kubectl apply -f -`), then restart |
| Change `sources.json` | copy it into the overlay again, `kubectl apply -k deploy/k8s/overlays/k3s` (a new ConfigMap name restarts the pod) |
| Back up | `kubectl -n groundsnap exec deployment/hub -- cat /data/hub.sqlite > hub-backup.sqlite` |
