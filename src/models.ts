/**
 * Helpers around the published STEP files: public URLs and existence lookup.
 * Shared by the HTTP layer and the session Durable Object.
 */
import type { Env } from "./env";
import { encodeModelPath } from "./shared/paths";

/**
 * Host used for internal asset-store requests. The assets binding ignores the
 * host, so any syntactically valid URL works.
 */
const ASSET_ORIGIN = "https://assets.local";

/** Builds the public download URL of a model. */
export function modelUrl(base: string, path: string): string {
  return `${base}/models/${encodeModelPath(path)}`;
}

/**
 * Looks a model up in the asset store.
 *
 * The body is cancelled immediately, so the file is never read into memory
 * (Workers have 128 MB per isolate and STEP files can be large).
 *
 * @returns File info, or `null` when the model does not exist. `sizeBytes` is
 *   `null` when the runtime does not report a Content-Length.
 */
export async function lookupModel(env: Env, path: string): Promise<{ sizeBytes: number | null } | null> {
  const response = await env.ASSETS.fetch(new Request(`${ASSET_ORIGIN}/models/${encodeModelPath(path)}`));
  void response.body?.cancel();
  if (!response.ok) return null;
  const length = Number.parseInt(response.headers.get("content-length") ?? "", 10);
  return { sizeBytes: Number.isFinite(length) ? length : null };
}
