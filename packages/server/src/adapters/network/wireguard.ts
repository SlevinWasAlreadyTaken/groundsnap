/**
 * WireGuard: each peer has its own key and its own tunnel address, and WireGuard only accepts
 * packets from a peer with the source addresses in its AllowedIPs. So the tunnel address of a
 * request names the peer. Peers are listed in the config with a name and their address.
 *
 * Widgets need https, so a TLS proxy (Caddy, nginx) listening on the WireGuard interface sits in
 * front of the network listener. With `clientAddress: forwarded` (default), the caller's address is
 * the last X-Forwarded-For entry, the one the proxy appended. With `clientAddress: socket`, it is the
 * connection's own address (GroundSnap listening directly on the WireGuard interface, no proxy).
 */
import type { IncomingMessage } from "node:http";
import type { NetworkIdentity } from "../../auth/network-identity.js";

export interface WireGuardPeer {
  name: string;
  address: string;
}

export interface WireGuardOptions {
  peers: WireGuardPeer[];
  clientAddress?: "forwarded" | "socket";
}

/** "::ffff:10.8.0.2" → "10.8.0.2"; IPv6 lowercased; brackets and zone ids removed. */
export function normalizeAddress(address: string): string {
  let a = address.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const zone = a.indexOf("%");
  if (zone >= 0) a = a.slice(0, zone);
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  return mapped ? mapped[1]! : a;
}

export class WireGuardIdentity implements NetworkIdentity {
  readonly kind = "wireguard";
  readonly label = "WireGuard";
  readonly idLabel = "WireGuard peer";
  readonly knownIds: readonly string[];
  private readonly byAddress: Map<string, string>;
  private readonly mode: "forwarded" | "socket";

  constructor(options: WireGuardOptions) {
    this.mode = options.clientAddress ?? "forwarded";
    this.byAddress = new Map();
    for (const p of options.peers) {
      const address = normalizeAddress(p.address);
      if (this.byAddress.has(address)) throw new Error(`Two WireGuard peers use the address ${address}`);
      this.byAddress.set(address, p.name);
    }
    this.knownIds = options.peers.map((p) => p.name);
  }

  normalizeId(id: string) {
    const value = id.trim();
    return this.knownIds.includes(value) ? value : undefined;
  }

  identify(req: IncomingMessage): string | undefined {
    let address: string | undefined;
    if (this.mode === "socket") {
      address = req.socket.remoteAddress;
    } else {
      const header = req.headers["x-forwarded-for"];
      const value = Array.isArray(header) ? header.join(",") : header;
      address = value?.split(",").map((s) => s.trim()).filter(Boolean).at(-1);
    }
    return address ? this.byAddress.get(normalizeAddress(address)) : undefined;
  }
}
