/**
 * Client of the Worker's REST API (`GET /api/search`) and URL helpers for the
 * published STEP files. All URLs are relative: the SPA is served by the same
 * Worker that hosts the API and the models.
 */
import { encodeModelPath, previewPath } from "../../src/shared/paths";
import type { SearchResult } from "../../src/shared/types";

export type { SearchResult };

/** Results requested per search. */
export const SEARCH_LIMIT = 12;

/** Error carrying the HTTP status and, for 429/503, the advised retry delay. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Seconds from the `Retry-After` header, when present. */
    readonly retryAfter: number | null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Outcome of a search, with the round-trip time shown in the UI. */
export interface SearchOutcome {
  results: SearchResult[];
  elapsedMs: number;
}

/**
 * Runs a semantic search.
 *
 * @param query Free text, English or French.
 * @param signal Aborts the request when a newer search supersedes this one.
 * @throws ApiError on any non-2xx answer (400, 429, 503...).
 * @throws Error on a network failure.
 */
export async function searchModels(query: string, signal?: AbortSignal): Promise<SearchOutcome> {
  const started = performance.now();
  const response = await fetch(`/api/search?q=${encodeURIComponent(query)}&limit=${SEARCH_LIMIT}`, { signal });
  const body = (await response.json().catch(() => ({}))) as { results?: SearchResult[]; error?: string };
  if (!response.ok) {
    const retry = Number.parseInt(response.headers.get("retry-after") ?? "", 10);
    throw new ApiError(body.error ?? `Search failed (HTTP ${response.status})`, response.status, Number.isFinite(retry) ? retry : null);
  }
  return { results: body.results ?? [], elapsedMs: performance.now() - started };
}

/** Relative URL of a published model, from its catalog path. */
export function modelUrl(path: string): string {
  return `/models/${encodeModelPath(path)}`;
}

/**
 * Downloads a model's STEP text.
 *
 * @param path Catalog path, e.g. `Capacitor_SMD.3dshapes/C_1206_3216Metric.step`.
 * @param signal Aborts the download when the user picks another model.
 * @throws Error when the file is missing or the request fails.
 */
export async function fetchModelText(path: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(modelUrl(path), { signal });
  if (!response.ok) throw new Error(`Cannot download the model (HTTP ${response.status}).`);
  return response.text();
}

/** Relative URL of the picture of a model. */
export function previewUrl(path: string): string {
  return `/previews/${encodeModelPath(previewPath(path))}`;
}

/** Splits a catalog path into its library and file name, for display. */
export function describePath(path: string): { library: string; file: string } {
  const [directory = "", file = path] = path.split("/");
  return { library: directory.replace(/\.3dshapes$/, ""), file };
}
