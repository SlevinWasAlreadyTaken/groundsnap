# Prometheus Alertmanager

Alerts firing now, for widgets, screens and AI agents (scope `ops:read`). Use push, pull, or both.

## Push (alerts within seconds)

1. Make a secret: `openssl rand -hex 32`. Put it in GroundSnap's `.env` as `ALERTMANAGER_WEBHOOK_SECRET`, and in a file Alertmanager can read, e.g. `/etc/alertmanager/groundsnap-secret`.
2. In `config/groundsnap.yaml`, add:

   ```yaml
   ---
   apiVersion: groundsnap.dev/v1alpha1
   kind: Feed
   metadata:
     name: prod
   spec:
     label: Production
     plugin: alertmanager
     webhookSecret: { valueFrom: { env: ALERTMANAGER_WEBHOOK_SECRET } }
   ```

3. In `alertmanager.yml`, add a receiver and route alerts to it (`continue: true` keeps your existing routes):

   ```yaml
   route:
     routes:
       - receiver: groundsnap
         continue: true
   receivers:
     - name: groundsnap
       webhook_configs:
         - url: https://home.example.net/hooks/prod
           send_resolved: true
           http_config:
             authorization:
               type: Bearer
               credentials_file: /etc/alertmanager/groundsnap-secret
   ```

4. Reload Alertmanager (`curl -X POST http://alertmanager:9093/-/reload`).

**Done when** the next alert appears in `/widgets/alerts-now/data` and **Recent calls** has a `webhook` line. A `webhook_rejected` line means the secret differs between the two sides.

The webhook address is shown on `/admin` next to the feed. Alertmanager must be able to reach it: same network, or through your tunnel.

## Pull (works through firewalls)

Add `"url": "http://alertmanager:9093"` to `options`. GroundSnap reads `GET /api/v2/alerts` every 5 minutes. With push on as well, the pull corrects anything a push missed.

- `token`: a Bearer token, if Alertmanager sits behind an authenticating proxy.
- `includeSuppressed: true`: also show silenced and inhibited alerts.

**Done when** the `prod` row on `/admin` shows a last sync time and *ok*.

Reference: Alertmanager's webhook receiver, <https://prometheus.io/docs/alerting/latest/configuration/#webhook_config>
