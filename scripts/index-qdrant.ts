/**
 * Uploads the catalog to Qdrant Cloud, letting Qdrant compute the embeddings
 * (Cloud Inference), so no local ML runtime is needed.
 *
 * Usage: npm run index -- [--recreate] [--dry-run] [--limit N]
 *
 * The script is idempotent: point ids are derived from model paths, so
 * re-running it updates points in place.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, PROJECT_ROOT, type ScriptConfig } from "./lib/config";
import { uuidFromPath } from "./lib/uuid";
import { buildDocumentText } from "../src/shared/text";
import type { CatalogEntry } from "../src/shared/types";

/** Documents per upsert request: small enough to stay below inference request limits. */
const BATCH_SIZE = 48;
const MAX_ATTEMPTS = 5;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Calls the Qdrant REST API with retries on rate limiting (429), server errors
 * and network failures, using exponential backoff.
 */
async function qdrant(config: ScriptConfig, method: string, path: string, body?: unknown): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(`${config.qdrantUrl}${path}`, {
        method,
        headers: { "api-key": config.qdrantApiKey, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt === MAX_ATTEMPTS) return response;
    } catch (error) {
      if (attempt === MAX_ATTEMPTS) {
        throw new Error(
          `Cannot reach Qdrant at ${config.qdrantUrl}. If your free cluster is suspended, resume it ` +
            `(see docs/operations.md). Cause: ${String(error)}`,
        );
      }
    }
    await sleep(1000 * 2 ** attempt);
  }
}

/** Creates the collection when missing (or recreates it with --recreate). */
async function ensureCollection(config: ScriptConfig, recreate: boolean): Promise<void> {
  const path = `/collections/${encodeURIComponent(config.collection)}`;
  if (recreate) await qdrant(config, "DELETE", path);

  const existing = await qdrant(config, "GET", path);
  if (existing.ok) {
    await ensureSizeIndexes(config);
    return;
  }
  if (existing.status !== 404) throw new Error(`Cannot inspect collection: HTTP ${existing.status} ${await existing.text()}`);

  const created = await qdrant(config, "PUT", path, {
    vectors: { size: config.dimensions, distance: "Cosine" },
  });
  if (!created.ok) throw new Error(`Cannot create collection: HTTP ${created.status} ${await created.text()}`);
  console.log(`Created collection ${config.collection} (${config.dimensions} dimensions, cosine).`);
  await ensureSizeIndexes(config);
}

/**
 * Declares the sizes as numbers to filter on. Qdrant Cloud may refuse a filter on a field without index, and
 * creating an index that exists changes nothing.
 */
async function ensureSizeIndexes(config: ScriptConfig): Promise<void> {
  for (const field of ["size.length", "size.width", "size.height"]) {
    const path = `/collections/${encodeURIComponent(config.collection)}/index?wait=true`;
    const answer = await qdrant(config, "PUT", path, { field_name: field, field_schema: "float" });
    if (!answer.ok) throw new Error(`Cannot index ${field}: HTTP ${answer.status} ${await answer.text()}`);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const limitIndex = args.indexOf("--limit");
  const limit = limitIndex >= 0 ? Number.parseInt(args[limitIndex + 1] ?? "", 10) : Infinity;

  let catalog = JSON.parse(readFileSync(join(PROJECT_ROOT, "data", "catalog.json"), "utf8")) as CatalogEntry[];
  if (Number.isFinite(limit)) catalog = catalog.slice(0, limit);

  if (dryRun) {
    // No credentials needed: just show what would be embedded.
    for (const entry of catalog.slice(0, 5)) console.log(`${entry.path}\n  -> ${buildDocumentText(entry)}\n`);
    console.log(`Dry run: ${catalog.length} document(s) would be indexed.`);
    return;
  }

  const config = loadConfig();
  await ensureCollection(config, args.includes("--recreate"));

  const upsertPath = `/collections/${encodeURIComponent(config.collection)}/points?wait=true`;
  for (let start = 0; start < catalog.length; start += BATCH_SIZE) {
    const batch = catalog.slice(start, start + BATCH_SIZE);
    const points = batch.map((entry) => ({
      id: uuidFromPath(entry.path),
      // Qdrant Cloud Inference: sending {text, model} makes the cluster embed it.
      vector: { text: `${config.documentPrefix}${buildDocumentText(entry)}`, model: config.model },
      payload: {
        path: entry.path,
        library: entry.library,
        name: entry.name,
        description: entry.description,
        tags: entry.tags,
        sizeBytes: entry.sizeBytes,
        size: entry.size,
        origin: entry.origin,
      },
    }));

    const response = await qdrant(config, "PUT", upsertPath, { points });
    if (!response.ok) throw new Error(`Upsert failed at offset ${start}: HTTP ${response.status} ${await response.text()}`);
    console.log(`Indexed ${Math.min(start + BATCH_SIZE, catalog.length)} / ${catalog.length}`);
  }
  console.log("Done.");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
