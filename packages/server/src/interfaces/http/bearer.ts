/**
 * Access check for the protected API (MCP, widgets, plugin data routes), per the MCP authorization spec:
 * - no or bad token: 401 with WWW-Authenticate pointing at the protected resource metadata (RFC 9728),
 *   which is how a client such as Claude discovers where to sign in;
 * - token for another resource: 401 (RFC 8707 audience binding);
 * - missing scope: 403 insufficient_scope.
 *
 * A caller proves who it is in one of two ways:
 * - a bearer token (OAuth access token or device token), on any listener;
 * - its Tailscale identity, only on the tailnet listener (TAILNET_PORT). There, Tailscale Serve is the
 *   only caller: it sets Tailscale-User-Login for the device's user and strips any copy sent by the
 *   client. The owner allows each login on the admin page; the header is ignored everywhere else.
 */
import type { IncomingMessage } from "node:http";
import type { NextFunction, Request, Response } from "express";
import type { GroundSnapOAuthProvider } from "../../auth/provider.js";
import type { Principal } from "../../auth/principal.js";
import { isScope, type Scope } from "../../auth/scopes.js";

const stripSlash = (s: string) => s.replace(/\/+$/, "");

const tailnetRequests = new WeakSet<IncomingMessage>();

/** Marks a request as received on the tailnet listener. Only the tailnet server calls this. */
export function markTailnet(req: IncomingMessage): void {
  tailnetRequests.add(req);
}

export const isTailnetRequest = (req: IncomingMessage): boolean => tailnetRequests.has(req);

export const TAILSCALE_LOGIN_HEADER = "tailscale-user-login";

/**
 * Requires a caller with at least one of `scopes` (or any authenticated caller when none is given).
 * Sets res.locals.principal.
 */
export function requireToken(provider: GroundSnapOAuthProvider, resourceMetadataUrl: string, scopes?: Scope | Scope[]) {
  const wanted = scopes === undefined ? [] : Array.isArray(scopes) ? scopes : [scopes];
  const challenge = (error?: string, description?: string) => {
    const parts = [`resource_metadata="${resourceMetadataUrl}"`];
    if (error) parts.push(`error="${error}"`);
    if (description) parts.push(`error_description="${description.replace(/"/g, "'")}"`);
    if (wanted.length) parts.push(`scope="${wanted.join(" ")}"`);
    return `Bearer ${parts.join(", ")}`;
  };
  const allowed = (granted: readonly string[]) => wanted.length === 0 || wanted.some((s) => granted.includes(s));
  const insufficient = (res: Response) =>
    res
      .set("WWW-Authenticate", challenge("insufficient_scope", `This needs the ${wanted.join(" or ")} scope`))
      .status(403)
      .json({ error: "insufficient_scope", scope: wanted.join(" ") });

  return async (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization ?? "";
    const tailnetLogin = req.headers[TAILSCALE_LOGIN_HEADER];

    if (!header && isTailnetRequest(req) && typeof tailnetLogin === "string") {
      const grant = await provider.verifyTailnetLogin(tailnetLogin);
      if (!grant) {
        res.set("WWW-Authenticate", challenge("invalid_token", "This Tailscale user is not allowed")).status(401).json({ error: "invalid_token", error_description: "This Tailscale user is not allowed" });
        return;
      }
      if (!allowed(grant.scopes)) return void insufficient(res);
      const principal: Principal = { clientId: grant.clientId, scopes: grant.scopes.filter(isScope), ...(grant.label ? { label: grant.label } : {}) };
      res.locals.principal = principal;
      return next();
    }

    const match = /^Bearer\s+(\S+)$/i.exec(header);
    if (!match) {
      res.set("WWW-Authenticate", challenge()).status(401).json({ error: "invalid_token", error_description: "Missing bearer token" });
      return;
    }
    try {
      const info = await provider.verifyAccessToken(match[1]!);
      if (!info.resource || stripSlash(info.resource.href) !== stripSlash(provider.resource)) {
        throw new Error("Token was issued for another resource");
      }
      if (!allowed(info.scopes)) return void insufficient(res);
      const label = info.extra?.label;
      const principal: Principal = {
        clientId: info.clientId,
        scopes: info.scopes.filter(isScope),
        ...(typeof label === "string" ? { label } : {}),
      };
      res.locals.principal = principal;
      next();
    } catch (err) {
      const description = err instanceof Error ? err.message : "Invalid token";
      res.set("WWW-Authenticate", challenge("invalid_token", description)).status(401).json({ error: "invalid_token", error_description: description });
    }
  };
}
