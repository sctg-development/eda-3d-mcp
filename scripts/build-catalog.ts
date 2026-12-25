/**
 * Builds `data/catalog.json`: one entry per STEP file, enriched with the
 * description and tags of the KiCad footprints that reference it.
 *
 * Usage:
 *   npm run build-catalog -- --footprints <path-to-kicad-footprints> [--models public/models] [--out data/catalog.json]
 *
 * Why footprints: the STEP files carry no metadata, but each `.kicad_mod`
 * declares a human description ("Capacitor SMD 1206, reflow soldering...") and
 * the model it uses. Joining the two gives the embedding model real words.
 *
 * Our own models (`SCTG_Custom.3dshapes`) have no KiCad footprint: their words
 * are written by hand in `data/custom-models.json`.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { PROJECT_ROOT } from "./lib/config";
import { parseFootprint } from "../src/shared/footprint";
import type { CatalogEntry } from "../src/shared/types";

/** Upper bounds that keep the embedded document short and the payload small. */
const MAX_DESCRIPTION_CHARS = 400;
const MAX_FOOTPRINTS_PER_MODEL = 10;

/** Reads `--name value` style options. */
function option(name: string, fallback?: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

/** Metadata accumulated for one model path while scanning footprints. */
interface Accumulator {
  descriptions: string[];
  tags: Set<string>;
  footprints: string[];
}

/**
 * Adds the hand-written metadata of our own models (`{ "<path>": { description, tags, footprints } }`).
 * A missing file is accepted: a checkout without custom models stays valid.
 */
function addCustomMetadata(byModel: Map<string, Accumulator>): void {
  const file = join(PROJECT_ROOT, "data", "custom-models.json");
  if (!existsSync(file)) return;
  const custom = JSON.parse(readFileSync(file, "utf8")) as Record<
    string,
    { description: string; tags: string[]; footprints: string[] }
  >;
  for (const [path, entry] of Object.entries(custom)) {
    byModel.set(path, { descriptions: [entry.description], tags: new Set(entry.tags), footprints: entry.footprints });
  }
}

/** Scans every `*.pretty/*.kicad_mod` and groups metadata by referenced model path. */
function collectFootprintMetadata(footprintsRoot: string): Map<string, Accumulator> {
  const byModel = new Map<string, Accumulator>();
  for (const library of readdirSync(footprintsRoot, { withFileTypes: true })) {
    if (!library.isDirectory() || !library.name.endsWith(".pretty")) continue;
    const libraryDirectory = join(footprintsRoot, library.name);
    for (const file of readdirSync(libraryDirectory)) {
      if (!file.endsWith(".kicad_mod")) continue;
      const info = parseFootprint(readFileSync(join(libraryDirectory, file), "utf8"), basename(file, ".kicad_mod"));
      for (const modelPath of new Set(info.modelPaths)) {
        const entry = byModel.get(modelPath) ?? { descriptions: [], tags: new Set<string>(), footprints: [] };
        if (info.description && !entry.descriptions.includes(info.description)) entry.descriptions.push(info.description);
        info.tags.forEach((tag) => entry.tags.add(tag));
        if (entry.footprints.length < MAX_FOOTPRINTS_PER_MODEL) entry.footprints.push(info.name);
        byModel.set(modelPath, entry);
      }
    }
  }
  return byModel;
}

function main(): void {
  const modelsRoot = resolve(PROJECT_ROOT, option("models", "public/models") as string);
  const outFile = resolve(PROJECT_ROOT, option("out", "data/catalog.json") as string);
  const footprintsRoot = option("footprints");

  const metadata = footprintsRoot ? collectFootprintMetadata(resolve(footprintsRoot)) : new Map<string, Accumulator>();
  if (!footprintsRoot) {
    console.warn("No --footprints given: the catalog will contain names only, so search quality will be lower.");
  }

  addCustomMetadata(metadata);

  const entries: CatalogEntry[] = [];
  for (const directory of readdirSync(modelsRoot, { withFileTypes: true })) {
    if (!directory.isDirectory() || !directory.name.endsWith(".3dshapes")) continue;
    const library = directory.name.slice(0, -".3dshapes".length);
    for (const file of readdirSync(join(modelsRoot, directory.name))) {
      if (!file.toLowerCase().endsWith(".step")) continue;
      const path = `${directory.name}/${file}`;
      const extra = metadata.get(`${directory.name}/${basename(file, ".step")}.step`);
      entries.push({
        path,
        library,
        name: file.slice(0, -".step".length),
        sizeBytes: statSync(join(modelsRoot, path)).size,
        description: (extra?.descriptions.join(" | ") ?? "").slice(0, MAX_DESCRIPTION_CHARS),
        tags: extra ? [...extra.tags] : [],
        footprints: extra?.footprints ?? [],
      });
    }
  }
  entries.sort((a, b) => a.path.localeCompare(b.path));

  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, JSON.stringify(entries, null, 1));

  const enriched = entries.filter((entry) => entry.description || entry.tags.length > 0).length;
  console.log(`Catalog written to ${outFile}`);
  console.log(`  models: ${entries.length}, enriched with footprint metadata: ${enriched}, name-only: ${entries.length - enriched}`);
}

main();
