/**
 * Numerical health checks on a tessellated model.
 *
 * The engine cannot be validated by eye in tests, so these metrics stand in for
 * a render: a correctly tessellated closed solid is watertight (every edge is
 * shared by two triangles) and has a positive volume that fits in its bounding
 * box. They are used by the tests and by the survey script, not by the viewer.
 */
import type { StepModel } from './types';

export interface MeshHealth {
  /** Distinct undirected edges after welding vertices closer than `weld`. */
  edges: number;
  /** Edges used by exactly one triangle (cracks, holes, or T-junctions). */
  openEdges: number;
  /**
   * Open edges left after discounting T-junctions: an open edge lying on a longer
   * open edge is a collinear split (a neighbouring face has an extra vertex),
   * which leaves no visible gap. What remains are real cracks or missing faces.
   * -1 when there were too many open edges to check.
   */
  crackEdges: number;
  /** Edges used by three or more triangles. */
  nonManifoldEdges: number;
  /** Signed volume by the divergence theorem, in cubic model units. Meaningful for closed meshes. */
  volume: number;
  /** Volume of the bounding box, for the plausibility ratio `volume / bboxVolume`. */
  bboxVolume: number;
  /** Count of non-finite numbers in positions, normals and indices bounds. Must be 0. */
  invalidNumbers: number;
}

/**
 * Computes the health metrics of all meshes of a model together.
 *
 * @param model Result of `parseStep`.
 * @param weld Vertices closer than this (model units) count as one when counting edges.
 */
export function meshHealth(model: StepModel, weld = 1e-4): MeshHealth {
  const vertexIds = new Map<string, number>();
  const coords: number[] = [];
  const edgeUse = new Map<number, number>();
  let invalidNumbers = 0;
  let volume = 0;
  let nextId = 0;

  for (const mesh of model.meshes) {
    for (const array of [mesh.positions, mesh.normals]) {
      for (let i = 0; i < array.length; i++) if (!Number.isFinite(array[i])) invalidNumbers++;
    }
    const ids = new Uint32Array(mesh.positions.length / 3);
    for (let i = 0; i < ids.length; i++) {
      const key = [0, 1, 2].map((k) => Math.round(mesh.positions[i * 3 + k] / weld)).join(',');
      let id = vertexIds.get(key);
      if (id === undefined) {
        id = nextId++;
        vertexIds.set(key, id);
        coords.push(mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]);
      }
      ids[i] = id;
    }
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const a = mesh.indices[t], b = mesh.indices[t + 1], c = mesh.indices[t + 2];
      if (a >= ids.length || b >= ids.length || c >= ids.length) {
        invalidNumbers++;
        continue;
      }
      for (const [from, to] of [[ids[a], ids[b]], [ids[b], ids[c]], [ids[c], ids[a]]]) {
        if (from === to) continue;
        const key = Math.min(from, to) * 0x100000000 + Math.max(from, to);
        edgeUse.set(key, (edgeUse.get(key) ?? 0) + 1);
      }
      const p = (i: number, k: number): number => mesh.positions[i * 3 + k];
      volume +=
        (p(a, 0) * (p(b, 1) * p(c, 2) - p(b, 2) * p(c, 1)) -
          p(a, 1) * (p(b, 0) * p(c, 2) - p(b, 2) * p(c, 0)) +
          p(a, 2) * (p(b, 0) * p(c, 1) - p(b, 1) * p(c, 0))) / 6;
    }
  }

  let openEdges = 0;
  let nonManifoldEdges = 0;
  const open: [number, number][] = [];
  for (const [key, uses] of edgeUse) {
    if (uses === 1) {
      openEdges++;
      open.push([Math.floor(key / 0x100000000), key % 0x100000000]);
    } else if (uses > 2) nonManifoldEdges++;
  }
  const crackEdges = countCracks(open, coords, weld);
  const box = model.stats.bbox;
  const bboxVolume = box ? (box.max[0] - box.min[0]) * (box.max[1] - box.min[1]) * (box.max[2] - box.min[2]) : 0;
  return { edges: edgeUse.size, openEdges, crackEdges, nonManifoldEdges, volume, bboxVolume, invalidNumbers };
}

/** Largest open-edge count for which the quadratic T-junction check is run. */
const MAX_CRACK_CHECK = 4000;

/** Distance from point p to segment ab. */
function distanceToSegment(p: number[], a: number[], b: number[]): number {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const len2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / len2));
  return Math.hypot(ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t);
}

/** Open edges that are not explained by a collinear T-junction. */
function countCracks(open: readonly [number, number][], coords: readonly number[], tolerance: number): number {
  if (open.length > MAX_CRACK_CHECK) return -1;
  const point = (id: number): number[] => [coords[id * 3], coords[id * 3 + 1], coords[id * 3 + 2]];
  const edges = open.map(([a, b]) => ({ a: point(a), b: point(b) }));
  const length = (e: { a: number[]; b: number[] }): number => Math.hypot(e.a[0] - e.b[0], e.a[1] - e.b[1], e.a[2] - e.b[2]);
  const lengths = edges.map(length);
  const explained = new Array<boolean>(edges.length).fill(false);
  const tol = tolerance * 3;
  for (let i = 0; i < edges.length; i++) {
    for (let j = 0; j < edges.length; j++) {
      if (i === j || lengths[j] <= lengths[i] + tol) continue;
      if (distanceToSegment(edges[i].a, edges[j].a, edges[j].b) < tol && distanceToSegment(edges[i].b, edges[j].a, edges[j].b) < tol) {
        explained[i] = true;
        explained[j] = true;
        break;
      }
    }
  }
  return explained.filter((value) => !value).length;
}
