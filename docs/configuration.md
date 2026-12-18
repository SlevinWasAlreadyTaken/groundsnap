# Configuration

GroundSnap is configured with YAML documents shaped like Kubernetes objects: `apiVersion`, `kind`, `metadata.name`, `spec`. They are read once at start-up. There are no custom resources and no controller: the same files run under Docker Compose and, through the Helm chart, under Kubernetes.

## Where it is read

`GROUNDSNAP_CONFIG` names a file or a directory (default `config/groundsnap.yaml`; in the image, `/config`). A directory is read in name order, every `*.yaml` and `*.yml` file. A file can hold several documents separated by `---`.

| Deployment | Where the config comes from |
|---|---|
| `npm run dev` | `config/groundsnap.yaml` |
| Docker Compose | `config/groundsnap.yaml`, mounted at `/config/groundsnap.yaml` |
| Helm | `config:` in the values, written to a ConfigMap mounted at `/config` |

Start from [`config/groundsnap.example.yaml`](../config/groundsnap.example.yaml). Editors with the YAML language server validate it against [`config/groundsnap.schema.json`](../config/groundsnap.schema.json) (generated: `npm run config:schema`).

Check a configuration without starting the server, secrets included: `npm run config:check -- <file or directory>`.

## Kinds

All objects use `apiVersion: groundsnap.dev/v1alpha1`. Names are lowercase letters, digits and dashes; calendars and feeds share one namespace, because their names appear in URLs (`/hooks/<name>`, `/plugins/<name>`).

### Server (exactly one)

| Field | Default | Meaning |
|---|---|---|
| `publicUrl` | required | Origin clients use, e.g. `https://home.example.net`. https unless localhost. |
| `port` | `8080` | Main listener. |
| `trustProxy` | off | Express "trust proxy": `loopback`, a hop count, or `true`. |
| `database.path` | `data/hub.sqlite` | SQLite file, relative to the working directory (`/app` in the image). |
| `calendarSyncMinutes` | `15` | How often calendars are pulled. |
| `owner.password` | required | Secret reference, 12+ characters. |
| `plugins` | `[]` | External plugin modules, by path or package name. |
| `network.listener.port` | off | Network listener ([setup/network-access.md](setup/network-access.md)). |
| `network.identity` | | Exactly one of `tailscale: {}` or `wireguard: { clientAddress, peers: [{ name, address }] }`. |

### Calendar

An iCal link, or a calendar plugin:

```yaml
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

With a plugin: `plugin`, `options`, and optionally `webhookSecret`, as for a Feed (no `refreshMinutes`).

### Feed

| Field | Meaning |
|---|---|
| `label`, `color` | Shown on the admin page and in widgets. |
| `plugin` | Plugin id: `youtube`, `anilist`, `spotify`, `alertmanager`, `icloud-photos`, or an external plugin's id. |
| `options` | The plugin's options, validated by the plugin. A secret reference can stand wherever a string goes. |
| `refreshMinutes` | Overrides the plugin's interval. |
| `webhookSecret` | Secret reference; turns on `POST /hooks/<name>`. |

## Secrets

Secrets are never written in the YAML. Fields that hold secrets (`owner.password`, `ics.url`, `webhookSecret`) accept only a reference, and plugin options accept one anywhere:

```yaml
{ valueFrom: { env: GOOGLE_CLIENT_SECRET } }               # an environment variable
{ valueFrom: { file: /run/secrets/google_client_secret } }  # a file; a final newline is ignored
```

| Deployment | env | file |
|---|---|---|
| Docker Compose | `.env` (optional) | `secrets/<name>` declared under `secrets:` in `deploy/compose/compose.yaml`, mounted at `/run/secrets/<name>` |
| Helm | `secrets.envFromSecret` | `secrets.mountSecret`, each key mounted at `/run/secrets/groundsnap/<key>` |

Files are the preferred form: environment variables show in `docker inspect` and in crash reports. Under Kubernetes the Secret can come from any tool that writes one (External Secrets, Sealed Secrets); the YAML does not change.

Errors name the object and the reference, never a value: `Calendar/proton spec.ics.url: environment variable PROTON_ICS_URL is not set`.
