/**
 * Interop check against a running server, using the MCP SDK's own OAuth client
 * (the discovery and PKCE logic MCP clients use). It plays the browser part:
 * opens the consent page, signs in as the owner, approves, and hands the code back.
 *
 *   OWNER_PASSWORD=... npx tsx scripts/oauth-smoke.ts http://localhost:8080
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";

const base = process.argv[2] ?? "http://localhost:8080";
const password = process.env.OWNER_PASSWORD ?? "";
const redirectUrl = "http://localhost:9999/callback";

let clientInfo: OAuthClientInformationMixed | undefined;
let tokens: OAuthTokens | undefined;
let verifier = "";
let code: string | undefined;

const provider: OAuthClientProvider = {
  get redirectUrl() {
    return redirectUrl;
  },
  get clientMetadata() {
    return {
      client_name: "GroundSnap smoke test",
      redirect_uris: [redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: "calendar:read widgets:read",
    };
  },
  clientInformation: () => clientInfo,
  saveClientInformation: (info) => void (clientInfo = info),
  tokens: () => tokens,
  saveTokens: (t) => void (tokens = t),
  saveCodeVerifier: (v) => void (verifier = v),
  codeVerifier: () => verifier,
  // The "browser": open the consent page, sign in, approve, and read the code from the redirect.
  async redirectToAuthorization(url: URL) {
    console.log("1. consent page:", url.pathname, "scope =", url.searchParams.get("scope"), "resource =", url.searchParams.get("resource"));
    const page = await (await fetch(url)).text();
    const requestId = /name="request_id" value="([^"]+)"/.exec(page)?.[1];
    if (!requestId) throw new Error("No consent form on the page");
    const body = new URLSearchParams({ request_id: requestId, password, decision: "approve" });
    body.append("scope", "calendar:read");
    body.append("scope", "widgets:read");
    const res = await fetch(`${base}/consent`, { method: "POST", body, headers: { origin: new URL(base).origin }, redirect: "manual" });
    const location = res.headers.get("location");
    if (!location) throw new Error(`Consent failed with HTTP ${res.status}`);
    code = new URL(location).searchParams.get("code") ?? undefined;
    console.log("2. owner approved, code received:", Boolean(code));
  },
};

const makeTransport = () => new StreamableHTTPClientTransport(new URL("/mcp", base), { authProvider: provider });
const client = new Client({ name: "smoke", version: "0" });

let transport = makeTransport();
try {
  await client.connect(transport);
} catch (err) {
  if (!(err instanceof UnauthorizedError) || !code) throw err;
  await transport.finishAuth(code);
  console.log("3. tokens:", tokens?.token_type, "scope =", tokens?.scope, "expires_in =", tokens?.expires_in);
  transport = makeTransport();
  await client.connect(transport);
}

const { tools } = await client.listTools();
console.log("4. tools:", tools.map((t) => t.name).join(", "));
const next = await client.callTool({ name: "next_event", arguments: {} });
console.log("5. next_event:", (next.content as { text: string }[])[0]?.text.replace(/\s+/g, " ").slice(0, 160));
await client.close();
