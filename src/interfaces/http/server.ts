/**
 * HTTP entry point: MCP endpoint + widget REST API, behind the AccessGuard.
 * Plain node:http on purpose; swap for a framework only when routing grows.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { AccessGuard, Principal } from "../../adapters/auth/access-guard.js";
import { buildMcpServer, type McpDeps } from "../mcp/server.js";

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : undefined;
}

export function createHttpServer(deps: McpDeps, guard: AccessGuard): Server {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname === "/health") return sendJson(res, 200, { ok: true });

      const principal = await guard.authenticate(req);
      if (!principal) return sendJson(res, 401, { error: "unauthorized" });

      if (url.pathname === "/mcp") return handleMcp(req, res, deps, principal);

      const widget = url.pathname.match(/^\/widgets(?:\/([^/]+)(\/data)?)?$/);
      if (widget && req.method === "GET") {
        const [, id, data] = widget;
        if (!id) return sendJson(res, 200, deps.widgets.list());
        const provider = deps.widgets.get(id);
        if (!provider) return sendJson(res, 404, { error: "unknown widget" });
        if (!data) return sendJson(res, 200, provider.descriptor);
        await deps.audit.record({ at: deps.clock.now(), clientId: principal.clientId, action: "widget_data", detail: { id } });
        return sendJson(res, 200, await provider.snapshot());
      }

      if (url.pathname === "/audit" && req.method === "GET") {
        return sendJson(res, 200, await deps.audit.recent(100));
      }

      sendJson(res, 404, { error: "not found" });
    } catch (err) {
      console.error(err);
      if (!res.headersSent) sendJson(res, 500, { error: "internal error" });
    }
  });
}

/** Stateless Streamable HTTP: a fresh MCP server per request, bound to the caller's identity. */
async function handleMcp(req: IncomingMessage, res: ServerResponse, deps: McpDeps, principal: Principal) {
  if (req.method !== "POST") return sendJson(res, 405, { error: "method not allowed" });
  const server = buildMcpServer(deps, principal);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, await readJson(req));
}
