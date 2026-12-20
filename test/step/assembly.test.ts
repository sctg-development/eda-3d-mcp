/** Assembly handling: component placements, shared solids, and fallbacks. */
import { describe, expect, it } from "vitest";
import { parseStep } from "../../web/step-viewer/engine/index";
import { StepBuilder } from "./builder";
import { expectBox, expectSound } from "./helpers";

/** Adds a product definition with its shape; returns the ids needed to link it. */
function product(b: StepBuilder, name: string, representation: number): { definition: number; shape: number } {
  const context = b.add("APPLICATION_CONTEXT('')");
  const productId = b.add(`PRODUCT('${name}','${name}','',())`);
  const formation = b.add(`PRODUCT_DEFINITION_FORMATION('','',#${productId})`);
  const definitionContext = b.add(`PRODUCT_DEFINITION_CONTEXT('part definition',#${context},'design')`);
  const definition = b.add(`PRODUCT_DEFINITION('design','',#${formation},#${definitionContext})`);
  const shape = b.add(`PRODUCT_DEFINITION_SHAPE('','',#${definition})`);
  b.add(`SHAPE_DEFINITION_REPRESENTATION(#${shape},#${representation})`);
  return { definition, shape };
}

describe("assemblies", () => {
  it("places two instances of one component with rotation and translation", () => {
    const b = new StepBuilder();
    // Component: a 2x1x1 box in its own frame.
    const { solid } = b.box([0, 0, 0], [2, 1, 1]);
    const componentOrigin = b.placement([0, 0, 0]);
    const component = b.add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(#${componentOrigin},#${solid}),$)`);
    // Assembly frames: the root origin, a translation of 10 along x, and a quarter turn about z at (0, 5, 0).
    const origin = b.placement([0, 0, 0]);
    const shifted = b.placement([10, 0, 0]);
    const turned = b.placement([0, 5, 0], [0, 0, 1], [0, 1, 0]);
    const root = b.add(`SHAPE_REPRESENTATION('',(#${origin},#${shifted},#${turned}),$)`);
    const rootProduct = product(b, "ASSEMBLY", root);
    const componentProduct = product(b, "PART", component);

    for (const frame of [shifted, turned]) {
      const usage = b.add(`NEXT_ASSEMBLY_USAGE_OCCURRENCE('${frame}','','',#${rootProduct.definition},#${componentProduct.definition},$)`);
      const transformation = b.add(`ITEM_DEFINED_TRANSFORMATION('','',#${componentOrigin},#${frame})`);
      const relationship = b.add(
        `( REPRESENTATION_RELATIONSHIP('','',#${component},#${root}) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#${transformation}) SHAPE_REPRESENTATION_RELATIONSHIP() )`,
      );
      const placement = b.add(`PRODUCT_DEFINITION_SHAPE('Placement','',#${usage})`);
      b.add(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#${relationship},#${placement})`);
    }

    const model = parseStep(b.toString());
    expect(model.stats.solids).toBe(2);
    expect(model.stats.faces).toBe(12);
    expect(model.stats.tessellated).toBe(12);
    // Instance 1: x in [10, 12], y in [0, 1]. Instance 2: (x, y, z) -> (-y, 5 + x, z): x in [-1, 0], y in [5, 7].
    expectBox(model, [-1, 0, 0], [12, 7, 1]);
    expectSound(model);
  });

  it("shows unplaced solids at the origin when there is no product structure", () => {
    const b = new StepBuilder();
    b.box([0, 0, 0], [1, 1, 1]);
    b.box([5, 0, 0], [6, 1, 1]);
    const model = parseStep(b.toString());
    expect(model.stats.solids).toBe(2);
    expectBox(model, [0, 0, 0], [6, 1, 1]);
  });

  it("rejects text that is not a STEP file", () => {
    expect(() => parseStep("hello")).toThrow(/STEP/);
  });

  it("rejects a STEP file without any solid", () => {
    const b = new StepBuilder();
    b.point([0, 0, 0]);
    expect(() => parseStep(b.toString())).toThrow(/no solid/i);
  });
});
