/** Robustness guarantees: a file with a solid never makes `parseStep` throw, hang or emit NaN. */
import { describe, expect, it } from "vitest";
import { parseStep } from "../../web/step-viewer/engine/index";
import { StepBuilder } from "./builder";
import { expectSound } from "./helpers";

describe("robustness", () => {
  it("survives a face whose bounds reference missing entities", () => {
    const b = new StepBuilder();
    const faces = b.boxFaces([0, 0, 0], [1, 1, 1]);
    faces.push(b.add(`ADVANCED_FACE('',(#9999),#9998,.T.)`));
    b.solid(faces);
    const model = parseStep(b.toString());
    expect(model.stats.tessellated).toBe(6);
    expect(model.stats.skipped).toBe(1);
    expectSound(model);
  });

  it("survives a face without any bound", () => {
    const b = new StepBuilder();
    const faces = b.boxFaces([0, 0, 0], [1, 1, 1]);
    faces.push(b.face(b.plane([0, 0, 0], [0, 0, 1], [1, 0, 0]), []));
    b.solid(faces);
    const model = parseStep(b.toString());
    expect(model.stats.tessellated).toBe(6);
    expect(model.stats.skipped).toBe(1);
  });

  it("survives degenerate geometry (zero-length edges, repeated points)", () => {
    const b = new StepBuilder();
    const faces = b.boxFaces([0, 0, 0], [1, 1, 1]);
    faces.push(b.face(b.plane([0, 0, 0], [0, 0, 1], [1, 0, 0]), [b.polygonBound([[0, 0, 0], [0, 0, 0], [0, 0, 0]])]));
    b.solid(faces);
    const model = parseStep(b.toString());
    expect(model.stats.tessellated).toBeGreaterThanOrEqual(6);
    expectSound(model);
  });

  it("re-chains an edge loop whose orientation flags contradict its vertices", () => {
    const b = new StepBuilder();
    const faces = b.boxFaces([0, 0, 0], [1, 1, 1]);
    // A square whose edges are listed in order but with every second one flagged backwards.
    const pts: [number, number, number][] = [[2, 0, 0], [3, 0, 0], [3, 1, 0], [2, 1, 0]];
    const vertices = pts.map((p) => b.vertex(p));
    const edges = pts.map((p, i) => {
      const q = pts[(i + 1) % 4];
      return b.edge(vertices[i], vertices[(i + 1) % 4], b.line(p, [q[0] - p[0], q[1] - p[1], q[2] - p[2]]));
    });
    const bound = b.bound(edges.map((edge, i) => [edge, i % 2 === 0] as const));
    faces.push(b.face(b.plane([2, 0, 0], [0, 0, 1], [1, 0, 0]), [bound]));
    b.solid(faces);
    const model = parseStep(b.toString());
    expect(model.stats.skipped).toBe(0);
    expect(model.stats.tessellated).toBe(7);
    expectSound(model);
  });

  it("survives a style chain that refers to itself", () => {
    const b = new StepBuilder();
    const { solid } = b.box([0, 0, 0], [1, 1, 1]);
    const n = b.add(`PRESENTATION_STYLE_ASSIGNMENT((#${solid + 100}))`);
    b.add(`STYLED_ITEM('',(#${n}),#${solid})`);
    expect(() => parseStep(b.toString())).not.toThrow();
  });

  it("survives a truncated file that still holds a solid", () => {
    const b = new StepBuilder();
    b.box([0, 0, 0], [1, 1, 1]);
    const text = b.toString();
    const model = parseStep(text.slice(0, text.indexOf("ENDSEC;\nEND-ISO")) + "#9999=CARTESIAN_POINT('',(1.,");
    expect(model.stats.tessellated).toBe(6);
  });
});
