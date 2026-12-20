/** Geometry coverage: one minimal solid per surface kind, checked against closed-form volumes. */
import { describe, expect, it } from "vitest";
import { meshHealth } from "../../web/step-viewer/engine/diagnostics";
import { analyseSolids, parseStep } from "../../web/step-viewer/engine/index";
import { StepBuilder, lathe } from "./builder";
import { expectBox, expectSound, surfaceArea } from "./helpers";

/** Volume of a frustum of radii r0 and r1 over height h. */
const frustum = (r0: number, r1: number, h: number): number => (Math.PI * h * (r0 * r0 + r0 * r1 + r1 * r1)) / 3;

describe("surface kinds", () => {
  it("tessellates a box exactly", () => {
    const b = new StepBuilder();
    b.box([0, 0, 0], [2, 3, 4]);
    const model = parseStep(b.toString());
    expect(model.stats).toMatchObject({ faces: 6, tessellated: 6, skipped: 0, solids: 1, triangles: 12 });
    expectBox(model, [0, 0, 0], [2, 3, 4]);
    const health = meshHealth(model);
    expect(health.volume).toBeCloseTo(24, 6);
    expect(health.openEdges).toBe(0);
    expectSound(model);
  });

  it("tessellates a cone (CONICAL_SURFACE)", () => {
    const b = new StepBuilder();
    // Radius 3 at z=0 to radius 1 at z=4: semi-angle atan(-0.5).
    const cone = b.add(`CONICAL_SURFACE('',#${b.placement([0, 0, 0])},3.,${Math.atan(-0.5)})`);
    lathe(b, cone, [0, 3], [4, 1], b.line([3, 0, 0], [-2, 0, 4]));
    const model = parseStep(b.toString());
    expect(model.stats).toMatchObject({ faces: 3, tessellated: 3, skipped: 0 });
    expectBox(model, [-3, -3, 0], [3, 3, 4], 0.02);
    const health = meshHealth(model);
    expect(health.volume / frustum(3, 1, 4)).toBeGreaterThan(0.98);
    expect(health.volume / frustum(3, 1, 4)).toBeLessThanOrEqual(1.0001);
    expect(health.openEdges).toBe(0);
    expectSound(model);
  });

  it("tessellates a sphere zone (SPHERICAL_SURFACE) with a circular seam", () => {
    const b = new StepBuilder();
    const radius = 5;
    const sphere = b.add(`SPHERICAL_SURFACE('',#${b.placement([0, 0, 0])},${radius}.)`);
    // Meridian in the XZ plane: circle with local y = +z.
    const meridian = b.circle(b.placement([0, 0, 0], [0, -1, 0], [1, 0, 0]), radius);
    lathe(b, sphere, [-3, 4], [4, 3], meridian);
    const model = parseStep(b.toString());
    expect(model.stats).toMatchObject({ faces: 3, tessellated: 3, skipped: 0 });
    const expected = Math.PI * (radius * radius * 7 - (4 ** 3 + 3 ** 3) / 3);
    const health = meshHealth(model);
    expect(health.volume / expected).toBeGreaterThan(0.97);
    expect(health.volume / expected).toBeLessThanOrEqual(1.0001);
    // The zone bulges to the full sphere radius at the equator (z = 0).
    expectBox(model, [-5, -5, -3], [5, 5, 4], 0.1);
    expectSound(model);
  });

  it("tessellates a surface of revolution (SURFACE_OF_REVOLUTION)", () => {
    const b = new StepBuilder();
    const profile = b.line([3, 0, 0], [-2, 0, 4]);
    const axis = b.add(`AXIS1_PLACEMENT('',#${b.point([0, 0, 0])},#${b.direction([0, 0, 1])})`);
    const revolution = b.add(`SURFACE_OF_REVOLUTION('',#${profile},#${axis})`);
    lathe(b, revolution, [0, 3], [4, 1], profile);
    const model = parseStep(b.toString());
    expect(model.stats).toMatchObject({ faces: 3, tessellated: 3, skipped: 0 });
    expect(meshHealth(model).volume / frustum(3, 1, 4)).toBeGreaterThan(0.98);
    expectBox(model, [-3, -3, 0], [3, 3, 4], 0.02);
    expectSound(model);
  });

  it("tessellates a rational B-spline surface (complex entity with weights)", () => {
    const b = new StepBuilder();
    const [p00, p01, p10, p11] = [[0, 0, 0], [0, 1, 0], [1, 0, 0], [1, 1, 0]].map((p) => b.point(p as [number, number, number]));
    const surface = b.add(
      `( BOUNDED_SURFACE() B_SPLINE_SURFACE(1,1,((#${p00},#${p01}),(#${p10},#${p11})),.UNSPECIFIED.,.F.,.F.,.F.) ` +
        `B_SPLINE_SURFACE_WITH_KNOTS((2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.) GEOMETRIC_REPRESENTATION_ITEM() ` +
        `RATIONAL_B_SPLINE_SURFACE(((1.,2.),(2.,1.))) REPRESENTATION_ITEM('') SURFACE() )`,
    );
    const face = b.face(surface, [b.polygonBound([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]])]);
    b.solid([face]);
    const model = parseStep(b.toString());
    expect(model.stats).toMatchObject({ faces: 1, tessellated: 1, skipped: 0 });
    expect(surfaceArea(model)).toBeCloseTo(1, 4);
    expectBox(model, [0, 0, 0], [1, 1, 0]);
    expectSound(model);
  });

  it("tessellates a linear extrusion (SURFACE_OF_LINEAR_EXTRUSION) over a circle", () => {
    const b = new StepBuilder();
    const base = b.circle(b.placement([0, 0, 0]), 2);
    const extrusion = b.add(`SURFACE_OF_LINEAR_EXTRUSION('',#${base},#${b.add(`VECTOR('',#${b.direction([0, 0, 1])},3.)`)})`);
    const seam = b.line([2, 0, 0], [0, 0, 1]);
    const v0 = b.vertex([2, 0, 0]);
    const v1 = b.vertex([2, 0, 3]);
    const c0 = b.edge(v0, v0, b.circle(b.placement([0, 0, 0]), 2));
    const c1 = b.edge(v1, v1, b.circle(b.placement([0, 0, 3]), 2));
    const s = b.edge(v0, v1, seam);
    const side = b.face(extrusion, [b.bound([[c0, true], [s, true], [c1, false], [s, false]])]);
    b.solid([side]);
    const model = parseStep(b.toString());
    expect(model.stats).toMatchObject({ faces: 1, tessellated: 1, skipped: 0 });
    expect(surfaceArea(model) / (2 * Math.PI * 2 * 3)).toBeGreaterThan(0.99);
    expectSound(model);
  });

  it("tessellates a seamless cylindrical band bounded by two circles", () => {
    const b = new StepBuilder();
    const cylinder = b.add(`CYLINDRICAL_SURFACE('',#${b.placement([0, 0, 0])},2.)`);
    const v0 = b.vertex([2, 0, 0]);
    const v1 = b.vertex([2, 0, 3]);
    const c0 = b.edge(v0, v0, b.circle(b.placement([0, 0, 0]), 2));
    const c1 = b.edge(v1, v1, b.circle(b.placement([0, 0, 3]), 2));
    const band = b.face(cylinder, [b.bound([[c0, true]]), b.bound([[c1, false]], true)]);
    b.solid([band]);
    const model = parseStep(b.toString());
    expect(model.stats).toMatchObject({ faces: 1, tessellated: 1, skipped: 0 });
    expect(surfaceArea(model) / (2 * Math.PI * 2 * 3)).toBeGreaterThan(0.99);
    expectSound(model);
  });

  it("reports a face enclosing no area as tessellated with nothing to draw", () => {
    const b = new StepBuilder();
    const faces = b.boxFaces([0, 0, 0], [1, 1, 1]);
    faces.push(b.face(b.plane([0, 0, 0], [0, 0, 1], [1, 0, 0]), [b.polygonBound([[0, 0, 0], [1, 0, 0], [2, 0, 0], [1, 0, 0]])]));
    b.solid(faces);
    const model = parseStep(b.toString());
    expect(model.stats.skipped).toBe(0);
    expect(model.stats.triangles).toBe(12);
  });

  it("skips a face with an unknown surface, counts it, and keeps the rest", () => {
    const b = new StepBuilder();
    const faces = b.boxFaces([0, 0, 0], [1, 1, 1]);
    const mystery = b.add("MYSTERY_SURFACE('')");
    faces.push(b.face(mystery, [b.polygonBound([[2, 0, 0], [3, 0, 0], [3, 1, 0], [2, 1, 0]])]));
    b.solid(faces);
    const model = parseStep(b.toString());
    expect(model.stats.faces).toBe(7);
    expect(model.stats.tessellated).toBe(6);
    expect(model.stats.skipped).toBe(1);
    expect(model.stats.unsupported).toEqual({ MYSTERY_SURFACE: 1 });
    expectSound(model);
  });

  it("repairs a solid whose faces are inside-out", () => {
    const b = new StepBuilder();
    b.box([0, 0, 0], [2, 3, 4], true);
    const text = b.toString();
    expect(analyseSolids(text)[0].flipped).toBe(true);
    const model = parseStep(text);
    expect(meshHealth(model).volume).toBeCloseTo(24, 6);
    expectSound(model);
  });

  it("leaves a correctly oriented solid alone", () => {
    const b = new StepBuilder();
    b.box([0, 0, 0], [2, 3, 4]);
    expect(analyseSolids(b.toString())[0].flipped).toBe(false);
  });
});
