/**
 * Network identity: who is calling, as told by the private network itself rather than by a token.
 * Used only on the network listener (spec.network.listener.port), which only the private network's
 * front (Tailscale Serve, or the TLS proxy on the WireGuard interface) may reach.
 *
 * An adapter turns a request into a device id ("iphone", "you@example.com"), or undefined when the
 * network does not vouch for the caller. The owner allows ids on the admin page, with scopes; the
 * grant is stored as "<adapter kind>:<id>", so switching adapters never reuses a grant.
 */
import type { IncomingMessage } from "node:http";

export interface NetworkIdentity {
  /** "tailscale" or "wireguard". */
  readonly kind: string;
  /** Shown on the admin page. */
  readonly label: string;
  /** What the owner types or picks to allow a device: a Tailscale login, a WireGuard peer name. */
  readonly idLabel: string;
  /** Known ids the owner can pick from, when the adapter has a fixed list (WireGuard peers). */
  readonly knownIds?: readonly string[];
  /** Normalizes an id typed by the owner, or undefined if it is not valid for this adapter. */
  normalizeId(id: string): string | undefined;
  /** The caller's id, or undefined if the network does not identify it. */
  identify(req: IncomingMessage): string | undefined;
}

export const grantSubject = (identity: NetworkIdentity, id: string) => `${identity.kind}:${id}`;
