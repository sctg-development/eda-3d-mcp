/**
 * Minimal Qdrant Cloud client: vector query with server-side inference, plus
 * automatic wake-up of a suspended free-tier cluster.
 *
 * Why no SDK: the Worker only needs two REST calls, and the official client
 * would add bundle size and CPU time to a 10 ms free-plan budget.
 */
import type { Env } from "./env";
import { BackendWakingError } from "./shared/errors";
import type { SizeLimits } from "./shared/types";

/** A raw Qdrant search hit. */
export interface QdrantPoint {
  id: string | number;
  score: number;
  payload: Record<string, unknown> | null;
}

/** Internal signal: the cluster did not answer (suspended, cold-starting, or unreachable). */
class QdrantUnavailableError extends Error {}

/** HTTP statuses that mean "cluster not serving right now" rather than "bad request". */
const UNAVAILABLE_STATUSES = new Set([502, 503, 504]);
const REQUEST_TIMEOUT_MS = 8_000;
/** After requesting a resume we poll this many times, this far apart (~25 s total). */
const WAKE_POLL_ATTEMPTS = 5;
const WAKE_POLL_DELAY_MS = 5_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Calls the Qdrant REST API.
 *
 * @throws QdrantUnavailableError on network failure, timeout or 502/503/504.
 *   Other HTTP errors (401, 404, 422...) are returned to the caller untouched,
 *   because waking the cluster would not fix them.
 */
async function qdrantFetch(env: Env, path: string, body: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Response> {
  const base = env.QDRANT_URL.replace(/\/+$/, "");
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "api-key": env.QDRANT_API_KEY, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (cause) {
    throw new QdrantUnavailableError("Qdrant request failed or timed out", { cause });
  }
  if (UNAVAILABLE_STATUSES.has(response.status)) {
    throw new QdrantUnavailableError(`Qdrant answered HTTP ${response.status}`);
  }
  return response;
}

/** True when the optional wake-up credentials are configured. */
function canUnsuspend(env: Env): boolean {
  return Boolean(env.QDRANT_UNSUSPEND_URL && env.QDRANT_CLOUD_API_KEY);
}

/**
 * Asks Qdrant Cloud to resume the cluster. Failures are logged, not thrown:
 * the caller keeps polling anyway, and the cluster may already be resuming.
 */
async function requestUnsuspend(env: Env): Promise<void> {
  if (!env.QDRANT_UNSUSPEND_URL || !env.QDRANT_CLOUD_API_KEY) return;
  try {
    // Assumption to verify against the current Qdrant Cloud API reference:
    // management calls authenticate with "Authorization: apikey <key>".
    const response = await fetch(env.QDRANT_UNSUSPEND_URL, {
      method: "POST",
      headers: { authorization: `apikey ${env.QDRANT_CLOUD_API_KEY}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) console.warn(`Qdrant unsuspend returned HTTP ${response.status}`);
  } catch (error) {
    console.warn("Qdrant unsuspend request failed", error);
  }
}

/** Qdrant filter for the limits given, or undefined without any. Points without a size never match. */
function sizeFilter({ maxLength, maxWidth, maxHeight }: SizeLimits): object | undefined {
  const must = [["size.length", maxLength], ["size.width", maxWidth], ["size.height", maxHeight]]
    .filter(([, limit]) => limit !== undefined)
    .map(([key, limit]) => ({ key, range: { lte: limit } }));
  return must.length > 0 ? { must } : undefined;
}

/** Runs one nearest-neighbour query; Qdrant embeds the text server-side. */
async function queryPoints(env: Env, text: string, limit: number, sizes: SizeLimits, timeoutMs?: number): Promise<QdrantPoint[]> {
  const collection = encodeURIComponent(env.QDRANT_COLLECTION);
  const response = await qdrantFetch(
    env,
    `/collections/${collection}/points/query`,
    {
      query: { text: `${env.EMBEDDING_QUERY_PREFIX ?? ""}${text}`, model: env.EMBEDDING_MODEL },
      limit,
      filter: sizeFilter(sizes),
      with_payload: true,
    },
    timeoutMs,
  );
  if (!response.ok) throw new Error(`Qdrant query failed with HTTP ${response.status}`);
  const body = (await response.json()) as { result?: { points?: QdrantPoint[] } };
  return body.result?.points ?? [];
}

/**
 * Semantic search with automatic recovery from a suspended cluster.
 *
 * Flow: try once; if the cluster is unavailable and wake-up credentials are
 * configured, request a resume and poll until it answers.
 *
 * @param env Worker environment.
 * @param text Normalised query text.
 * @param limit Number of candidates to fetch.
 * @param sizes Largest dimensions accepted.
 * @throws BackendWakingError when the cluster is still not serving after the polling window.
 */
export async function searchPoints(env: Env, text: string, limit: number, sizes: SizeLimits = {}): Promise<QdrantPoint[]> {
  try {
    return await queryPoints(env, text, limit, sizes);
  } catch (error) {
    if (!(error instanceof QdrantUnavailableError)) throw error;
    if (!canUnsuspend(env)) throw new BackendWakingError();
  }

  await requestUnsuspend(env);
  for (let attempt = 0; attempt < WAKE_POLL_ATTEMPTS; attempt++) {
    await sleep(WAKE_POLL_DELAY_MS);
    try {
      return await queryPoints(env, text, limit, sizes, 5_000);
    } catch (error) {
      if (!(error instanceof QdrantUnavailableError)) throw error;
    }
  }
  throw new BackendWakingError();
}

/**
 * Cron job: sends a cheap request (a point count, which needs no inference
 * tokens) so the free cluster is not suspended for inactivity, and resumes it
 * if it already was.
 */
export async function keepAlive(env: Env): Promise<void> {
  const collection = encodeURIComponent(env.QDRANT_COLLECTION);
  try {
    const response = await qdrantFetch(env, `/collections/${collection}/points/count`, { exact: false });
    console.log(`Qdrant keep-alive: HTTP ${response.status}`);
  } catch (error) {
    if (!(error instanceof QdrantUnavailableError)) throw error;
    console.warn("Qdrant keep-alive: cluster unavailable, requesting resume");
    await requestUnsuspend(env);
  }
}
