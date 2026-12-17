# Tailscale: private access, devices identified without a token

GroundSnap stays off the public internet. Your phone and the server join the same Tailscale network (tailnet). Tailscale Serve gives the server an https address on the tailnet and tells GroundSnap which Tailscale user is calling. You allow that user on the admin page, with scopes, and revoke it there.

This is how a widget that cannot hold a secret (a Claude iPhone widget) reads GroundSnap.

## How it works

- GroundSnap opens a second listener, `TAILNET_PORT` (8090), next to the main one (8080).
- `tailscale serve` on the server forwards `https://<machine>.<tailnet>.ts.net` to `127.0.0.1:8090`. It adds `Tailscale-User-Login` (the caller's login) and removes any copy the caller sent.
- On port 8090 only, a request without a token is identified by that header. If the owner allowed the login, it gets the scopes of that grant. On port 8080 the header is ignored.
- Each call is in the audit log under the grant's name. Tokens (OAuth, device) still work on both ports.

Tailscale does not set the header for tagged devices or for Funnel (public) traffic: those requests need a token.

## Set up

1. Install Tailscale on the server and on your iPhone, signed in to the same account: <https://tailscale.com/download>. Turn on HTTPS certificates for your tailnet: <https://tailscale.com/kb/1153/enabling-https>.
2. In `.env`: `TAILNET_PORT=8090`, and `PUBLIC_URL=https://<machine>.<tailnet>.ts.net` (the server's name in the Tailscale admin console). Image links in widget data use `PUBLIC_URL`.
3. Restart: `docker compose up -d` (Compose publishes 8090 on `127.0.0.1` only).
4. On the server: `tailscale serve --bg http://127.0.0.1:8090`. Check with `tailscale serve status`.
5. Open `https://<machine>.<tailnet>.ts.net/admin` from a device on the tailnet, sign in, and under **Devices** → **Allow a Tailscale user**: a name, your Tailscale login (shown in the Tailscale app, e.g. `you@example.com` or `you@github`), and the scopes (`widgets:read`, `media:read` for photos).

**Done when**, from your iPhone with Tailscale on, `https://<machine>.<tailnet>.ts.net/widgets/photos-on-this-day/data` answers JSON, the call appears in **Recent calls** under the name you chose, and the same URL with Tailscale off does not load.

## Rules

- Point nothing but `tailscale serve` at `TAILNET_PORT`. A tunnel or proxy there (Cloudflare Tunnel, Funnel, nginx) would let anyone send the header.
- Never publish `TAILNET_PORT` beyond `127.0.0.1`.
- Use `tailscale serve`, not `tailscale funnel`, for this port.
- Revoke a grant under **Devices**; it stops working at the next request.

## Claude (MCP) and outside services

Claude's connector and services that push (Google, Alertmanager) call from the internet, not from your tailnet. To use them, expose the main port (8080) through Tailscale Funnel or Cloudflare Tunnel ([README.md](README.md#2-make-it-reachable-over-https-for-claude-phones-and-push)); they use OAuth tokens and webhook secrets there.

## On k3s

The k3s overlay does not include the tailnet listener. Run `tailscale serve` on the node towards a Service port that only the node can reach, or use the Tailscale Kubernetes operator: not provided yet.
