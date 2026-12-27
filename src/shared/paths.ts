/**
 * Helpers to validate and encode model paths.
 *
 * Model paths come from untrusted input (HTTP query, MCP tool arguments), so
 * they are validated strictly before being used to build URLs or asset lookups.
 */

/**
 * Tells whether `path` looks like `<Library>.3dshapes/<File>.step`.
 *
 * Only that exact two-segment shape is accepted. This blocks path traversal
 * (`..`), absolute paths and anything outside the published model tree.
 */
export function isValidModelPath(path: string): boolean {
  if (path.length === 0 || path.length > 300) return false;
  if (path.includes("..") || path.includes("\\") || path.includes("//") || path.startsWith("/")) {
    return false;
  }
  const segments = path.split("/");
  if (segments.length !== 2) return false;
  const [directory, file] = segments as [string, string];
  return directory.endsWith(".3dshapes") && /\.step$/i.test(file) && file.length > 5;
}

/** Percent-encodes each segment of a model path while keeping the `/` separator. */
export function encodeModelPath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** Path of the pre-generated picture of a model, below `/previews/`: the model path with the extension `.webp`. */
export function previewPath(modelPath: string): string {
  return modelPath.replace(/\.step$/i, ".webp");
}
