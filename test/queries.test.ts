/**
 * Sanity checks of the multilingual relevance dataset (`fixtures/search-queries.json`).
 *
 * The dataset is only useful if it stays consistent with the library, so these
 * tests guard its shape and, when `public/models` has been synced, that every
 * expected model still exists (a KiCad release may rename or drop files).
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import cases from "./fixtures/search-queries.json";

interface QueryCase {
  id: string;
  lang: string;
  category: string;
  query: string;
  relevant: string[];
}

const dataset = cases as QueryCase[];
const MODELS_DIR = join(__dirname, "..", "public", "models");

describe("search relevance dataset", () => {
  it("has the expected number of queries per language", () => {
    const counts: Record<string, number> = {};
    for (const c of dataset) counts[c.lang] = (counts[c.lang] ?? 0) + 1;
    expect(counts).toEqual({ en: 100, fr: 100, es: 10, it: 10 });
  });

  it("has unique ids and no duplicate query within a language", () => {
    expect(new Set(dataset.map((c) => c.id)).size).toBe(dataset.length);
    expect(new Set(dataset.map((c) => `${c.lang}:${c.query.toLowerCase()}`)).size).toBe(dataset.length);
  });

  it("gives every query at least one well-formed expected model", () => {
    for (const c of dataset) {
      expect(c.query.trim(), c.id).not.toBe("");
      expect(c.relevant.length, c.id).toBeGreaterThan(0);
      for (const path of c.relevant) expect(path, c.id).toMatch(/^[^/]+\.3dshapes\/[^/]+\.step$/);
    }
  });

  // public/models is git-ignored: skip rather than fail on a fresh checkout.
  it.skipIf(!existsSync(MODELS_DIR))("only expects models that exist in public/models", () => {
    const missing = dataset.flatMap((c) =>
      c.relevant.filter((path) => !existsSync(join(MODELS_DIR, path))).map((path) => `${c.id}: ${path}`),
    );
    expect(missing).toEqual([]);
  });
});
