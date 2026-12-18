# Network access: devices identified by your private network, without a token

GroundSnap stays off the public internet. Your phone and the server share a private network, and GroundSnap asks that network who is calling. You allow each device on the admin page, with scopes, and revoke it there. This is how a widget that cannot hold a secret (a Claude iPhone widget) reads GroundSnap.

Two adapters, chosen in the Server configuration:

| Adapter | Identifies a device by | Front of the network listener | Device list |
|---|---|---|---|
| `tailscale` | its Tailscale login | `tailscale serve` (https on `*.ts.net`) | any login you allow |
| `wireguard` | its tunnel address (one per peer) | a TLS proxy (Caddy) on the WireGuard interface | the peers listed in the config |

## How it works

- `spec.network.listener.port` (8090) opens a second listener next to the main one (8080). Only the network's front may reach it: Compose publishes it on `127.0.0.1` only, the Helm chart in a separate ClusterIP Service.
- On that listener, a request without a token is identified by the adapter. If the owner allowed the device, it gets the scopes of that grant. On the main listener the network's headers are ignored.
- Grants are stored as `<adapter>:<device>`: switching adapters never reuses a grant.
- Every call is in the audit log under the grant's name. Tokens (OAuth, device) work on both listeners.

## Tailscale

Tailscale Serve sets `Tailscale-User-Login` to the caller's login and removes any copy the caller sent. It sets no login for tagged devices or Funnel (public) traffic: those need a token.

1. Install Tailscale on the server and on your iPhone, signed in to the same account: <https://tailscale.com/download>. Turn on HTTPS certificates: <https://tailscale.com/kb/1153/enabling-https>.
2. In the Server object:

   ```yaml
   spec:
     publicUrl: https://<machine>.<tailnet>.ts.net
     network:
       listener: { port: 8090 }
       identity:
         tailscale: {}
   ```

3. Restart, then on the server: `tailscale serve --bg http://127.0.0.1:8090`. Check with `tailscale serve status`.
4. Open `https://<machine>.<tailnet>.ts.net/admin`, sign in, and under **Devices** → **Allow a Tailscale device**: a name, your Tailscale login (shown in the Tailscale app, e.g. `you@example.com`), the scopes (`widgets:read`, and `media:read` for photos).

## WireGuard

WireGuard accepts a packet from a peer only with the source addresses in that peer's `AllowedIPs`, so the tunnel address names the peer. Widgets need https with a certificate the iPhone trusts, so a TLS proxy listens on the WireGuard interface and forwards to the network listener, adding the caller's address to `X-Forwarded-For`.

1. Set up WireGuard on the server (interface `wg0`, e.g. `10.8.0.1/24`) and one peer per device, each with its own key and a single address (`AllowedIPs = 10.8.0.2/32` for the iPhone): <https://www.wireguard.com/quickstart/>. Install the WireGuard app on the iPhone and import its config.
2. Give the server a DNS name that resolves to its tunnel address (e.g. `gs.home.example.com` → `10.8.0.1`) and a certificate for it. The name is not reachable from the internet, so use a DNS challenge (Caddy with your DNS provider's module, or `certbot --preferred-challenges dns`).
3. Run Caddy on the server, listening on the tunnel address only:

   ```
   gs.home.example.com {
       bind 10.8.0.1
       tls { dns <your provider> ... }
       reverse_proxy 127.0.0.1:8090
   }
   ```

   Caddy appends the caller's address to `X-Forwarded-For`; GroundSnap reads the last entry.
4. In the Server object, list the peers:

   ```yaml
   spec:
     publicUrl: https://gs.home.example.com
     network:
       listener: { port: 8090 }
       identity:
         wireguard:
           clientAddress: forwarded      # socket: GroundSnap listens on wg0 itself, no proxy
           peers:
             - { name: iphone, address: 10.8.0.2 }
             - { name: laptop, address: 10.8.0.3 }
   ```

5. Restart, open `https://gs.home.example.com/admin` from a device on the tunnel, sign in, and under **Devices** → **Allow a WireGuard device**: a name, the peer (picked from the list), the scopes.

Under Docker Compose, the published port forwards connections from the Docker gateway, so keep `clientAddress: forwarded` and the proxy on the host.

## Check

**Done when**, from your iPhone with the VPN on, `<publicUrl>/widgets/photos-on-this-day/data` answers JSON, the call appears in **Recent calls** under the name you chose, and the same URL with the VPN off does not load.

## Rules

- Point nothing but the network's front at the network listener. Another proxy or tunnel there (Funnel, Cloudflare Tunnel) would let anyone claim an identity.
- Never publish the network listener beyond `127.0.0.1`, and never route an Ingress to it.
- A WireGuard peer is as trusted as its key: if a device is lost, remove its peer from the server's WireGuard config and revoke its grant.

## Claude (MCP) and outside services

Claude's connector and services that push (Google, Alertmanager) call from the internet, not from your private network. To use them, expose the main port (8080) through a tunnel ([README.md](README.md#2-make-it-reachable-over-https-for-claude-phones-and-push)); they use OAuth tokens and webhook secrets there.
