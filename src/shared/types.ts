/**
 * Data types shared by the Worker and the offline scripts.
 *
 * Keep this module free of any runtime-specific API (no Node, no Workers
 * globals) so that both TypeScript projects can compile it.
 */

/** Measure of one STEP file, written by `npm run build-geometry` in `data/model-geometry.json`. */
export interface ModelGeometry {
  /** Start of the SHA-256 of the file: tells whether it must be measured again. */
  digest: string;
  /** Lowest corner of the model in its own frame, in millimetres: x, y, z. The board surface is z = 0. */
  min: [number, number, number];
  /** Highest corner, in millimetres. */
  max: [number, number, number];
  /** Present when some faces could not be drawn: the real part may be larger. */
  incomplete?: true;
}

/** Who made a model, and how much to trust it. */
export interface ModelOrigin {
  /** `kicad` = official library; `sctg` = drawn by SCTG Development. */
  author: "kicad" | "sctg";
  license: string;
  /** What the drawing was made from, when it is known. */
  source?: string;
  /** `detailed` = looks like the part; `simplified` = right outside dimensions, simple shapes; `envelope` = volume only. */
  fidelity?: "detailed" | "simplified" | "envelope";
}

/** Outside size of a model in millimetres, in words that need no knowledge of its axes. */
export interface ModelSize {
  /** Longest horizontal side. */
  length: number;
  /** Shortest horizontal side. */
  width: number;
  /** Highest point above the board. */
  height: number;
  /** Lowest point: negative when legs go through the board. */
  bottom: number;
  /** Where the origin of the file stands, from the middle of the outside box: x, y. */
  originOffset: [number, number];
  incomplete?: true;
}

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
  /** Missing when `build-geometry` could not read the file. */
  size?: ModelSize;
  origin: ModelOrigin;
}

/** What the library files say about one model (see `shards.ts`). */
export interface ModelRecord {
  /** Path with its exact upper and lower case. */
  path: string;
  sizeBytes: number;
  description: string;
  size?: ModelSize;
  origin: ModelOrigin;
}

/** A 3D model named by a footprint, and how the footprint places it. */
export interface FootprintModel {
  /** Path of the STEP file, or null when the library does not have it. */
  path: string | null;
  /** What the footprint asks for, given when `path` is null. */
  reference?: string;
  /** Shift in millimetres (x, y, z); absent when zero. */
  offset?: [number, number, number];
  /** Rotation in degrees (x, y, z), as KiCad writes it; absent when zero. */
  rotate?: [number, number, number];
  /** Scale (x, y, z); absent when one. */
  scale?: [number, number, number];
}

/** One footprint of KiCad, or one that a model of our own names. */
export interface FootprintRecord {
  library: string;
  name: string;
  models: FootprintModel[];
}

/** Limits of a search, in millimetres. A model whose size is unknown never passes a limit. */
export interface SizeLimits {
  maxLength?: number;
  maxWidth?: number;
  maxHeight?: number;
}

/** A search result before the download URL is attached. */
export interface SearchHit {
  path: string;
  library: string;
  name: string;
  description: string;
  tags: string[];
  sizeBytes: number | null;
  /** Missing in an index built before the sizes existed, or when the file could not be measured. */
  size?: ModelSize;
  origin?: ModelOrigin;
  /** Final ranking score (vector similarity plus lexical boost). Higher is better. */
  score: number;
}

/** A search result as exposed by the HTTP API and the MCP tools. */
export interface SearchResult extends SearchHit {
  /** Absolute URL from which the STEP file can be downloaded. */
  url: string;
  /** Absolute URL of a small WebP picture; missing when there is none. */
  previewUrl?: string;
}
