/**
 * Caller classification for the /mcp endpoint.
 *
 * `MCP_AUTH_TOKEN` is a comma-separated list of accepted bearer tokens. The
 * endpoint is public, but callers that do not present one of those tokens are
 * "anonymous" and are held to a small daily quota (see `quota.ts`), so that
 * strangers cannot burn the Qdrant and Worker free-tier budgets.
 *
 * This module is pure (no Cloudflare APIs) so it can be unit-tested directly.
 */

/**
 * - `authenticated`: valid bearer token, or no token is configured at all
 *   (open deployment, the historical behaviour).
 * - `anonymous`: tokens are configured and the request carries no
 *   Authorization header; allowed, but quota-limited.
 * - `invalid`: a bearer was sent but matches no configured token. Rejected
 *   with 401 rather than silently downgraded, so a typo in a client
 *   configuration is visible instead of showing up as mysterious 429s.
 */
export type CallerKind = "authenticated" | "anonymous" | "invalid";

/** Splits the secret on commas, trimming blanks and dropping empty entries. */
export function parseTokens(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
}

/** Compares two strings without exiting early on the first differing character. */
function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false; // The length leak is acceptable for random tokens.
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Classifies a request from its Authorization header.
 *
 * @param header Raw `Authorization` header value, or null when absent.
 * @param rawTokens Value of the `MCP_AUTH_TOKEN` secret (comma-separated list).
 */
export function classifyCaller(header: string | null, rawTokens: string | undefined): CallerKind {
  const tokens = parseTokens(rawTokens);
  if (tokens.length === 0) return "authenticated";
  if (header === null || header.trim() === "") return "anonymous";

  // Every token is compared (no early return) so the timing does not reveal which one matched.
  let matched = false;
  for (const token of tokens) {
    if (constantTimeEquals(header, `Bearer ${token}`)) matched = true;
  }
  return matched ? "authenticated" : "invalid";
}

/**
 * Counts the JSON-RPC messages that cost real resources and so consume quota:
 * `initialize` (creates a Durable Object) and `tools/call` (hits Qdrant).
 * Handshake chatter such as `ping`, `tools/list` or notifications is free;
 * otherwise a normal client would spend part of its quota just connecting.
 *
 * @param payload Parsed request body: a single message or a batch.
 */
export function countBillableMessages(payload: unknown): number {
  const messages = Array.isArray(payload) ? payload : [payload];
  let count = 0;
  for (const message of messages) {
    if (typeof message !== "object" || message === null) continue;
    const method = (message as { method?: unknown }).method;
    if (method === "initialize" || method === "tools/call") count++;
  }
  return count;
}
