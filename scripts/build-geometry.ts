/**
 * Measures every STEP file and draws its preview, so that the Worker never has to read one.
 *
 * Usage: npm run build-geometry -- [--jobs N] [--lib NAME] [--force]
 *
 *   --jobs N    parallel processes (default: half of the processors)
 *   --lib NAME  only the libraries whose folder name contains NAME
 *   --force     measure and draw again the files that did not change
 *
 * Writes `data/model-geometry.json` and `public/previews/<Library>.3dshapes/<File>.webp`. The first run reads the
 * whole library; later runs only read the files whose content changed.
 */
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { PROJECT_ROOT } from "./lib/config";
import { PREVIEW_HEIGHT, PREVIEW_WIDTH, renderPreview } from "./lib/render";
import { previewPath } from "../src/shared/paths";
import type { ModelGeometry } from "../src/shared/types";
import { parseStep } from "../web/step-viewer/engine/index";

const MODELS = join(PROJECT_ROOT, "public", "models");
const PREVIEWS = join(PROJECT_ROOT, "public", "previews");
const OUTPUT = join(PROJECT_ROOT, "data", "model-geometry.json");

/** Outcome for one file; `geometry` is missing when the engine cannot read it. */
interface Outcome {
  path: string;
  geometry?: ModelGeometry;
  error?: string;
}

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function digest(content: Buffer): string {
  return createHash("sha256").update(content).digest("hex").slice(0, 16);
}

/** Measures one file and writes its picture. Never throws: one bad file must not stop the library. */
async function processFile(path: string): Promise<Outcome> {
  try {
    const content = readFileSync(join(MODELS, path));
    const model = parseStep(content.toString("utf8"));
    const box = model.stats.bbox;
    if (!box) return { path, error: "no visible face" };
    // A micrometre is far below the tolerance of any package; more digits would only make the file larger.
    const round = (values: readonly number[]) => values.map((v) => Math.round(v * 1000) / 1000 + 0) as [number, number, number];
    const geometry: ModelGeometry = { digest: digest(content), min: round(box.min), max: round(box.max) };
    // Faces that the engine cannot draw may hide the real outside: say it rather than give a wrong size.
    if (model.stats.skipped > 0) geometry.incomplete = true;
    const picture = renderPreview(model);
    if (picture) {
      const target = join(PREVIEWS, previewPath(path));
      mkdirSync(dirname(target), { recursive: true });
      // Lossless WebP: on these flat drawings it is smaller than PNG, AVIF and lossy WebP (see docs/data-pipeline.md).
      const raw = { width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT, channels: 3 } as const;
      writeFileSync(target, await sharp(picture, { raw }).webp({ lossless: true, effort: 6 }).toBuffer());
    }
    return { path, geometry };
  } catch (error) {
    return { path, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Child process: receives paths one by one, so a slow file never holds back a whole list. */
function runChild(): void {
  process.on("message", (path: string) => void processFile(path).then((outcome) => process.send?.(outcome)));
}

/** Shares the files between `jobs` children and collects the results. */
async function runAll(files: readonly string[], jobs: number): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(jobs, files.length) }, () =>
      new Promise<void>((resolve, reject) => {
        const child = fork(fileURLToPath(import.meta.url), ["--child"]);
        const feed = (): void => {
          if (next < files.length) child.send(files[next++] as string);
          else child.disconnect();
        };
        child.on("message", (message) => {
          outcomes.push(message as Outcome);
          if (outcomes.length % 500 === 0) console.log(`  ${outcomes.length} / ${files.length}`);
          feed();
        });
        child.on("error", reject);
        child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`A child process stopped with code ${code}`))));
        feed();
      }),
    ),
  );
  return outcomes;
}

async function main(): Promise<void> {
  const only = option("--lib");
  const jobs = Math.max(1, Number.parseInt(option("--jobs") ?? "", 10) || Math.ceil(cpus().length / 2));
  const known = existsSync(OUTPUT) ? (JSON.parse(readFileSync(OUTPUT, "utf8")) as Record<string, ModelGeometry>) : {};

  const all = readdirSync(MODELS)
    .filter((folder) => folder.endsWith(".3dshapes"))
    .flatMap((folder) => readdirSync(join(MODELS, folder)).filter((file) => /\.step$/i.test(file)).map((file) => `${folder}/${file}`))
    .sort();
  const files = all.filter((path) => {
    if (only && !(path.split("/")[0] as string).includes(only)) return false;
    if (process.argv.includes("--force") || !existsSync(join(PREVIEWS, previewPath(path)))) return true;
    return known[path]?.digest !== digest(readFileSync(join(MODELS, path)));
  });
  console.log(`${files.length} of ${all.length} models to measure, ${jobs} process(es).`);

  const outcomes = files.length > 0 ? await runAll(files, jobs) : [];
  const failed = outcomes.filter((outcome) => !outcome.geometry);
  for (const { path, geometry } of outcomes) {
    if (geometry) known[path] = geometry;
    else delete known[path];
  }

  // Forget the models that left the library, with their pictures.
  const present = new Set(all);
  for (const path of Object.keys(known)) {
    if (present.has(path)) continue;
    delete known[path];
    rmSync(join(PREVIEWS, previewPath(path)), { force: true });
  }

  // One model per line: a change of the library stays readable in a diff.
  const lines = Object.keys(known).sort().map((path) => `${JSON.stringify(path)}: ${JSON.stringify(known[path])}`);
  writeFileSync(OUTPUT, `{\n${lines.join(",\n")}\n}\n`);
  console.log(`Measured ${outcomes.length - failed.length}, failed ${failed.length}, incomplete ${Object.values(known).filter((g) => g.incomplete).length}.`);
  for (const { path, error } of failed.slice(0, 20)) console.log(`  ${path}: ${error}`);
}

if (process.argv[2] === "--child") {
  runChild();
} else {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
