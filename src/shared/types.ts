/**
 * Data types shared by the Worker and the offline scripts.
 *
 * Keep this module free of any runtime-specific API (no Node, no Workers
 * globals) so that both TypeScript projects can compile it.
 */

/**
 * One 3D model of the library, enriched with metadata taken from the
 * KiCad footprint libraries. This is the unit that gets indexed in Qdrant.
 */
export interface CatalogEntry {
  /** Path relative to `public/models`, e.g. `Capacitor_SMD.3dshapes/C_1206_3216Metric.step`. */
  path: string;
  /** Library name without the `.3dshapes` suffix, e.g. `Capacitor_SMD`. */
  library: string;
  /** File name without extension, e.g. `C_1206_3216Metric`. */
  name: string;
  /** File size in bytes, so clients can decide whether to download. */
  sizeBytes: number;
  /** Human description merged from the footprints that reference this model (may be empty). */
  description: string;
  /** Search tags merged from the footprints that reference this model. */
  tags: string[];
  /** Names of the footprints that reference this model (capped, informational). */
  footprints: string[];
}

/** A search result before the download URL is attached. */
export interface SearchHit {
  path: string;
  library: string;
  name: string;
  description: string;
  tags: string[];
  sizeBytes: number | null;
  /** Final ranking score (vector similarity plus lexical boost). Higher is better. */
  score: number;
}

/** A search result as exposed by the HTTP API and the MCP tools. */
export interface SearchResult extends SearchHit {
  /** Absolute URL from which the STEP file can be downloaded. */
  url: string;
}
