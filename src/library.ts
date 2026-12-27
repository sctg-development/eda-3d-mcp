/**
 * Exact lookups in the pre-generated library files: a model by its path, a footprint by its name.
 *
 * No vector search here: a footprint names its model, so the answer is known and needs neither Qdrant nor an
 * embedding. The files are static assets, written by `npm run build-catalog`.
 */
import { shardPath, type ShardKind } from "./shared/shards";
import type { FootprintRecord, ModelRecord } from "./shared/types";

/** Reads one asset; `null` when it does not exist. The path has no leading slash. */
export type ReadAsset = (path: string) => Promise<Response | null>;

/**
 * Reads the records of several keys, each file once.
 *
 * @returns Records by lowercase key. A key without record is absent.
 */
async function lookup<T>(read: ReadAsset, kind: ShardKind, keys: readonly string[]): Promise<Map<string, T>> {
  const byFile = new Map<string, string[]>();
  for (const key of new Set(keys.map((k) => k.toLowerCase()))) {
    const file = shardPath(kind, key);
    byFile.set(file, [...(byFile.get(file) ?? []), key]);
  }
  const found = new Map<string, T>();
  await Promise.all(
    [...byFile].map(async ([file, wanted]) => {
      const response = await read(file);
      if (!response) return;
      const records = (await response.json()) as Record<string, T>;
      // `Object.hasOwn`: the key comes from the caller, and "constructor" is not a footprint.
      for (const key of wanted) if (Object.hasOwn(records, key)) found.set(key, records[key] as T);
    }),
  );
  return found;
}

/** Description, size and origin of one model, or `null` when the library does not know this path. */
export async function lookupModelRecord(read: ReadAsset, path: string): Promise<ModelRecord | null> {
  return (await lookup<ModelRecord>(read, "models", [path])).get(path.toLowerCase()) ?? null;
}

/** Splits `Library:Name` as KiCad writes it; the library is optional. */
export function splitFootprintId(id: string): { library: string | null; name: string } {
  const at = id.indexOf(":");
  return at < 0 ? { library: null, name: id.trim() } : { library: id.slice(0, at).trim(), name: id.slice(at + 1).trim() };
}

/** Answer for one footprint of a request. */
export interface FootprintMatch {
  /** The footprint as the caller wrote it. */
  footprint: string;
  /**
   * `found`: the model exists; `missing_model`: KiCad knows the footprint but nobody drew its model; `no_model`: the
   * footprint has none on purpose (test point, mounting hole); `unknown`: not a footprint of the library.
   */
  status: "found" | "missing_model" | "no_model" | "unknown";
  record?: FootprintRecord;
}

/**
 * Finds the models of a list of footprints.
 *
 * @param ids Names as in a `.kicad_pcb` file, with or without their library.
 * @returns One answer per name, in the same order.
 */
export async function matchFootprints(read: ReadAsset, ids: readonly string[]): Promise<FootprintMatch[]> {
  const parts = ids.map(splitFootprintId);
  const records = await lookup<FootprintRecord[]>(read, "footprints", parts.map((part) => part.name));
  return ids.map((footprint, index) => {
    const { library, name } = parts[index] as { library: string | null; name: string };
    const candidates = records.get(name.toLowerCase()) ?? [];
    // People copy KiCad footprints into the library of their project: the name still tells the part.
    const record = candidates.find((c) => c.library.toLowerCase() === library?.toLowerCase()) ?? candidates[0];
    if (!record) return { footprint, status: "unknown" };
    if (record.models.some((model) => model.path !== null)) return { footprint, status: "found", record };
    return { footprint, status: record.models.length > 0 ? "missing_model" : "no_model", record };
  });
}
