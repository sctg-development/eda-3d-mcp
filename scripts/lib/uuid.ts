import { createHash } from "node:crypto";

/**
 * Derives a stable UUID (version-5 layout) from a model path.
 *
 * Why: Qdrant point ids must be unsigned integers or UUIDs. A deterministic id
 * makes re-indexing idempotent: running the indexer twice updates the same
 * points instead of creating duplicates.
 */
export function uuidFromPath(path: string): string {
  const hash = createHash("sha1").update(`kicad-3d-mcp:${path}`).digest();
  hash[6] = ((hash[6] as number) & 0x0f) | 0x50; // version 5
  hash[8] = ((hash[8] as number) & 0x3f) | 0x80; // RFC 4122 variant
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
