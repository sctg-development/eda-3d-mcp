/**
 * One Durable Object per MCP session.
 *
 * Responsibilities:
 *  - keep the session state (negotiated protocol, last search results,
 *    shortlist) in the object's SQLite-backed storage;
 *  - throttle tool calls with an in-memory token bucket;
 *  - expire the session after a period of inactivity, using an alarm.
 *
 * Why a Durable Object: it gives each session a single-threaded owner with
 * durable storage, so state survives across requests handled by different
 * Worker isolates and locations. Only SQLite-backed classes exist on the
 * Workers Free plan (see the migration in wrangler.jsonc).
 *
 * The public methods are called through Workers RPC. Arguments and results are
 * plain strings and tagged unions so that nothing non-serialisable crosses the boundary.
 */
import { DurableObject } from "cloudflare:workers";
import { readInt, type Env } from "./env";
import { handleMcpMessage, type JsonRpcResponse, type McpDeps } from "./mcp";
import { lookupModelRecord, matchFootprints } from "./library";
import { assetReader, lookupModel, modelUrl, previewUrl, readPreview } from "./models";
import { cachedSearchModels } from "./search";
import { createSessionState, type SessionState } from "./shared/session-state";
import { TokenBucket } from "./shared/token-bucket";

const STORAGE_KEY = "session";
const DEFAULT_TTL_MINUTES = 1440;
const DEFAULT_RATE_PER_MINUTE = 20;
const DEFAULT_BURST = 20;
/**
 * `lastSeen` is only written to storage this often. The Free plan allows
 * 100,000 row writes per day; persisting every request would burn that quota
 * for no benefit, since expiry is measured in hours.
 */
const LAST_SEEN_PERSIST_INTERVAL_MS = 10 * 60 * 1000;

/** What the Worker must answer over HTTP after a session call. */
export type SessionReply =
  /** Send `json` with status 200. */
  | { kind: "ok"; json: string }
  /** Only notifications or client responses were received: status 202, no body. */
  | { kind: "accepted" }
  /** Unknown, expired or closed session: status 404 (the client must re-initialise). */
  | { kind: "gone" }
  /** Malformed payload: status 400. */
  | { kind: "bad-request"; message: string };

export class McpSession extends DurableObject<Env> {
  private state: SessionState | null = null;
  private bucket: TokenBucket | null = null;
  private lastPersistedSeen = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Load before any request is delivered, so handlers can read `this.state` synchronously.
    ctx.blockConcurrencyWhile(async () => {
      this.state = (await ctx.storage.get<SessionState>(STORAGE_KEY)) ?? null;
      this.lastPersistedSeen = this.state?.lastSeen ?? 0;
    });
  }

  /**
   * Creates the session and answers its `initialize` request.
   *
   * @param baseUrl Public origin used to build download links.
   * @param body Raw JSON text of the initialize request.
   */
  async open(baseUrl: string, body: string): Promise<SessionReply> {
    const message = parseJson(body);
    if (message === undefined) return { kind: "bad-request", message: "Invalid JSON" };

    const now = Date.now();
    const state = createSessionState(now);
    this.state = state;
    this.bucket = null;

    const response = await handleMcpMessage(message, this.makeDeps(baseUrl), state);
    await this.persist(state);
    // Expiry check: the alarm re-arms itself from `lastSeen`, see alarm().
    await this.ctx.storage.setAlarm(now + this.ttlMs());
    return response ? { kind: "ok", json: JSON.stringify(response) } : { kind: "accepted" };
  }

  /**
   * Handles a request belonging to an existing session.
   *
   * @param baseUrl Public origin used to build download links.
   * @param body Raw JSON text: one JSON-RPC message, or an array of them.
   */
  async call(baseUrl: string, body: string): Promise<SessionReply> {
    const state = this.state;
    if (!state) return { kind: "gone" };

    const payload = parseJson(body);
    if (payload === undefined) return { kind: "bad-request", message: "Invalid JSON" };

    const now = Date.now();
    state.lastSeen = now;
    const revisionBefore = state.revision;

    // Sequential on purpose: messages of a batch may depend on each other's state changes.
    const deps = this.makeDeps(baseUrl);
    const messages: unknown[] = Array.isArray(payload) ? payload : [payload];
    const responses: JsonRpcResponse[] = [];
    for (const message of messages) {
      const response = await handleMcpMessage(message, deps, state);
      if (response) responses.push(response);
    }

    if (state.revision !== revisionBefore || now - this.lastPersistedSeen >= LAST_SEEN_PERSIST_INTERVAL_MS) {
      await this.persist(state);
    }
    if (responses.length === 0) return { kind: "accepted" };
    return { kind: "ok", json: JSON.stringify(Array.isArray(payload) ? responses : responses[0]) };
  }

  /** Terminates the session and wipes its storage (HTTP DELETE). */
  async close(): Promise<void> {
    this.state = null;
    this.bucket = null;
    // deleteAll() does not cancel a pending alarm, so do both.
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  /**
   * Expiry check. Fires at creation time + TTL, then re-arms itself from the
   * last activity, so one alarm per session is enough however busy it is.
   */
  async alarm(): Promise<void> {
    const state = this.state;
    if (!state) return;
    const expiresAt = state.lastSeen + this.ttlMs();
    if (Date.now() >= expiresAt) await this.close();
    else await this.ctx.storage.setAlarm(expiresAt);
  }

  private ttlMs(): number {
    return readInt(this.env.MCP_SESSION_TTL_MINUTES, DEFAULT_TTL_MINUTES, 5, 10080) * 60_000;
  }

  /**
   * Writes the state, unless the session was closed or replaced while an
   * async tool was running (which would resurrect deleted data).
   */
  private async persist(state: SessionState): Promise<void> {
    if (this.state !== state) return;
    await this.ctx.storage.put(STORAGE_KEY, state);
    this.lastPersistedSeen = state.lastSeen;
  }

  /**
   * Builds the services the MCP handler needs. The token bucket is created
   * lazily and kept in memory only: if the object is evicted while idle, the
   * bucket would be full again by then anyway.
   */
  private makeDeps(baseUrl: string): McpDeps {
    const bucket = (this.bucket ??= new TokenBucket(
      readInt(this.env.MCP_SESSION_BURST, DEFAULT_BURST, 1, 1000),
      readInt(this.env.MCP_SESSION_RATE_PER_MINUTE, DEFAULT_RATE_PER_MINUTE, 1, 6000) / 60,
      Date.now(),
    ));
    return {
      searchModels: (query, limit, sizes) =>
        cachedSearchModels(this.env, { waitUntil: (promise) => this.ctx.waitUntil(promise) }, query, limit, sizes),
      getModelRecord: (path) => lookupModelRecord(assetReader(this.env), path),
      matchFootprints: (ids) => matchFootprints(assetReader(this.env), ids),
      readPreview: (path) => readPreview(this.env, path),
      getModelInfo: (path) => lookupModel(this.env, path),
      buildModelUrl: (path) => modelUrl(baseUrl, path),
      buildPreviewUrl: (path) => previewUrl(baseUrl, path),
      checkToolBudget: () => bucket.take(Date.now()),
    };
  }
}

/** Parses JSON, returning `undefined` (never throwing) on malformed input. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
