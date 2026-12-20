/** Shared assertions of the STEP engine tests. */
import { expect } from "vitest";
import { meshHealth } from "../../web/step-viewer/engine/diagnostics";
import type { StepModel } from "../../web/step-viewer/engine/types";

/** Colour of a mesh as a rounded `"r,g,b"` string, for compact comparisons. */
export function colourKey(color: readonly number[]): string {
  return color.map((c) => c.toFixed(2)).join(",");
}

/** Asserts the structural invariants every model must satisfy: finite numbers, valid indices, unit normals. */
export function expectSound(model: StepModel): void {
  expect(meshHealth(model).invalidNumbers).toBe(0);
  for (const mesh of model.meshes) {
    const vertices = mesh.positions.length / 3;
    expect(mesh.normals.length).toBe(mesh.positions.length);
    expect(mesh.indices.length % 3).toBe(0);
    expect(mesh.indices.length).toBeGreaterThan(0);
    for (let i = 0; i < mesh.indices.length; i++) if (mesh.indices[i] >= vertices) throw new Error(`index ${mesh.indices[i]} out of range`);
    for (let i = 0; i < mesh.normals.length; i += 3) {
      const length = Math.hypot(mesh.normals[i], mesh.normals[i + 1], mesh.normals[i + 2]);
      if (Math.abs(length - 1) > 1e-3) throw new Error(`normal ${i / 3} has length ${length}`);
    }
  }
}

/** Total triangle area of a model. */
export function surfaceArea(model: StepModel): number {
  let area = 0;
  for (const { positions: p, indices } of model.meshes) {
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
      const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
      area += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    }
  }
  return area;
}

/** Asserts a bounding box within `tolerance` of the expected corners. */
export function expectBox(model: StepModel, min: readonly number[], max: readonly number[], tolerance = 1e-3): void {
  const box = model.stats.bbox;
  expect(box).not.toBeNull();
  for (let k = 0; k < 3; k++) {
    expect(box!.min[k]).toBeCloseTo(min[k], -Math.log10(tolerance));
    expect(box!.max[k]).toBeCloseTo(max[k], -Math.log10(tolerance));
  }
}
