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
 *
 * Also writes `public/library/`: the same facts, cut into small files, for the exact lookups of the Worker. Run
 * `npm run build-geometry` before, otherwise the sizes are missing.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { PROJECT_ROOT } from "./lib/config";
import { parseFootprint } from "../src/shared/footprint";
import { shardPath, type ShardKind } from "../src/shared/shards";
import type { CatalogEntry, FootprintRecord, ModelGeometry, ModelOrigin, ModelRecord, ModelSize } from "../src/shared/types";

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
  origin?: ModelOrigin;
}

/** Entry of `data/custom-models.json`. */
interface CustomModel {
  description: string;
  tags: string[];
  /** KiCad footprints that this model fits without any shift or rotation. */
  footprints: string[];
  /** What the drawing was made from. Leave out what is not known. */
  source?: string;
  fidelity?: ModelOrigin["fidelity"];
}

/** Terms of the KiCad libraries; our own models are shared under the same ones (see docs/licensing.md). */
const LICENSE = "CC-BY-SA-4.0 with the KiCad library exception";
const CUSTOM_FOLDER = "SCTG_Custom.3dshapes/";

/** Reads a JSON file of `data/`; a missing one is accepted, so that a partial checkout stays valid. */
function readData<T>(name: string): Record<string, T> {
  const file = join(PROJECT_ROOT, "data", name);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, T>) : {};
}

/**
 * Adds the hand-written metadata of our own models, and gives them to the footprints they fit when KiCad has no model.
 *
 * A model of KiCad always wins: ours only fill the gaps.
 */
function addCustomMetadata(byModel: Map<string, Accumulator>, footprints: FootprintRecord[], published: ReadonlySet<string>): void {
  for (const [path, entry] of Object.entries(readData<CustomModel>("custom-models.json"))) {
    if (!published.has(path)) throw new Error(`data/custom-models.json describes ${path}, which is not in public/models.`);
    const origin: ModelOrigin = { author: "sctg", license: LICENSE };
    if (entry.source) origin.source = entry.source;
    if (entry.fidelity) origin.fidelity = entry.fidelity;
    byModel.set(path, { descriptions: [entry.description], tags: new Set(entry.tags), footprints: entry.footprints, origin });

    for (const name of entry.footprints) {
      const same = footprints.filter((footprint) => footprint.name === name);
      if (same.length === 0) footprints.push({ library: "SCTG_Custom", name, models: [{ path }] });
      for (const footprint of same) {
        if (footprint.models.every((model) => model.path === null)) footprint.models = [{ path }];
      }
    }
  }
}

/** Turns a measured box into words; the origin offset tells a model whose zero is not in its middle. */
function describeSize({ min, max, incomplete }: ModelGeometry): ModelSize {
  const round = (value: number): number => Math.round(value * 1000) / 1000 + 0;
  const x = max[0] - min[0];
  const y = max[1] - min[1];
  return {
    length: round(Math.max(x, y)),
    width: round(Math.min(x, y)),
    height: round(max[2]),
    bottom: round(min[2]),
    originOffset: [round(-(min[0] + max[0]) / 2), round(-(min[1] + max[1]) / 2)],
    ...(incomplete ? { incomplete } : {}),
  };
}

/** Writes the records of one kind, spread over the files where the Worker looks for them. */
function writeShards(kind: ShardKind, records: Iterable<readonly [string, unknown]>): void {
  const files = new Map<string, Record<string, unknown>>();
  for (const [key, record] of records) {
    const file = shardPath(kind, key);
    const content = files.get(file) ?? {};
    content[key.toLowerCase()] = record;
    files.set(file, content);
  }
  // Start from an empty folder: a file left by a former run would keep names that no longer exist.
  rmSync(join(PROJECT_ROOT, "public", "library", kind), { recursive: true, force: true });
  for (const [file, content] of files) {
    const target = join(PROJECT_ROOT, "public", file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(content));
  }
}

/**
 * Scans every `*.pretty/*.kicad_mod` and groups metadata by referenced model path.
 *
 * @param footprints Receives every footprint, with its models; a model that is not in `published` gets a null path.
 */
function collectFootprintMetadata(
  footprintsRoot: string,
  footprints: FootprintRecord[],
  published: ReadonlySet<string>,
): Map<string, Accumulator> {
  const byModel = new Map<string, Accumulator>();
  for (const library of readdirSync(footprintsRoot, { withFileTypes: true })) {
    if (!library.isDirectory() || !library.name.endsWith(".pretty")) continue;
    const libraryDirectory = join(footprintsRoot, library.name);
    for (const file of readdirSync(libraryDirectory)) {
      if (!file.endsWith(".kicad_mod")) continue;
      const info = parseFootprint(readFileSync(join(libraryDirectory, file), "utf8"), basename(file, ".kicad_mod"));
      footprints.push({
        library: library.name.slice(0, -".pretty".length),
        // The file name is the name that KiCad uses, even when the text inside says something else.
        name: basename(file, ".kicad_mod"),
        models: info.models.map((model) =>
          model.path !== null && published.has(model.path) ? model : { ...model, path: null, reference: model.path ?? "" },
        ),
      });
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

  const files = readdirSync(modelsRoot, { withFileTypes: true })
    .filter((directory) => directory.isDirectory() && directory.name.endsWith(".3dshapes"))
    .flatMap((directory) => readdirSync(join(modelsRoot, directory.name)).map((file) => `${directory.name}/${file}`))
    .filter((path) => path.toLowerCase().endsWith(".step"));
  const published = new Set(files);
  const footprints: FootprintRecord[] = [];
  const geometry = readData<ModelGeometry>("model-geometry.json");
  const metadata = footprintsRoot
    ? collectFootprintMetadata(resolve(footprintsRoot), footprints, published)
    : new Map<string, Accumulator>();
  if (!footprintsRoot) {
    console.warn("No --footprints given: the catalog will contain names only, so search quality will be lower.");
  }

  addCustomMetadata(metadata, footprints, published);

  const entries: CatalogEntry[] = [];
  for (const path of files) {
    const [directory, file] = path.split("/") as [string, string];
    const extra = metadata.get(`${directory}/${basename(file, ".step")}.step`);
    // A model of our own without a description would be published as if KiCad had drawn it, and nobody would find it.
    if (path.startsWith(CUSTOM_FOLDER) && !extra?.origin) throw new Error(`Describe ${path} in data/custom-models.json first.`);
    const box = geometry[path];
    entries.push({
      path,
      library: directory.slice(0, -".3dshapes".length),
      name: file.slice(0, -".step".length),
      sizeBytes: statSync(join(modelsRoot, path)).size,
      description: (extra?.descriptions.join(" | ") ?? "").slice(0, MAX_DESCRIPTION_CHARS),
      tags: extra ? [...extra.tags] : [],
      footprints: extra?.footprints ?? [],
      ...(box ? { size: describeSize(box) } : {}),
      origin: extra?.origin ?? { author: "kicad", license: LICENSE },
    });
  }
  entries.sort((a, b) => a.path.localeCompare(b.path));

  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, JSON.stringify(entries, null, 1));

  writeShards(
    "models",
    entries.map(({ path, sizeBytes, description, size, origin }) => {
      const record: ModelRecord = { path, sizeBytes, description, origin, ...(size ? { size } : {}) };
      return [path, record] as const;
    }),
  );
  // Without the footprints of KiCad there is nothing to write, and the files of the last full run must survive.
  if (footprintsRoot) {
    const byName = new Map<string, FootprintRecord[]>();
    for (const footprint of footprints) {
      const key = footprint.name.toLowerCase();
      byName.set(key, [...(byName.get(key) ?? []), footprint]);
    }
    writeShards("footprints", byName);
    const lacking = footprints.filter((f) => f.models.length > 0 && f.models.every((model) => model.path === null)).length;
    console.log(`  footprints: ${footprints.length}, naming a model that does not exist: ${lacking}`);
  }

  const enriched = entries.filter((entry) => entry.description || entry.tags.length > 0).length;
  console.log(`Catalog written to ${outFile}`);
  console.log(`  models: ${entries.length}, measured: ${entries.filter((entry) => entry.size).length}, enriched with footprint metadata: ${enriched}, name-only: ${entries.length - enriched}`);
}

main();
