/**
 * Worker entry point.
 *
 * Only `/api/*` and `/mcp` reach this code (see `run_worker_first` in
 * wrangler.jsonc); the web page and the STEP files are served by the asset
 * store without invoking the Worker.
 */
import { classifyCaller, countBillableMessages } from "./auth";
import { readInt, type Env } from "./env";
import { SUPPORTED_PROTOCOL_VERSIONS } from "./mcp";
import { modelUrl, previewUrl } from "./models";
import { keepAlive } from "./qdrant";
import { cachedSearchModels } from "./search";
import type { McpSession, SessionReply } from "./session";
import { PublicError } from "./shared/errors";
import type { SearchResult, SizeLimits } from "./shared/types";

// The Durable Object class must be exported from the Worker entry point.
export { McpSession } from "./session";
export { DailyQuota } from "./quota";

const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 20;
const MAX_QUERY_LENGTH = 200;
/** JSON-RPC bodies are tiny; refuse anything big before parsing it. */
const MAX_MCP_BODY_CHARS = 64 * 1024;
/** Matches the period of the rate-limit bindings in wrangler.jsonc. */
const RATE_LIMIT_RETRY_AFTER_SECONDS = "60";
/** Durable Object ids created with newUniqueId() are 64 hexadecimal characters. */
const SESSION_ID_PATTERN = /^[0-9a-f]{64}$/;

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "content-type, authorization, accept, mcp-protocol-version, mcp-session-id",
  // Browser-based MCP clients must be able to read the session id from the initialize response.
  "access-control-expose-headers": "mcp-session-id, retry-after",
  "access-control-max-age": "86400",
};

/** Builds a JSON response with CORS headers (the API is public and read-only). */
function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...CORS_HEADERS, ...extra },
  });
}

/** Origin used in download links: explicit override first, request origin otherwise. */
function baseUrl(env: Env, request: Request): string {
  return (env.PUBLIC_BASE_URL || new URL(request.url).origin).replace(/\/+$/, "");
}

/** Maps an exception to an HTTP error response without leaking internals. */
function errorResponse(error: unknown): Response {
  if (error instanceof PublicError) {
    const retry: Record<string, string> = error.status === 503 ? { "retry-after": "30" } : {};
    return json({ error: error.message }, error.status, retry);
  }
  console.error("Unhandled error", error);
  return json({ error: "Internal error" }, 500);
}

/** Reads the size limits of a search; `null` when one is not a positive number. */
function readSizeLimits(parameters: URLSearchParams): SizeLimits | null {
  const sizes: SizeLimits = {};
  for (const name of ["maxLength", "maxWidth", "maxHeight"] as const) {
    const text = parameters.get(name);
    if (text === null) continue;
    const value = Number(text);
    if (!Number.isFinite(value) || value <= 0) return null;
    sizes[name] = value;
  }
  return sizes;
}

/** GET /api/search?q=...&limit=...&maxLength=...&maxWidth=...&maxHeight=... */
async function handleSearch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (!(await allowed(env.RATE_LIMITER, `api:${clientKey(request)}`))) {
    return json({ error: "Rate limit exceeded" }, 429, { "retry-after": RATE_LIMIT_RETRY_AFTER_SECONDS });
  }
  const url = new URL(request.url);
  const query = (url.searchParams.get("q") ?? "").trim();
  if (query.length === 0 || query.length > MAX_QUERY_LENGTH) {
    return json({ error: `Parameter 'q' is required (max ${MAX_QUERY_LENGTH} characters).` }, 400);
  }
  const requested = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
  const limit = Number.isFinite(requested) ? Math.min(Math.max(requested, 1), MAX_LIMIT) : DEFAULT_LIMIT;
  const sizes = readSizeLimits(url.searchParams);
  if (!sizes) return json({ error: "'maxLength', 'maxWidth' and 'maxHeight' must be positive numbers (millimetres)." }, 400);

  try {
    const hits = await cachedSearchModels(env, ctx, query, limit, sizes);
    const base = baseUrl(env, request);
    const results: SearchResult[] = hits.map((hit) => ({
      ...hit,
      url: modelUrl(base, hit.path),
      ...(hit.size ? { previewUrl: previewUrl(base, hit.path) } : {}),
    }));
    return json({ query, count: results.length, results });
  } catch (error) {
    return errorResponse(error);
  }
}

/** Identifies the caller for rate limiting. Cloudflare always sets this header on the edge. */
function clientKey(request: Request): string {
  return request.headers.get("cf-connecting-ip") ?? "unknown";
}

/**
 * Asks a Rate Limiting binding whether `key` may proceed.
 *
 * Fails open: if the binding is absent or throws, the request is allowed,
 * because an outage of the limiter must not take the service down. The binding
 * counts per Cloudflare location and is eventually consistent, so it is an
 * abuse brake, not an exact quota.
 */
async function allowed(limiter: RateLimit | undefined, key: string): Promise<boolean> {
  if (!limiter) return true;
  try {
    return (await limiter.limit({ key })).success;
  } catch (error) {
    console.error("Rate limiter failure, allowing the request", error);
    return true;
  }
}

/** Hex SHA-256 prefix of the IP: enough to tell callers apart without storing addresses. */
async function hashedClientKey(ip: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
  return [...new Uint8Array(digest).slice(0, 8)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Charges the anonymous daily quota for the billable messages of a request.
 *
 * Fails open like `allowed`: a quota outage must not take the service down.
 *
 * @returns A 429 response when the quota is exhausted, otherwise null.
 */
async function enforceAnonymousQuota(env: Env, ip: string, payload: unknown): Promise<Response | null> {
  const cost = countBillableMessages(payload);
  if (cost === 0 || !env.ANON_QUOTA) return null;
  const callerLimit = readInt(env.MCP_ANON_DAILY_LIMIT, 100, 0, 1_000_000);
  const globalLimit = readInt(env.MCP_ANON_GLOBAL_DAILY_LIMIT, 1000, 0, 10_000_000);
  try {
    const reply = await env.ANON_QUOTA.get(env.ANON_QUOTA.idFromName("anonymous")).consume(
      await hashedClientKey(ip),
      cost,
      callerLimit,
      globalLimit,
    );
    if (reply.ok) return null;
    const message =
      reply.scope === "caller"
        ? "Anonymous daily quota exceeded; send a valid Authorization: Bearer token for unlimited use"
        : "Anonymous daily quota exhausted for all users; send a valid Authorization: Bearer token";
    return rpcError(429, -32000, message, { "retry-after": String(reply.retryAfterSeconds) });
  } catch (error) {
    console.error("Anonymous quota failure, allowing the request", error);
    return null;
  }
}

/** JSON-RPC style error body for the MCP endpoint. */
function rpcError(status: number, code: number, message: string, extra: Record<string, string> = {}): Response {
  return json({ jsonrpc: "2.0", id: null, error: { code, message } }, status, extra);
}

function isInitializeRequest(message: unknown): boolean {
  return typeof message === "object" && message !== null && (message as { method?: unknown }).method === "initialize";
}

/** Resolves a session id to its Durable Object, or `null` when it is malformed or foreign. */
function sessionStub(env: Env, sessionId: string): DurableObjectStub<McpSession> | null {
  if (!SESSION_ID_PATTERN.test(sessionId)) return null;
  try {
    return env.MCP_SESSIONS.get(env.MCP_SESSIONS.idFromString(sessionId));
  } catch {
    return null;
  }
}

/** Translates the Durable Object's tagged reply into an HTTP response. */
function replyToHttp(reply: SessionReply, extra: Record<string, string> = {}): Response {
  switch (reply.kind) {
    case "ok":
      return new Response(reply.json, {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8", ...CORS_HEADERS, ...extra },
      });
    case "accepted":
      return new Response(null, { status: 202, headers: { ...CORS_HEADERS, ...extra } });
    case "gone":
      // Per the MCP spec, 404 tells the client to start a new session with a fresh initialize.
      return rpcError(404, -32001, "Session not found or expired; send a new initialize request.");
    case "bad-request":
      return rpcError(400, -32700, reply.message);
  }
}

/**
 * `/mcp`: Streamable HTTP transport with server-side sessions.
 *
 *  - `POST` without `Mcp-Session-Id` must be an `initialize` request: it creates
 *    a Durable Object and returns the new id in the `Mcp-Session-Id` header.
 *  - `POST` with the header goes to that session's Durable Object.
 *  - `DELETE` ends the session. `GET` (server-initiated SSE stream) is not
 *    offered: an open stream would keep the Durable Object awake and burn the
 *    Free plan's compute allowance. The spec lets servers answer 405.
 */
async function handleMcp(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST" && request.method !== "DELETE") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { allow: "POST, DELETE, OPTIONS", ...CORS_HEADERS },
    });
  }
  const caller = classifyCaller(request.headers.get("authorization"), env.MCP_AUTH_TOKEN);
  if (caller === "invalid") {
    return rpcError(401, -32001, "Unauthorized", { "www-authenticate": 'Bearer realm="eda-3d-mcp"' });
  }

  const ip = clientKey(request);
  if (!(await allowed(env.RATE_LIMITER, `mcp:${ip}`))) {
    return rpcError(429, -32000, "Rate limit exceeded", { "retry-after": RATE_LIMIT_RETRY_AFTER_SECONDS });
  }

  const sessionId = request.headers.get("mcp-session-id");
  const base = baseUrl(env, request);

  if (request.method === "DELETE") {
    if (!sessionId) return rpcError(400, -32600, "Missing Mcp-Session-Id header");
    const stub = sessionStub(env, sessionId);
    if (!stub) return replyToHttp({ kind: "gone" });
    await stub.close();
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const text = await request.text();
  if (text.length > MAX_MCP_BODY_CHARS) return rpcError(413, -32600, "Request body too large");
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return rpcError(400, -32700, "Parse error");
  }

  // The client announces the revision it speaks on every request after initialize.
  const announced = request.headers.get("mcp-protocol-version");
  if (announced && !(SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(announced)) {
    return rpcError(400, -32600, `Unsupported MCP-Protocol-Version: ${announced.slice(0, 40)}`);
  }

  if (caller === "anonymous") {
    const refused = await enforceAnonymousQuota(env, ip, payload);
    if (refused) return refused;
  }

  if (isInitializeRequest(payload)) {
    // Session creation is the expensive operation (new Durable Object), so it has its own, tighter limit.
    if (!(await allowed(env.INIT_LIMITER, `init:${ip}`))) {
      return rpcError(429, -32000, "Too many new sessions", { "retry-after": RATE_LIMIT_RETRY_AFTER_SECONDS });
    }
    const id = env.MCP_SESSIONS.newUniqueId();
    const reply = await env.MCP_SESSIONS.get(id).open(base, text);
    return replyToHttp(reply, { "mcp-session-id": id.toString() });
  }
  if (Array.isArray(payload) && payload.some(isInitializeRequest)) {
    return rpcError(400, -32600, "The initialize request must not be part of a batch");
  }

  if (!sessionId) return rpcError(400, -32600, "Missing Mcp-Session-Id header");
  const stub = sessionStub(env, sessionId);
  if (!stub) return replyToHttp({ kind: "gone" });
  return replyToHttp(await stub.call(base, text));
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
    if (pathname === "/api/search" && request.method === "GET") return handleSearch(request, env, ctx);
    if (pathname === "/api/health") return json({ status: "ok" });
    if (pathname === "/mcp") return handleMcp(request, env);
    if (pathname.startsWith("/api/")) return json({ error: "Not found" }, 404);

    // Defensive fallback: anything else belongs to the static asset store.
    return env.ASSETS.fetch(request);
  },

  /** Cron trigger: keep the free Qdrant cluster from being suspended. */
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(keepAlive(env));
  },
} satisfies ExportedHandler<Env>;

