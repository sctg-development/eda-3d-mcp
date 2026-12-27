/**
 * Ranking of vector-search candidates, shared by the Worker and `npm run eval`.
 *
 * Why it lives here: the evaluation must measure the exact ranking users get,
 * so the lexical re-ranking cannot be duplicated in the script. This module is
 * free of Workers and Node APIs for that reason.
 */
import type { ModelOrigin, ModelSize, SearchHit } from "./types";
import { lexicalScore, matchTokens } from "./text";

/** How much the lexical match can add to a cosine similarity that lives in [0, 1]. */
export const LEXICAL_WEIGHT = 0.25;
/** Candidates fetched per requested result, so re-ranking has room to reorder. */
const OVERFETCH_FACTOR = 3;
const MIN_CANDIDATES = 15;
const MAX_CANDIDATES = 30;

/** A vector-search hit as returned by Qdrant, reduced to what ranking needs. */
export interface RawPoint {
  score: number;
  payload: Record<string, unknown> | null;
}

/**
 * Number of vector candidates to fetch for a requested number of results.
 *
 * @param limit Results wanted by the caller.
 */
export function candidateCount(limit: number): number {
  return Math.min(Math.max(limit * OVERFETCH_FACTOR, MIN_CANDIDATES), MAX_CANDIDATES);
}

/**
 * Converts a Qdrant point to a hit.
 *
 * @returns The hit, or null when the payload lacks `path`, `name` or `library`.
 */
export function toHit(point: RawPoint): SearchHit | null {
  const p = point.payload;
  if (!p || typeof p.path !== "string" || typeof p.name !== "string" || typeof p.library !== "string") {
    return null;
  }
  return {
    path: p.path,
    name: p.name,
    library: p.library,
    description: typeof p.description === "string" ? p.description : "",
    tags: Array.isArray(p.tags) ? p.tags.filter((t): t is string => typeof t === "string") : [],
    sizeBytes: typeof p.sizeBytes === "number" ? p.sizeBytes : null,
    // Written by our own indexing script: checking that they are objects is enough.
    ...(typeof p.size === "object" && p.size !== null ? { size: p.size as ModelSize } : {}),
    ...(typeof p.origin === "object" && p.origin !== null ? { origin: p.origin as ModelOrigin } : {}),
    score: point.score,
  };
}

/**
 * Re-ranks vector candidates: semantic similarity finds the right family, the
 * lexical boost then pushes the exact size or reference to the top.
 *
 * @param points Candidates in Qdrant order. Malformed points are dropped.
 * @param queryTokens Tokens from `normalizeQuery`.
 * @param limit Maximum number of hits returned.
 * @param lexicalWeight Weight of the lexical boost; 0 keeps the pure vector order.
 */
export function rerank(
  points: readonly RawPoint[],
  queryTokens: readonly string[],
  limit: number,
  lexicalWeight: number = LEXICAL_WEIGHT,
): SearchHit[] {
  const ranked: SearchHit[] = [];
  for (const point of points) {
    const hit = toHit(point);
    if (!hit) continue;
    const haystack = new Set(matchTokens(`${hit.path} ${hit.tags.join(" ")} ${hit.description}`));
    const boost = lexicalWeight * lexicalScore(queryTokens, haystack);
    ranked.push({ ...hit, score: Math.round((hit.score + boost) * 1000) / 1000 });
  }
  ranked.sort((a, b) => b.score - a.score);
  return ranked.slice(0, limit);
}
