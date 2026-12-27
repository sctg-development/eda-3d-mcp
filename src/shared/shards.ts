/**
 * Placement of the pre-generated library files (`public/library/`).
 *
 * The Worker looks for a footprint or a model by its exact name. One file for the whole library would cost several
 * megabytes of JSON per request, and one file per name would exceed the number of files a deployment may hold.
 * So the names are spread over a fixed number of small files. The script that writes them and the Worker
 * that reads them share this function: if they differed, every lookup would miss.
 */

/** Number of files of each kind. 64 keeps each one near 50 KB, and a check of a whole board within a few reads. */
const SHARD_COUNT = 64;

/** Kinds of pre-generated files. */
export type ShardKind = "footprints" | "models";

/**
 * Path of the file that holds `key`, below the root of the site.
 *
 * The key is compared without upper or lower case: KiCad on macOS and Windows does the same with file names.
 */
export function shardPath(kind: ShardKind, key: string): string {
  // FNV-1a: short, stable across languages, and good enough to spread similar names.
  let hash = 0x811c9dc5;
  for (const char of new TextEncoder().encode(key.toLowerCase())) hash = Math.imul(hash ^ char, 0x01000193) >>> 0;
  return `library/${kind}/${(hash % SHARD_COUNT).toString(16).padStart(2, "0")}.json`;
}
