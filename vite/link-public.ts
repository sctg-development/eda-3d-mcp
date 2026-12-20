/**
 * Vite plugin that exposes `publicDir` in the build output without copying it.
 *
 * Why: `public/models` holds the whole KiCad 3D library (several GB, 7,000+
 * files). Vite's own `copyPublicDir` would duplicate it on every build. Hard
 * links make the files appear in `dist/client` at no cost in time or disk space,
 * and `wrangler deploy` uploads them like regular assets. Removing the output
 * folder only removes the links, never the originals.
 */
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";

/**
 * Recursively links every file of `from` into `to`.
 *
 * @param from Source directory (must exist).
 * @param to Destination directory (created when missing).
 * @returns Number of files linked or copied. Files that already exist in `to`
 *   are kept: a build artifact always wins over a public file of the same name.
 */
function linkTree(from: string, to: string): number {
  mkdirSync(to, { recursive: true });
  let count = 0;
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    const target = join(to, entry.name);
    if (entry.isDirectory()) {
      count += linkTree(source, target);
    } else if (!existsSync(target)) {
      try {
        linkSync(source, target);
      } catch {
        // Hard links fail across file systems (EXDEV): fall back to a real copy.
        copyFileSync(source, target);
      }
      count++;
    }
  }
  return count;
}

/**
 * Creates the plugin. It only acts on the `client` environment of a build; the
 * dev server keeps serving `publicDir` straight from disk.
 */
export function linkPublicDir(): Plugin {
  let publicDir = "";
  return {
    name: "link-public-dir",
    apply: "build",
    applyToEnvironment: (environment) => environment.name === "client",
    configResolved(config) {
      publicDir = config.publicDir;
    },
    closeBundle() {
      const outDir = resolve(this.environment.config.root, this.environment.config.build.outDir);
      if (!publicDir || !existsSync(publicDir)) return;
      const count = linkTree(publicDir, outDir);
      this.environment.logger.info(`link-public-dir: ${count} file(s) from ${publicDir} linked into ${outDir}`);
    },
  };
}
