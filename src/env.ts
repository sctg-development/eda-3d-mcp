/**
 * Bindings and configuration visible to the Worker and to the session Durable Object.
 *
 * Non-secret values come from `vars` in wrangler.jsonc; secrets are set with
 * `wrangler secret put` (or `.dev.vars` during local development).
 */
import type { DailyQuota } from "./quota";
import type { McpSession } from "./session";

export interface Env {
  /** Static asset store (web page + STEP files). */
  ASSETS: Fetcher;
  /** One Durable Object per MCP session (SQLite-backed, allowed on the Free plan). */
  MCP_SESSIONS: DurableObjectNamespace<McpSession>;
  /** Daily quota counters for anonymous /mcp callers. Optional: absent means "no quota". */
  ANON_QUOTA?: DurableObjectNamespace<DailyQuota>;
  /** Per-IP limiter for /api/* and /mcp. Optional: absent means "no limit". */
  RATE_LIMITER?: RateLimit;
  /** Stricter per-IP limiter for session creation. Optional. */
  INIT_LIMITER?: RateLimit;

  /** Base URL of the Qdrant cluster, without trailing slash or port. */
  QDRANT_URL: string;
  /** Qdrant collection holding the model index. */
  QDRANT_COLLECTION: string;
  /** Qdrant Cloud Inference model identifier used to embed queries. */
  EMBEDDING_MODEL: string;
  /** Optional prefix prepended to queries (E5 models want "query: "). */
  EMBEDDING_QUERY_PREFIX?: string;
  /** Optional origin override for download links. */
  PUBLIC_BASE_URL?: string;

  /** Idle time after which a session is deleted, in minutes (default 1440). */
  MCP_SESSION_TTL_MINUTES?: string;
  /** Sustained tool calls per minute allowed in one session (default 20). */
  MCP_SESSION_RATE_PER_MINUTE?: string;
  /** Burst size of the per-session limiter (default 20). */
  MCP_SESSION_BURST?: string;

  /** Billable /mcp messages per anonymous IP address and UTC day (default 100). */
  MCP_ANON_DAILY_LIMIT?: string;
  /** Billable /mcp messages per UTC day for all anonymous callers together (default 1000). */
  MCP_ANON_GLOBAL_DAILY_LIMIT?: string;

  /** Secret: Qdrant database API key. */
  QDRANT_API_KEY: string;
  /** Secret, optional: Qdrant Cloud management API key, used to resume a suspended cluster. */
  QDRANT_CLOUD_API_KEY?: string;
  /** Optional: full URL of the cluster "unsuspend" management endpoint. */
  QDRANT_UNSUSPEND_URL?: string;
  /**
   * Secret, optional: comma-separated list of accepted bearer tokens. When set,
   * callers without a token are anonymous (daily quota) and callers with an
   * unknown token get 401. When empty, /mcp is open and unmetered.
   */
  MCP_AUTH_TOKEN?: string;
}

/**
 * Parses an integer setting coming from a string variable.
 *
 * @param value Raw variable (may be undefined or malformed).
 * @param fallback Value used when `value` is missing or not a number.
 * @param min Lower bound applied to the parsed value.
 * @param max Upper bound applied to the parsed value.
 */
export function readInt(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}
