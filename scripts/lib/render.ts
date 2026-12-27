/**
 * Software renderer of the previews: turns the triangles of the STEP engine into a small picture.
 *
 * Why not the web viewer: it needs a browser and a GPU, for thousands of files. A depth buffer in plain
 * TypeScript runs anywhere, gives the same bytes on every machine, and costs less than reading the STEP file.
 */
import type { StepModel } from "../../web/step-viewer/engine/types";

/** Size of the pictures. Large enough to recognise a package, small enough for a list or a chat. */
export const PREVIEW_WIDTH = 240;
export const PREVIEW_HEIGHT = 180;
/** Each pixel is the mean of SAMPLES x SAMPLES points, which softens the edges. */
const SAMPLES = 2;
/** Part of the picture left empty around the model. */
const MARGIN = 0.06;
const BACKGROUND = [240, 240, 238] as const;

type Vector = readonly [number, number, number];

function normalise([x, y, z]: Vector): Vector {
  const length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length];
}

function dot(a: Vector, b: Vector): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * Direction from the model to the eye: front left, from above. The board is z = 0, so this shows the top mark,
 * two sides and the height, as the drawings of data sheets do.
 */
const EYE = normalise([-0.55, -0.85, 0.75]);
const RIGHT = normalise([-EYE[1], EYE[0], 0]);
const UP: Vector = [
  EYE[1] * RIGHT[2] - EYE[2] * RIGHT[1],
  EYE[2] * RIGHT[0] - EYE[0] * RIGHT[2],
  EYE[0] * RIGHT[1] - EYE[1] * RIGHT[0],
];
const LIGHT = normalise([-0.25, -0.6, 1]);

/**
 * Draws a model, whole and centred.
 *
 * @param model Output of `parseStep`.
 * @returns RGB bytes of a PREVIEW_WIDTH x PREVIEW_HEIGHT picture, or null when the model has no triangle.
 */
export function renderPreview(model: StepModel): Uint8Array | null {
  let left = Infinity;
  let right = -Infinity;
  let bottom = Infinity;
  let top = -Infinity;
  const projected = model.meshes.map((mesh) => {
    const points = new Float64Array(mesh.positions.length);
    for (let i = 0; i < points.length; i += 3) {
      const p: Vector = [mesh.positions[i] as number, mesh.positions[i + 1] as number, mesh.positions[i + 2] as number];
      const u = dot(p, RIGHT);
      const v = dot(p, UP);
      points[i] = u;
      points[i + 1] = v;
      points[i + 2] = dot(p, EYE);
      left = Math.min(left, u);
      right = Math.max(right, u);
      bottom = Math.min(bottom, v);
      top = Math.max(top, v);
    }
    return points;
  });
  if (!(right > left) || !(top > bottom)) return null;

  const width = PREVIEW_WIDTH * SAMPLES;
  const height = PREVIEW_HEIGHT * SAMPLES;
  const scale = (1 - 2 * MARGIN) * Math.min(width / (right - left), height / (top - bottom));
  const originX = width / 2 - ((left + right) / 2) * scale;
  const originY = height / 2 + ((bottom + top) / 2) * scale;

  const depth = new Float64Array(width * height).fill(-Infinity);
  const colour = new Uint8Array(width * height * 3);
  for (let i = 0; i < colour.length; i++) colour[i] = BACKGROUND[i % 3] as number;

  // Opaque materials first: a transparent one is then blended with what stands behind it.
  const order = model.meshes.map((_, index) => index).sort((a, b) => alpha(model, b) - alpha(model, a));
  for (const index of order) {
    const mesh = model.meshes[index] as StepModel["meshes"][number];
    const points = projected[index] as Float64Array;
    const opacity = alpha(model, index);
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const corners = [mesh.indices[t] as number, mesh.indices[t + 1] as number, mesh.indices[t + 2] as number] as const;
      /** Corner in the picture: column, line, and distance towards the eye. */
      const place = (k: number): Vector => [
        (points[k * 3] as number) * scale + originX,
        originY - (points[k * 3 + 1] as number) * scale,
        points[k * 3 + 2] as number,
      ];
      const a = place(corners[0]);
      const b = place(corners[1]);
      const c = place(corners[2]);
      const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
      if (Math.abs(area) < 1e-9) continue;

      const normal = normalise([0, 1, 2].map((axis) => corners.reduce((sum, k) => sum + (mesh.normals[k * 3 + axis] as number), 0)) as unknown as Vector);
      // Some files hold inside-out faces: light them as if they faced the eye rather than leaving black holes.
      const side = dot(normal, EYE) < 0 ? -1 : 1;
      const light = 0.45 + 0.55 * Math.max(0, side * dot(normal, LIGHT));
      // Black plastic would hide every edge: lift the darkest colours a little.
      const shade = mesh.color.map((channel) => Math.min(255, (0.07 + 0.93 * channel) * light * 255 * 1.08)) as [number, number, number];

      const x0 = Math.max(0, Math.ceil(Math.min(a[0], b[0], c[0]) - 0.5));
      const x1 = Math.min(width - 1, Math.floor(Math.max(a[0], b[0], c[0]) - 0.5));
      const y0 = Math.max(0, Math.ceil(Math.min(a[1], b[1], c[1]) - 0.5));
      const y1 = Math.min(height - 1, Math.floor(Math.max(a[1], b[1], c[1]) - 0.5));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5;
          const py = y + 0.5;
          const wa = ((b[0] - px) * (c[1] - py) - (c[0] - px) * (b[1] - py)) / area;
          const wb = ((c[0] - px) * (a[1] - py) - (a[0] - px) * (c[1] - py)) / area;
          const wc = 1 - wa - wb;
          if (wa < 0 || wb < 0 || wc < 0) continue;
          const z = wa * a[2] + wb * b[2] + wc * c[2];
          const pixel = y * width + x;
          if (z <= (depth[pixel] as number)) continue;
          depth[pixel] = z;
          for (let k = 0; k < 3; k++) {
            const behind = colour[pixel * 3 + k] as number;
            colour[pixel * 3 + k] = Math.round((shade[k] as number) * opacity + behind * (1 - opacity));
          }
        }
      }
    }
  }
  return reduce(colour, width);
}

/** Opacity of a mesh, kept visible: a fully transparent window would look like a hole in the part. */
function alpha(model: StepModel, index: number): number {
  return Math.max(0.35, (model.meshes[index] as StepModel["meshes"][number]).opacity);
}

/** Averages the samples of each pixel, and rounds the colours so that most pictures fit in a palette. */
function reduce(samples: Uint8Array, width: number): Uint8Array {
  const out = new Uint8Array(PREVIEW_WIDTH * PREVIEW_HEIGHT * 3);
  for (let y = 0; y < PREVIEW_HEIGHT; y++) {
    for (let x = 0; x < PREVIEW_WIDTH; x++) {
      for (let k = 0; k < 3; k++) {
        let sum = 0;
        for (let j = 0; j < SAMPLES; j++) {
          for (let i = 0; i < SAMPLES; i++) sum += samples[((y * SAMPLES + j) * width + x * SAMPLES + i) * 3 + k] as number;
        }
        out[(y * PREVIEW_WIDTH + x) * 3 + k] = Math.min(255, Math.round(sum / SAMPLES ** 2 / 8) * 8);
      }
    }
  }
  return out;
}
