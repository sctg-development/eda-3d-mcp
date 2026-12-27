import { describe, expect, it } from "vitest";
import { parseFootprint } from "../src/shared/footprint";
import { encodeModelPath, isValidModelPath } from "../src/shared/paths";

const SAMPLE = `(footprint "C_1206_3216Metric"
  (version 20240108)
  (descr "Capacitor SMD 1206 (3216 Metric), square (rectangular) end terminal, IPC_7351 nominal")
  (tags "capacitor")
  (model "\${KICAD9_3DMODEL_DIR}/Capacitor_SMD.3dshapes/C_1206_3216Metric.wrl"
    (offset (xyz 0 0 0))
  )
  (model "\${KICAD9_3DMODEL_DIR}/Capacitor_SMD.3dshapes/C_1206_3216Metric.step")
)`;

describe("parseFootprint", () => {
  it("extracts name, description, tags and normalised model paths", () => {
    const info = parseFootprint(SAMPLE, "fallback");
    expect(info.name).toBe("C_1206_3216Metric");
    expect(info.description).toContain("Capacitor SMD 1206");
    expect(info.tags).toEqual(["capacitor"]);
    expect(info.modelPaths).toEqual([
      "Capacitor_SMD.3dshapes/C_1206_3216Metric.step",
      "Capacitor_SMD.3dshapes/C_1206_3216Metric.step",
    ]);
  });

  it("falls back gracefully on a bare footprint", () => {
    const info = parseFootprint("(module Foo (layer F.Cu))", "fallback");
    expect(info).toEqual({ name: "Foo", description: "", tags: [], modelPaths: [], models: [] });
  });
});

describe("model paths", () => {
  it("accepts the canonical shape", () => {
    expect(isValidModelPath("Capacitor_SMD.3dshapes/C_1206_3216Metric.step")).toBe(true);
  });

  it.each(["../etc/passwd", "/abs/x.step", "a.3dshapes/../b.step", "a.3dshapes/b.wrl", "x/y.step", "a.3dshapes//b.step"])(
    "rejects %s",
    (path) => expect(isValidModelPath(path)).toBe(false),
  );

  it("percent-encodes segments but keeps the separator", () => {
    expect(encodeModelPath("A+B.3dshapes/C D.step")).toBe("A%2BB.3dshapes/C%20D.step");
  });
});
