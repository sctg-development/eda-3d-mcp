/**
 * Search pipeline: query normalisation, vector search in Qdrant, lexical
 * re-ranking, and a small edge cache.
 */
import type { Env } from "./env";
import { searchPoints } from "./qdrant";
import { candidateCount, rerank } from "./shared/ranking";
import type { SearchHit } from "./shared/types";
import { normalizeQuery } from "./shared/text";

const CACHE_TTL_SECONDS = 3600;

/**
 * Finds the models that best match a free-text query.
 *
 * Semantic similarity finds the right *family* ("capacitor, SMD"), and the
 * lexical boost then pushes the exact size ("1206") to the top.
 *
 * @param env Worker environment.
 * @param query Raw user query.
 * @param limit Number of results wanted (already clamped by the caller).
 */
export async function searchModels(env: Env, query: string, limit: number): Promise<SearchHit[]> {
  const normalized = normalizeQuery(query);
  const points = await searchPoints(env, normalized.text, candidateCount(limit));
  return rerank(points, normalized.tokens, limit);
}

/** The only part of ExecutionContext we need; a Durable Object can provide its own. */
export type BackgroundRunner = Pick<ExecutionContext, "waitUntil">;

/**
 * Same as {@link searchModels} but memoised in the Workers Cache API.
 *
 * Why: every cache hit saves an embedding call, and the Qdrant free tier
 * meters inference tokens. Note the Cache API is a no-op on `*.workers.dev`
 * hostnames; it only takes effect on a custom domain. Every cache access is
 * wrapped so that a runtime where the cache is unavailable (for example a
 * Durable Object) silently falls back to an uncached search.
 */
export async function cachedSearchModels(
  env: Env,
  runner: BackgroundRunner,
  query: string,
  limit: number,
): Promise<SearchHit[]> {
  const normalized = normalizeQuery(query).text.toLowerCase();
  const key = new Request(`https://cache.invalid/search?${new URLSearchParams({ q: normalized, limit: String(limit) })}`);

  try {
    const cached = await caches.default.match(key);
    if (cached) return (await cached.json()) as SearchHit[];
  } catch {
    // Cache unavailable: continue without it.
  }

  const hits = await searchModels(env, query, limit);
  try {
    const response = new Response(JSON.stringify(hits), {
      headers: { "content-type": "application/json", "cache-control": `public, max-age=${CACHE_TTL_SECONDS}` },
    });
    runner.waitUntil(caches.default.put(key, response).catch(() => undefined));
  } catch {
    // Same reason as above.
  }
  return hits;
}
