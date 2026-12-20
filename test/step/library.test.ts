/**
 * Real KiCad models: guards the colour, assembly and geometry paths against the
 * files they were written for. Skipped when `public/models` has not been synced.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { meshHealth } from "../../web/step-viewer/engine/diagnostics";
import { parseStep, transferablesOf } from "../../web/step-viewer/engine/index";
import { colourKey, expectBox, expectSound } from "./helpers";

const MODELS = join(__dirname, "..", "..", "public", "models");
const available = existsSync(join(MODELS, "Capacitor_SMD.3dshapes", "C_0603_1608Metric.step"));

/** Parses a library file. */
const load = (path: string) => parseStep(readFileSync(join(MODELS, path), "utf8"));

describe.skipIf(!available)("library models", () => {
  it("C_0603: per-face colours give a body and terminals", () => {
    const model = load("Capacitor_SMD.3dshapes/C_0603_1608Metric.step");
    expect(model.stats).toMatchObject({ faces: 28, tessellated: 28, skipped: 0 });
    expect(new Set(model.meshes.map((m) => colourKey(m.color)))).toEqual(new Set(["0.82,0.82,0.78", "0.38,0.27,0.22"]));
    // 1.6 x 0.8 footprint, 0.8 high.
    expectBox(model, [-0.8, -0.4, 0], [0.8, 0.4, 0.8], 0.01);
    expectSound(model);
  });

  it("USB-C receptacle: 36 solids, several colours, (almost) every face", () => {
    const model = load("Connector_USB.3dshapes/USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal.step");
    expect(model.stats.solids).toBe(36);
    expect(model.meshes.length).toBeGreaterThanOrEqual(3);
    expect(model.stats.skipped).toBe(0);
    expect(model.stats.tessellated).toBe(model.stats.faces);
    expectSound(model);
  });

  it("assembly with placements: Transformer_NF_ETAL_P1165", () => {
    const model = load("Transformer_THT.3dshapes/Transformer_NF_ETAL_P1165.step");
    expect(model.stats.solids).toBeGreaterThan(1);
    expect(model.stats.skipped).toBe(0);
    const box = model.stats.bbox!;
    // A THT transformer: tens of millimetres, not metres and not a point.
    for (let k = 0; k < 3; k++) expect(box.max[k] - box.min[k]).toBeGreaterThan(1);
    for (let k = 0; k < 3; k++) expect(box.max[k] - box.min[k]).toBeLessThan(100);
    expectSound(model);
  });

  it.each([
    ["sphere", "LED_THT.3dshapes/LED_D10.0mm.step"],
    ["cone", "Capacitor_THT.3dshapes/C_Disc_D3.0mm_W2.0mm_P2.50mm.step"],
    ["revolution", "Diode_SMD.3dshapes/D_MELF.step"],
    ["rational B-spline", "LED_THT.3dshapes/LED_Oval_W5.2mm_H3.8mm.step"],
    ["torus fillets", "Varistor.3dshapes/RV_Disc_D9mm_W4.5mm_P5mm.step"],
    ["SHELL_BASED_SURFACE_MODEL", "OptoDevice.3dshapes/R_LDR_5.2x5.2mm_P3.5mm_Horizontal.step"],
    ["hyperbola edges", "Connector_Coaxial.3dshapes/LEMO-EPG.00.302.NLN.step"],
    ["parabola edges", "Button_Switch_SMD.3dshapes/SW_SPST_Panasonic_EVQPL_3PL_5PL_PT_A15.step"],
  ])("%s: %s tessellates completely", (_kind, path) => {
    if (!existsSync(join(MODELS, path))) return;
    const model = load(path);
    expect(model.stats.skipped).toBe(0);
    expect(model.stats.triangles).toBeGreaterThan(0);
    expectSound(model);
  });

  it("a model with SURFACE_STYLE_TRANSPARENT keeps an opacity below one", () => {
    const path = "Sensor_Distance.3dshapes/ST_VL53L1x.step";
    if (!existsSync(join(MODELS, path))) return;
    const model = load(path);
    expect(model.meshes.some((m) => m.opacity < 1)).toBe(true);
  });

  it("returns buffers that can be transferred to the main thread", () => {
    const model = load("Capacitor_SMD.3dshapes/C_0603_1608Metric.step");
    const buffers = transferablesOf(model);
    expect(buffers).toHaveLength(model.meshes.length * 3);
    expect(new Set(buffers).size).toBe(buffers.length);
  });

  it("a closed library part has a positive volume inside its bounding box", () => {
    const health = meshHealth(load("Capacitor_SMD.3dshapes/C_0603_1608Metric.step"));
    expect(health.volume).toBeGreaterThan(0);
    expect(health.volume).toBeLessThanOrEqual(health.bboxVolume * 1.001);
  });
});
