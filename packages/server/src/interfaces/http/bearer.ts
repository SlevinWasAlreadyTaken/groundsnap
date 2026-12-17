/**
 * Bearer-token check for the protected API (MCP and widgets), per the MCP authorization spec:
 * - no or bad token: 401 with WWW-Authenticate pointing at the protected resource metadata (RFC 9728),
 *   which is how a client such as Claude discovers where to sign in;
 * - token for another resource: 401 (RFC 8707 audience binding);
 * - missing scope: 403 insufficient_scope.
 */
import type { NextFunction, Request, Response } from "express";
import type { GroundSnapOAuthProvider } from "../../auth/provider.js";
import type { Principal } from "../../auth/principal.js";
import { isScope, type Scope } from "../../auth/scopes.js";

const stripSlash = (s: string) => s.replace(/\/+$/, "");

export function requireToken(provider: GroundSnapOAuthProvider, resourceMetadataUrl: string, scope?: Scope) {
  const challenge = (error?: string, description?: string) => {
    const parts = [`resource_metadata="${resourceMetadataUrl}"`];
    if (error) parts.push(`error="${error}"`);
    if (description) parts.push(`error_description="${description.replace(/"/g, "'")}"`);
    if (scope) parts.push(`scope="${scope}"`);
    return `Bearer ${parts.join(", ")}`;
  };

  return async (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization ?? "";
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
      if (scope && !info.scopes.includes(scope)) {
        res
          .set("WWW-Authenticate", challenge("insufficient_scope", `This needs the ${scope} scope`))
          .status(403)
          .json({ error: "insufficient_scope", scope });
        return;
      }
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
