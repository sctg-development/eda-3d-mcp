/**
 * Runs the STEP engine over the synced KiCad library and reports coverage.
 *
 * Usage: npm run step-survey -- [--every N | --all] [--lib NAME] [--jobs N]
 *                               [--json FILE] [--health] [--dir PATH]
 *
 *   --every N   take one file out of N, evenly spread (default 10)
 *   --all       every file (same as --every 1)
 *   --lib NAME  only libraries whose folder name contains NAME
 *   --jobs N    parallel processes (default: CPU count - 1)
 *   --json FILE write the per-file results
 *   --health    also compute watertightness and volume sanity (slower, see diagnostics.ts)
 *   --dir PATH  model folder (default public/models)
 *
 * It reports how many files load completely, partially or not at all, how many
 * faces were tessellated, which entity types are still unsupported, and the
 * slowest and largest files.
 */
import { fork } from "node:child_process";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyseSolids, parseStep, type SolidReport } from "../web/step-viewer/engine/index";
import { meshHealth, type MeshHealth } from "../web/step-viewer/engine/diagnostics";
import type { StepStats } from "../web/step-viewer/engine/types";

/** Outcome for one file. */
interface FileResult {
  path: string;
  bytes: number;
  ms: number;
  error?: string;
  stats?: StepStats;
  health?: MeshHealth;
  /** Solids whose volume looks wrong (see {@link flagSolids}). */
  flags?: string[];
  /** Solids the engine found inside-out and flipped. */
  flipped?: number;
}

const PROJECT_ROOT = fileURLToPath(new URL("..", import.meta.url));

function option(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

/** All `.step` files below `dir`, as paths relative to it, sorted. */
function listModels(dir: string, lib: string | undefined): string[] {
  const files: string[] = [];
  for (const folder of readdirSync(dir).sort()) {
    if (!folder.endsWith(".3dshapes") || (lib && !folder.includes(lib))) continue;
    for (const name of readdirSync(join(dir, folder)).sort()) {
      if (name.toLowerCase().endsWith(".step")) files.push(`${folder}/${name}`);
    }
  }
  return files;
}

/**
 * Volume sanity per solid. A solid whose triangle volume is not positive,
 * is a tiny fraction of its bounding box, or exceeds it, is leaking or
 * inside-out: the symptoms visible without a renderer. Thin solids (a sheet
 * of copper) legitimately fill little of their box, hence the low threshold.
 */
function flagSolids(reports: readonly SolidReport[]): string[] {
  const flags: string[] = [];
  for (const r of reports) {
    if (r.bboxVolume <= 0) continue;
    const ratio = r.volume / r.bboxVolume;
    const label = `#${r.solidId} (${r.faces} faces) volume/bbox ${ratio.toFixed(4)}`;
    if (r.volume <= 0) flags.push(`non-positive volume: ${label}`);
    else if (ratio > 1.001) flags.push(`volume exceeds bbox: ${label}`);
    else if (ratio < 0.002 && r.faces >= 6) flags.push(`near-zero volume: ${label}`);
  }
  return flags;
}

/** Processes one file; never throws. */
function processFile(dir: string, path: string, health: boolean): FileResult {
  const bytes = statSync(join(dir, path)).size;
  const start = performance.now();
  try {
    const text = readFileSync(join(dir, path), "utf8");
    const model = parseStep(text);
    const result: FileResult = { path, bytes, ms: performance.now() - start, stats: model.stats };
    if (health) {
      result.health = meshHealth(model);
      const reports = analyseSolids(text);
      result.flipped = reports.filter((r) => r.flipped).length;
      result.flags = flagSolids(reports);
    }
    return result;
  } catch (error) {
    return { path, bytes, ms: performance.now() - start, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Shard entry point: processes the files given by the parent and sends each
 * result as soon as it is ready. Per-file messages keep every message small and
 * make a crash lose one file, not the whole shard; the shard then disconnects
 * (flushing pending messages) instead of calling `process.exit`, which could
 * drop a large final message.
 */
function runShard(): void {
  const [dir, healthFlag, ...files] = process.argv.slice(3);
  for (const path of files) process.send?.(processFile(dir, path, healthFlag === "1"));
  process.disconnect?.();
}

function fmtMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}

function report(results: FileResult[], withHealth: boolean): void {
  const failed = results.filter((r) => r.error);
  const loaded = results.filter((r) => r.stats);
  const partial = loaded.filter((r) => (r.stats as StepStats).skipped > 0);
  const faces = loaded.reduce((sum, r) => sum + (r.stats as StepStats).faces, 0);
  const done = loaded.reduce((sum, r) => sum + (r.stats as StepStats).tessellated, 0);

  console.log(`\nFiles: ${results.length}`);
  console.log(`  complete: ${loaded.length - partial.length}`);
  console.log(`  partial (some faces skipped): ${partial.length}`);
  console.log(`  failed: ${failed.length}`);
  console.log(`Faces: ${done} / ${faces} tessellated (${faces ? ((done / faces) * 100).toFixed(2) : "0"}%)`);

  const unsupported = new Map<string, { faces: number; files: number }>();
  for (const r of loaded) {
    for (const [type, count] of Object.entries((r.stats as StepStats).unsupported)) {
      const entry = unsupported.get(type) ?? { faces: 0, files: 0 };
      entry.faces += count;
      entry.files++;
      unsupported.set(type, entry);
    }
  }
  if (unsupported.size > 0) {
    console.log("\nSkipped faces by cause:");
    for (const [type, { faces: n, files }] of [...unsupported].sort((a, b) => b[1].faces - a[1].faces).slice(0, 12)) {
      console.log(`  ${type.padEnd(34)} ${String(n).padStart(6)} faces in ${files} files`);
    }
  }
  if (failed.length > 0) {
    const reasons = new Map<string, number>();
    for (const r of failed) reasons.set(r.error as string, (reasons.get(r.error as string) ?? 0) + 1);
    console.log("\nFailures:");
    for (const [reason, n] of [...reasons].sort((a, b) => b[1] - a[1]).slice(0, 8)) console.log(`  ${n} x ${reason}`);
    for (const r of failed.slice(0, 5)) console.log(`    e.g. ${r.path}`);
  }

  console.log("\nSlowest files:");
  for (const r of [...results].sort((a, b) => b.ms - a.ms).slice(0, 10)) {
    console.log(`  ${fmtMs(r.ms).padStart(8)}  ${(r.bytes / 1024).toFixed(0).padStart(6)} KB  ${r.path}`);
  }
  console.log("\nLargest files:");
  for (const r of [...results].sort((a, b) => b.bytes - a.bytes).slice(0, 10)) {
    console.log(`  ${(r.bytes / 1048576).toFixed(1).padStart(6)} MB  ${fmtMs(r.ms).padStart(8)}  ${r.path}`);
  }
  const total = results.reduce((sum, r) => sum + r.ms, 0);
  console.log(`\nMean ${fmtMs(total / Math.max(results.length, 1))} per file, total CPU ${fmtMs(total)}`);

  if (withHealth) {
    const checked = results.filter((r) => r.health && r.stats && r.stats.skipped === 0);
    const watertight = checked.filter((r) => (r.health as MeshHealth).openEdges === 0 && (r.health as MeshHealth).nonManifoldEdges === 0);
    const invalid = checked.filter((r) => (r.health as MeshHealth).invalidNumbers > 0);
    const badVolume = checked.filter((r) => {
      const h = r.health as MeshHealth;
      return h.volume <= 0 || h.volume > h.bboxVolume * 1.001;
    });
    const edges = checked.reduce((s, r) => s + (r.health as MeshHealth).edges, 0);
    const open = checked.reduce((s, r) => s + (r.health as MeshHealth).openEdges, 0);
    const cracked = checked.filter((r) => (r.health as MeshHealth).crackEdges !== 0);
    console.log(`\nHealth (complete files only, ${checked.length}):`);
    console.log(`  watertight: ${watertight.length} (${((watertight.length / Math.max(checked.length, 1)) * 100).toFixed(1)}%)`);
    console.log(`  open edges: ${open} of ${edges} (${((open / Math.max(edges, 1)) * 100).toFixed(2)}%), T-junctions included`);
    console.log(`  files with real cracks (open edges not explained by T-junctions): ${cracked.length}`);
    for (const r of cracked.sort((a, b) => (b.health as MeshHealth).crackEdges - (a.health as MeshHealth).crackEdges).slice(0, 8)) {
      console.log(`    e.g. ${r.path}  cracks ${(r.health as MeshHealth).crackEdges}, open ${(r.health as MeshHealth).openEdges}`);
    }
    console.log(`  non-finite numbers: ${invalid.length} files`);
    console.log(`  whole-model volume <= 0 or larger than the bounding box: ${badVolume.length} files`);
    const flipped = checked.filter((r) => (r.flipped ?? 0) > 0);
    console.log(`  files with inside-out solids corrected by the engine: ${flipped.length}`);
    for (const r of flipped.slice(0, 10)) console.log(`    ${r.path}  (${r.flipped} solids)`);
    const flagged = checked.filter((r) => (r.flags ?? []).length > 0);
    console.log(`  files with flagged solid volumes (after correction): ${flagged.length}`);
    for (const r of flagged.slice(0, 40)) console.log(`    ${r.path}: ${(r.flags as string[]).slice(0, 2).join("; ")}`);
    if (flagged.length > 40) console.log("    ... (full list in the --json output)");
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dir = option(args, "--dir") ?? join(PROJECT_ROOT, "public", "models");
  const every = args.includes("--all") ? 1 : Math.max(1, Number.parseInt(option(args, "--every") ?? "10", 10) || 10);
  const health = args.includes("--health");
  const jobs = Math.max(1, Number.parseInt(option(args, "--jobs") ?? String(Math.max(cpus().length - 1, 1)), 10) || 1);

  const all = listModels(dir, option(args, "--lib"));
  const files = all.filter((_, index) => index % every === 0);
  if (files.length === 0) throw new Error(`No STEP file found in ${dir}.`);
  console.log(`Surveying ${files.length} of ${all.length} files with ${jobs} process(es)...`);

  const shards: string[][] = Array.from({ length: jobs }, () => []);
  // Round-robin keeps big and small files evenly spread over the shards.
  files.forEach((file, index) => shards[index % jobs].push(file));

  const started = performance.now();
  const collected: FileResult[] = [];
  await Promise.all(
    shards.map(
      (shard) =>
        new Promise<void>((resolve, reject) => {
          const child = fork(fileURLToPath(import.meta.url), ["--shard", dir, health ? "1" : "0", ...shard]);
          child.on("message", (message) => {
            collected.push(message as FileResult);
            if (collected.length % 500 === 0) console.log(`  ${collected.length} / ${files.length} files`);
          });
          child.on("error", reject);
          child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`Shard exited with code ${code}`))));
        }),
    ),
  );
  if (collected.length !== files.length) throw new Error(`Only ${collected.length} of ${files.length} results received.`);
  const results = collected.sort((a, b) => a.path.localeCompare(b.path));
  console.log(`Done in ${fmtMs(performance.now() - started)}.`);
  report(results, health);

  const jsonPath = option(args, "--json");
  if (jsonPath) {
    writeFileSync(jsonPath, JSON.stringify(results, null, 1) + "\n");
    console.log(`\nPer-file results written to ${jsonPath}`);
  }
}

if (process.argv[2] === "--shard") {
  runShard();
} else {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
