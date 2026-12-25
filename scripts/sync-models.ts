/**
 * Copies the STEP files of a local kicad-packages3D clone into `public/models`.
 *
 * Usage: npm run sync-models -- <path-to-kicad-packages3D> [--clean]
 *
 * Only `*.step` files inside `*.3dshapes` folders are copied, together with the
 * repository LICENSE.md, which must be redistributed next to the models.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { PROJECT_ROOT } from "./lib/config";

/** Models drawn for this project: they have no upstream copy, so `--clean` must never delete them. */
const CUSTOM_LIBRARY = "SCTG_Custom.3dshapes";
/** Cloudflare Workers static assets: hard per-file limit. */
const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Cloudflare Workers Free: maximum number of static asset files per version. */
const MAX_FILES_FREE_PLAN = 20_000;

function main(): void {
  const args = process.argv.slice(2);
  const source = args.find((arg) => !arg.startsWith("--"));
  if (!source || !existsSync(source)) {
    console.error("Usage: npm run sync-models -- <path-to-kicad-packages3D> [--clean]");
    process.exit(1);
  }
  const destinationRoot = join(PROJECT_ROOT, "public", "models");
  mkdirSync(destinationRoot, { recursive: true });

  if (args.includes("--clean")) {
    // Only remove the folders copied from KiCad, never the .gitkeep placeholder nor our own models.
    for (const entry of readdirSync(destinationRoot, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.endsWith(".3dshapes") && entry.name !== CUSTOM_LIBRARY) {
        rmSync(join(destinationRoot, entry.name), { recursive: true, force: true });
      }
    }
  }

  let count = 0;
  let totalBytes = 0;
  let largest = 0;
  const oversized: string[] = [];

  for (const directory of readdirSync(source, { withFileTypes: true })) {
    if (!directory.isDirectory() || !directory.name.endsWith(".3dshapes")) continue;
    const targetDirectory = join(destinationRoot, directory.name);
    mkdirSync(targetDirectory, { recursive: true });

    for (const file of readdirSync(join(source, directory.name))) {
      if (!file.toLowerCase().endsWith(".step")) continue;
      const from = join(source, directory.name, file);
      const size = statSync(from).size;
      if (size > MAX_FILE_BYTES) {
        oversized.push(`${directory.name}/${file}`);
        continue;
      }
      copyFileSync(from, join(targetDirectory, file));
      count++;
      totalBytes += size;
      largest = Math.max(largest, size);
    }
  }

  const license = join(source, "LICENSE.md");
  if (existsSync(license)) copyFileSync(license, join(destinationRoot, "LICENSE.md"));
  else console.warn("WARNING: LICENSE.md not found in the source folder; add it manually before publishing.");

  console.log(`Copied ${count} STEP files (${(totalBytes / 1024 / 1024).toFixed(0)} MiB, largest ${(largest / 1024 / 1024).toFixed(1)} MiB).`);
  if (oversized.length > 0) console.warn(`Skipped ${oversized.length} file(s) over 25 MiB:\n  ${oversized.join("\n  ")}`);
  if (count > MAX_FILES_FREE_PLAN) console.warn(`WARNING: ${count} files exceeds the Workers Free limit of ${MAX_FILES_FREE_PLAN}.`);
}

main();
