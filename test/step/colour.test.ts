/** Colour and opacity resolution: the style chain and its precedence rules. */
import { describe, expect, it } from "vitest";
import { parseStep } from "../../web/step-viewer/engine/index";
import { StepBuilder } from "./builder";
import { colourKey, expectSound } from "./helpers";

describe("colour chain", () => {
  it("uses the default colour when nothing paints the solid", () => {
    const b = new StepBuilder();
    b.box([0, 0, 0], [1, 1, 1]);
    const model = parseStep(b.toString());
    expect(model.meshes).toHaveLength(1);
    expect(model.meshes[0].color).toEqual([0.792, 0.82, 0.933]);
    expect(model.meshes[0].opacity).toBe(1);
    expectSound(model);
  });

  it("paints a whole solid through STYLED_ITEM -> ... -> COLOUR_RGB", () => {
    const b = new StepBuilder();
    const { solid } = b.box([0, 0, 0], [1, 1, 1]);
    b.paint(solid, [1, 0, 0]);
    const model = parseStep(b.toString());
    expect(model.meshes).toHaveLength(1);
    expect(colourKey(model.meshes[0].color)).toBe("1.00,0.00,0.00");
    expect(model.stats.skipped).toBe(0);
  });

  it("lets a face style beat the solid style and merges faces of equal colour", () => {
    const b = new StepBuilder();
    const { solid, faces } = b.box([0, 0, 0], [1, 1, 1]);
    b.paint(solid, [1, 0, 0]);
    b.paint(faces[1], [0, 1, 0]);
    b.paint(faces[2], [0, 1, 0]);
    const model = parseStep(b.toString());
    expect(model.meshes).toHaveLength(2);
    const byColour = new Map(model.meshes.map((m) => [colourKey(m.color), m.indices.length / 3]));
    expect(byColour.get("0.00,1.00,0.00")).toBe(4); // two painted faces, two triangles each
    expect(byColour.get("1.00,0.00,0.00")).toBe(8);
    expectSound(model);
  });

  it("lets OVER_RIDING_STYLED_ITEM beat an ordinary face style", () => {
    const b = new StepBuilder();
    const { solid, faces } = b.box([0, 0, 0], [1, 1, 1]);
    b.paint(solid, [1, 0, 0]);
    const plain = b.paint(faces[0], [0, 1, 0]);
    b.paint(faces[0], [0, 0, 1], { overrideOf: plain });
    const model = parseStep(b.toString());
    const colours = model.meshes.map((m) => colourKey(m.color)).sort();
    expect(colours).toEqual(["0.00,0.00,1.00", "1.00,0.00,0.00"]);
  });

  it("applies an override that targets the solid and is itself overridden per face", () => {
    const b = new StepBuilder();
    const { solid, faces } = b.box([0, 0, 0], [1, 1, 1]);
    const base = b.paint(solid, [0.2, 0.2, 0.2]);
    b.paint(solid, [1, 1, 0], { overrideOf: base });
    b.paint(faces[3], [0, 1, 1]);
    const model = parseStep(b.toString());
    const colours = model.meshes.map((m) => colourKey(m.color)).sort();
    expect(colours).toEqual(["0.00,1.00,1.00", "1.00,1.00,0.00"]);
  });

  it("separates meshes by opacity and reads SURFACE_STYLE_TRANSPARENT", () => {
    const b = new StepBuilder();
    const { solid, faces } = b.box([0, 0, 0], [1, 1, 1]);
    b.paint(solid, [1, 0, 0]);
    b.paint(faces[1], [1, 0, 0], { transparency: 0.25 });
    const model = parseStep(b.toString());
    expect(model.meshes).toHaveLength(2);
    const opacities = model.meshes.map((m) => m.opacity).sort();
    expect(opacities[0]).toBeCloseTo(0.75, 6);
    expect(opacities[1]).toBe(1);
    // Same colour, different opacity: two buckets, never blended.
    expect(model.meshes.every((m) => colourKey(m.color) === "1.00,0.00,0.00")).toBe(true);
  });
});
