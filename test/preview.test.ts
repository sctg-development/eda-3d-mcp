import { describe, expect, it } from "vitest";
import { PREVIEW_HEIGHT, PREVIEW_WIDTH, renderPreview } from "../scripts/lib/render";
import type { StepMesh, StepModel } from "../web/step-viewer/engine/types";

/** Horizontal square of side 2 at the height z, facing up. */
function square(z: number, color: [number, number, number]): StepMesh {
  return {
    positions: Float32Array.from([-1, -1, z, 1, -1, z, 1, 1, z, -1, 1, z]),
    normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
    color,
    opacity: 1,
  };
}

const model = (...meshes: StepMesh[]): StepModel => ({ meshes }) as unknown as StepModel;

/** Colour in the middle of the picture. */
function middle(picture: Uint8Array): number[] {
  const at = ((PREVIEW_HEIGHT / 2) * PREVIEW_WIDTH + PREVIEW_WIDTH / 2) * 3;
  return [...picture.subarray(at, at + 3)];
}

describe("preview", () => {
  it("shows the highest face, whatever the order of the meshes", () => {
    const red = square(0.1, [1, 0, 0]);
    const blue = square(0, [0, 0, 1]);
    for (const picture of [renderPreview(model(red, blue)), renderPreview(model(blue, red))]) {
      const [r = 0, , b = 0] = middle(picture as Uint8Array);
      expect(r).toBeGreaterThan(b);
    }
  });

  it("leaves the corners empty and gives the same bytes twice", () => {
    const first = renderPreview(model(square(0, [0, 1, 0]))) as Uint8Array;
    expect([...first.subarray(0, 3)]).toEqual([240, 240, 240]);
    expect(renderPreview(model(square(0, [0, 1, 0])))).toEqual(first);
  });

  it("returns nothing for an empty model", () => {
    expect(renderPreview(model())).toBeNull();
  });
});
