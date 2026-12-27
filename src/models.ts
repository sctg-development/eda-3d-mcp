/**
 * Helpers around the published STEP files: public URLs and existence lookup.
 * Shared by the HTTP layer and the session Durable Object.
 */
import type { Env } from "./env";
import type { ReadAsset } from "./library";
import { encodeModelPath, previewPath } from "./shared/paths";

/**
 * Host used for internal asset-store requests. The assets binding ignores the
 * host, so any syntactically valid URL works.
 */
const ASSET_ORIGIN = "https://assets.local";

/** Builds the public download URL of a model. */
export function modelUrl(base: string, path: string): string {
  return `${base}/models/${encodeModelPath(path)}`;
}

/** Builds the public URL of the picture of a model. The caller checks that the model was measured, thus drawn. */
export function previewUrl(base: string, path: string): string {
  return `${base}/previews/${encodeModelPath(previewPath(path))}`;
}

/**
 * Gives access to the pre-generated files of the asset store.
 *
 * The content type is checked because the store may answer an unknown path with the page of the site.
 */
export function assetReader(env: Env): ReadAsset {
  return async (path) => {
    const response = await env.ASSETS.fetch(new Request(`${ASSET_ORIGIN}/${path}`));
    if (response.ok && !(response.headers.get("content-type") ?? "").includes("text/html")) return response;
    void response.body?.cancel();
    return null;
  };
}

/** Reads the picture of a model as base64, the form that MCP asks for; `null` when there is none. */
export async function readPreview(env: Env, path: string): Promise<string | null> {
  const response = await assetReader(env)(`previews/${encodeModelPath(previewPath(path))}`);
  if (!response) return null;
  // The pictures weigh a few kilobytes, so building the text byte by byte is cheap.
  let binary = "";
  for (const byte of new Uint8Array(await response.arrayBuffer())) binary += String.fromCharCode(byte);
  return btoa(binary);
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
