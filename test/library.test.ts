import { describe, expect, it } from "vitest";
import { lookupModelRecord, matchFootprints, splitFootprintId, type ReadAsset } from "../src/library";
import { parseFootprint } from "../src/shared/footprint";
import { shardPath } from "../src/shared/shards";
import type { FootprintRecord } from "../src/shared/types";

/** Asset store in memory, which also counts the files read. */
function store(kind: "footprints" | "models", records: Record<string, unknown>): { read: ReadAsset; reads: string[] } {
  const files = new Map<string, Record<string, unknown>>();
  for (const [key, record] of Object.entries(records)) {
    const file = shardPath(kind, key);
    files.set(file, { ...files.get(file), [key.toLowerCase()]: record });
  }
  const reads: string[] = [];
  const read: ReadAsset = async (path) => {
    reads.push(path);
    const content = files.get(path);
    return content ? new Response(JSON.stringify(content)) : null;
  };
  return { read, reads };
}

const footprint = (library: string, name: string, path: string | null): FootprintRecord => ({ library, name, models: [{ path }] });

describe("library lookups", () => {
  it("finds a file whatever the case of the name", () => {
    expect(shardPath("models", "A.3dshapes/B.step")).toBe(shardPath("models", "a.3dshapes/b.STEP"));
    expect(shardPath("models", "x")).toMatch(/^library\/models\/[0-3][0-9a-f]\.json$/);
  });

  it("returns a model by its path", async () => {
    const { read } = store("models", { "L.3dshapes/M.step": { path: "L.3dshapes/M.step" } });
    expect((await lookupModelRecord(read, "l.3dshapes/m.step"))?.path).toBe("L.3dshapes/M.step");
    expect(await lookupModelRecord(read, "L.3dshapes/Other.step")).toBeNull();
  });

  it("prefers the library asked for, and accepts a footprint copied into another one", async () => {
    const { read } = store("footprints", { Part: [footprint("One", "Part", "a"), footprint("Two", "Part", "b")] });
    const [two, copied, bare] = await matchFootprints(read, ["Two:Part", "MyProject:Part", "part"]);
    expect(two?.record?.library).toBe("Two");
    expect(copied?.record?.library).toBe("One");
    expect(bare?.status).toBe("found");
  });

  it("tells apart a missing model, a footprint without model, and an unknown name", async () => {
    const { read } = store("footprints", { Lost: [footprint("L", "Lost", null)], Hole: [{ library: "L", name: "Hole", models: [] }] });
    const statuses = (await matchFootprints(read, ["Lost", "Hole", "Nobody", "constructor", "__proto__"])).map((m) => m.status);
    expect(statuses).toEqual(["missing_model", "no_model", "unknown", "unknown", "unknown"]);
  });

  it("reads each file once for a whole board", async () => {
    const { read, reads } = store("footprints", {});
    await matchFootprints(read, Array.from({ length: 200 }, (_, i) => `L:Part${i % 150}`));
    expect(new Set(reads).size).toBe(reads.length);
    expect(reads.length).toBeLessThanOrEqual(64);
  });

  it("splits the library from the name", () => {
    expect(splitFootprintId("Lib:Name")).toEqual({ library: "Lib", name: "Name" });
    expect(splitFootprintId("Name")).toEqual({ library: null, name: "Name" });
  });
});

describe("placement of the models in a footprint", () => {
  it("keeps what differs from the neutral placement, for each model", () => {
    const text = `(footprint "F"
      (model "\${KICAD10_3DMODEL_DIR}/L.3dshapes/A.wrl" (offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 -90)))
      (model "\${KICAD10_3DMODEL_DIR}/L.3dshapes/B.step" (offset (xyz 1.5 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0))))`;
    expect(parseFootprint(text, "F").models).toEqual([
      { path: "L.3dshapes/A.step", rotate: [0, 0, -90] },
      { path: "L.3dshapes/B.step", offset: [1.5, 0, 0] },
    ]);
  });
});
