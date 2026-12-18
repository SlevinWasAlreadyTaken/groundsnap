/**
 * Tailscale: Tailscale Serve forwards https://<machine>.<tailnet>.ts.net to the network listener and
 * sets Tailscale-User-Login to the caller's login, removing any copy the caller sent. It sets no
 * login for tagged devices or Funnel (public) traffic: those callers need a token.
 */
import type { IncomingMessage } from "node:http";
import type { NetworkIdentity } from "../../auth/network-identity.js";

export const TAILSCALE_LOGIN_HEADER = "tailscale-user-login";

export function normalizeTailscaleLogin(login: string): string | undefined {
  const value = login.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+$/.test(value) && value.length <= 200 ? value : undefined;
}

export class TailscaleIdentity implements NetworkIdentity {
  readonly kind = "tailscale";
  readonly label = "Tailscale";
  readonly idLabel = "Tailscale login";

  normalizeId(id: string) {
    return normalizeTailscaleLogin(id);
  }

  identify(req: IncomingMessage): string | undefined {
    const login = req.headers[TAILSCALE_LOGIN_HEADER];
    return typeof login === "string" ? normalizeTailscaleLogin(login) : undefined;
  }
}
