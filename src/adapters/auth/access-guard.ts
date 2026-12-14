/**
 * Who is calling? Every HTTP and MCP request goes through an AccessGuard.
 *
 * MVP placeholder: a static bearer token for local development only.
 * It breaks the "no secrets in clients" principle and MUST be replaced by the
 * OAuth 2.1 adapter (MCP authorization spec) before anything is exposed.
 */
import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

export interface Principal {
  clientId: string;
  scopes: string[];
}

export interface AccessGuard {
  authenticate(req: IncomingMessage): Promise<Principal | null>;
}

export class DevTokenGuard implements AccessGuard {
  private readonly token: Buffer;
  constructor(token: string) {
    this.token = Buffer.from(token);
  }

  async authenticate(req: IncomingMessage): Promise<Principal | null> {
    const header = req.headers.authorization ?? "";
    const given = Buffer.from(header.replace(/^Bearer\s+/i, ""));
    if (given.length !== this.token.length || !timingSafeEqual(given, this.token)) return null;
    return { clientId: "dev", scopes: ["calendar:read", "widgets:read"] };
  }
}
