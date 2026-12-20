/**
 * Face tessellation: turns a trimmed BREP face into triangles.
 *
 * Strategy (kept from the original proof of concept, hardened):
 *  - planar faces without holes are ear-clipped directly;
 *  - every other face is triangulated in the parameter space of its surface:
 *    boundary vertices + an interior grid, Delaunay triangulation, then triangles
 *    whose centroid is outside the trimmed region are discarded.
 * Boundary vertices always keep the exact 3D coordinates sampled from the
 * edges, so faces that share an edge share its vertices.
 */
import type { Vec3, Vec2 } from './types';
import type { BrepFace, Surface } from '../brep/types';
import { createSurfaceEvaluator, type SurfaceEvaluator } from './surfaces';
import { projectEdgeLoopToUV, pointInPolygon, type UVLoop } from './trim';
import { triangulateWithHoles } from './earclip';
import { isFiniteVec3, normalize, cross, sub } from './math';

export interface TessellatedFace {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

const TWO_PI = 2 * Math.PI;
/** Upper bound of interior grid points per face. */
const MAX_GRID_POINTS = 2500;
/** Boundary segments longer than this multiple of the grid step are subdivided. */
const SUBDIVISION_FACTOR = 1.5;

/** Interior grid resolution for a surface over a parameter rectangle. */
function gridResolution(surface: Surface, uRange: number, vRange: number): { nu: number; nv: number } {
  const uFraction = Math.abs(uRange) / TWO_PI;
  const vFraction = Math.abs(vRange) / TWO_PI;
  switch (surface.kind) {
    case 'plane':
      return { nu: 1, nv: 1 };
    case 'cylindrical': {
      // Ruled along v: the boundary vertices alone describe it exactly, so no interior row.
      return { nu: Math.max(Math.ceil(48 * uFraction), 4), nv: 1 };
    }
    case 'conical':
      return { nu: Math.max(Math.ceil(48 * uFraction), 4), nv: 1 };
    case 'spherical':
    {
      // 10 degrees per step: a 0.4% sagitta. Small spheres get fewer steps (level of
      // detail by physical size): BGA packages carry up to 1300 balls of 0.25 mm radius
      // and the full density made them the heaviest models of the library.
      const detail = Math.min(1, Math.max(0.45, Math.sqrt(surface.radius / 1.5)));
      return { nu: Math.max(Math.ceil(36 * detail * uFraction), 4), nv: Math.max(Math.ceil(36 * detail * vFraction), 4) };
    }
    case 'toroidal':
      return { nu: Math.max(Math.ceil(48 * uFraction), 8), nv: Math.max(Math.ceil(24 * vFraction), 8) };
    case 'revolution': {
      const nu = Math.max(Math.ceil(48 * uFraction), 4);
      const angular = surface.curve.kind === 'circle' || surface.curve.kind === 'ellipse';
      return { nu, nv: angular ? Math.max(Math.ceil(32 * vFraction), 4) : surface.curve.kind === 'line' ? 1 : 24 };
    }
    case 'extrusion': {
      const angular = surface.curve.kind === 'circle' || surface.curve.kind === 'ellipse';
      return { nu: angular ? Math.max(Math.ceil(48 * uFraction), 4) : surface.curve.kind === 'line' ? 1 : 24, nv: 1 };
    }
    case 'bspline_surface':
      return { nu: 40, nv: 10 };
  }
}

/**
 * Tessellates one face.
 *
 * @param face Resolved BREP face.
 * @returns Triangles with per-vertex normals, or null when the face is degenerate
 *   (collapsed boundary, no triangle survived) or the result contains non-finite numbers.
 * @throws Never for geometric reasons; unexpected internal errors are left to the caller.
 */
export function tessellateFace(face: BrepFace): TessellatedFace | null {
  const evaluator = createSurfaceEvaluator(face.surface);
  const outer = projectEdgeLoopToUV(face.outerBound, evaluator);
  if (outer.uv.length < 3) return null;
  const inners = face.innerBounds
    .map((loop) => projectEdgeLoopToUV(loop, evaluator))
    .filter((loop) => loop.uv.length >= 3);
  mergeWindingLoops(outer, inners, evaluator);
  // Exporters that label every bound FACE_BOUND leave the outer one anywhere in
  // the list: the loop enclosing the largest area is the outer boundary.
  const largest = inners.findIndex((loop) => Math.abs(loopArea(loop.uv)) > Math.abs(loopArea(outer.uv)));
  if (largest >= 0) {
    const biggest = inners.reduce((best, loop, index) => (Math.abs(loopArea(loop.uv)) > Math.abs(loopArea(inners[best].uv)) ? index : best), largest);
    [outer.uv, inners[biggest].uv] = [inners[biggest].uv, outer.uv];
    [outer.pts, inners[biggest].pts] = [inners[biggest].pts, outer.pts];
  }
  alignInnerLoops(outer, inners, evaluator);

  // A face whose outline encloses nothing (two edges tracing the same arc) has
  // nothing to draw: report it as an empty, successful tessellation rather than a failure.
  if (face.surface.kind === 'plane' && inners.length === 0 && Math.abs(loopArea(outer.uv)) < 1e-9) {
    return { positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0) };
  }

  if (face.surface.kind === 'plane') {
    const direct = tessellatePlanar(outer, inners, evaluator, face.sameSense);
    if (direct) return direct;
  }
  return tessellateTrimmed(outer, inners, evaluator, face);
}

/**
 * Joins the two boundary circles of a ring-shaped face into one polygon.
 *
 * A band of a cylinder, cone, sphere or torus without a seam edge is bounded by
 * two loops that each wind once around a periodic parameter. Unrolled, each is
 * an open polyline spanning one period with zero enclosed area, so neither can
 * serve as outer boundary or hole. Walking the first loop forwards and the second
 * one backwards, closing each at the seam, gives the strip the face really is.
 * The duplicated seam points share their 3D position.
 *
 * @param outer Outer loop; replaced in place by the merged polygon.
 * @param inners Other loops; the winding one is removed.
 */
function mergeWindingLoops(outer: UVLoop, inners: UVLoop[], evaluator: SurfaceEvaluator): void {
  for (const dim of evaluator.periodic) {
    const period = evaluator.periods[dim];
    const winding = (loop: UVLoop): number => -Math.round((loop.uv[0][dim] - loop.uv[loop.uv.length - 1][dim]) / period);
    if (winding(outer) === 0) continue;
    const index = inners.findIndex((loop) => winding(loop) !== 0);
    if (index < 0) continue;

    /** The loop as a polyline running from its lowest parameter up one full period. */
    const unrolled = (loop: UVLoop): { uv: Vec2[]; pts: Vec3[] } => {
      let uv = loop.uv.map((point) => [point[0], point[1]] as Vec2);
      let pts = loop.pts.slice();
      if (winding(loop) < 0) {
        uv = uv.reverse();
        pts = pts.reverse();
      }
      let start = 0;
      for (let i = 1; i < uv.length; i++) if (uv[i][dim] < uv[start][dim]) start = i;
      uv = [...uv.slice(start), ...uv.slice(0, start).map((point) => { const q: Vec2 = [point[0], point[1]]; q[dim] += period; return q; })];
      pts = [...pts.slice(start), ...pts.slice(0, start)];
      const closing: Vec2 = [uv[0][0], uv[0][1]];
      closing[dim] += period;
      return { uv: [...uv, closing], pts: [...pts, pts[0]] };
    };

    const first = unrolled(outer);
    const second = unrolled(inners[index]);
    // Bring both to the same period window, then go back along the second.
    const shift = period * Math.round((first.uv[0][dim] - second.uv[0][dim]) / period);
    if (shift !== 0) for (const point of second.uv) point[dim] += shift;
    outer.uv = [...first.uv, ...second.uv.reverse()];
    outer.pts = [...first.pts, ...second.pts.reverse()];
    inners.splice(index, 1);
    return;
  }
}

/** Signed area of a polygon in parameter space. */
function loopArea(uv: readonly Vec2[]): number {
  let area = 0;
  for (let i = 0; i < uv.length; i++) {
    const j = (i + 1) % uv.length;
    area += uv[i][0] * uv[j][1] - uv[j][0] * uv[i][1];
  }
  return area / 2;
}

/**
 * Shifts each hole by whole periods so it lies next to the outer boundary.
 * Loops are unwrapped independently, so a hole can otherwise end up one turn
 * away from the face it is cut into.
 */
function alignInnerLoops(outer: UVLoop, inners: UVLoop[], evaluator: SurfaceEvaluator): void {
  for (const dim of evaluator.periodic) {
    const period = evaluator.periods[dim];
    let lo = Infinity;
    let hi = -Infinity;
    for (const uv of outer.uv) {
      lo = Math.min(lo, uv[dim]);
      hi = Math.max(hi, uv[dim]);
    }
    const center = (lo + hi) / 2;
    for (const inner of inners) {
      let sum = 0;
      for (const uv of inner.uv) sum += uv[dim];
      const shift = period * Math.round((center - sum / inner.uv.length) / period);
      if (shift !== 0) for (const uv of inner.uv) uv[dim] += shift;
    }
  }
}

/** Evaluates the unit normal at (u, v), flipped when the face is opposite to its surface. */
function faceNormal(evaluator: SurfaceEvaluator, uv: Vec2, sameSense: boolean): Vec3 {
  const n = evaluator.normal(uv[0], uv[1]);
  return sameSense ? n : [-n[0], -n[1], -n[2]];
}

/**
 * Triangulates a planar face by ear clipping, holes bridged to the outer ring.
 * Returns null if clipping stalls (the caller falls back to the Delaunay path).
 */
function tessellatePlanar(outer: UVLoop, inners: UVLoop[], evaluator: SurfaceEvaluator, sameSense: boolean): TessellatedFace | null {
  const uv: Vec2[] = [];
  const pts: Vec3[] = [];
  const starts: number[] = [];
  for (const loop of [outer, ...inners]) {
    starts.push(uv.length);
    uv.push(...loop.uv);
    pts.push(...loop.pts);
  }
  starts.push(uv.length);
  const indices = triangulateWithHoles(uv, starts);
  if (!indices) return null;
  const normals = uv.map((point) => faceNormal(evaluator, point, sameSense));
  return buildResult(pts, normals, indices);
}

/** Splits segment a-b into `parts` pieces, appending the points after a (not b). */
function subdivide(a: Vec2, b: Vec2, parts: number, out: Vec2[]): void {
  out.push(a);
  for (let k = 1; k < parts; k++) out.push([a[0] + ((b[0] - a[0]) * k) / parts, a[1] + ((b[1] - a[1]) * k) / parts]);
}

/**
 * Triangulates a trimmed face in parameter space (see the module comment).
 */
function tessellateTrimmed(outer: UVLoop, inners: UVLoop[], evaluator: SurfaceEvaluator, face: BrepFace): TessellatedFace | null {
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const [u, v] of outer.uv) {
    uMin = Math.min(uMin, u); uMax = Math.max(uMax, u);
    vMin = Math.min(vMin, v); vMax = Math.max(vMax, v);
  }
  const uRange = uMax - uMin;
  const vRange = vMax - vMin;
  const isPlane = face.surface.kind === 'plane';
  if (!isPlane && (uRange < 1e-12 || vRange < 1e-12)) return null;

  let { nu, nv } = gridResolution(face.surface, uRange, vRange);
  if (!isPlane && (nu + 1) * (nv + 1) > MAX_GRID_POINTS) {
    const k = Math.sqrt(MAX_GRID_POINTS / ((nu + 1) * (nv + 1)));
    nu = Math.max(1, Math.floor(nu * k));
    nv = Math.max(1, Math.floor(nv * k));
  }

  // Longest boundary segment that still lets the Delaunay triangulation keep the
  // boundary: segments much longer than their neighbours get encroached by
  // interior vertices and would otherwise be cut across.
  const loops = [outer, ...inners];
  let maxLength = Infinity;
  let maxDu = Infinity;
  let maxDv = Infinity;
  if (isPlane) {
    const lengths: number[] = [];
    for (const loop of loops) {
      for (let i = 0; i < loop.uv.length; i++) {
        const a = loop.uv[i], b = loop.uv[(i + 1) % loop.uv.length];
        lengths.push(Math.hypot(b[0] - a[0], b[1] - a[1]));
      }
    }
    lengths.sort((x, y) => x - y);
    maxLength = 2 * (lengths[lengths.length >> 1] || Infinity);
  } else {
    maxDu = (SUBDIVISION_FACTOR * uRange) / nu;
    maxDv = (SUBDIVISION_FACTOR * vRange) / nv;
  }

  const uvs: Vec2[] = [];
  const exact: (Vec3 | null)[] = [];
  const polygons: Vec2[][] = [];
  for (const loop of loops) {
    const polygon: Vec2[] = [];
    for (let i = 0; i < loop.uv.length; i++) {
      const a = loop.uv[i], b = loop.uv[(i + 1) % loop.uv.length];
      const parts = Math.min(
        64,
        Math.max(1, Math.ceil(isPlane ? Math.hypot(b[0] - a[0], b[1] - a[1]) / maxLength : Math.max(Math.abs(b[0] - a[0]) / maxDu, Math.abs(b[1] - a[1]) / maxDv))),
      );
      const before = polygon.length;
      subdivide(a, b, parts, polygon);
      exact.push(loop.pts[i], ...new Array<null>(polygon.length - before - 1).fill(null));
    }
    for (const uv of polygon) uvs.push(uv);
    polygons.push(polygon);
  }

  if (!isPlane) {
    // Skip points that sit almost on the boundary: they make skinny triangles.
    const dedup2 = ((uRange / nu) * 0.3) ** 2 + ((vRange / nv) * 0.3) ** 2;
    // Spatial hash of the boundary points: scanning all of them for each grid
    // point made faces with long boundaries quadratic.
    const cell = Math.sqrt(dedup2) || 1;
    const hash = new Map<string, number[]>();
    const cellOf = (uv: Vec2): [number, number] => [Math.floor(uv[0] / cell), Math.floor(uv[1] / cell)];
    uvs.forEach((uv, k) => {
      const [cx, cy] = cellOf(uv);
      const key = `${cx},${cy}`;
      const bucket = hash.get(key);
      if (bucket) bucket.push(k);
      else hash.set(key, [k]);
    });
    // Strictly interior grid lines: the outer lines would add vertices on the
    // boundary that the neighbouring faces do not have, opening cracks.
    for (let j = 1; j < nv; j++) {
      for (let i = 1; i < nu; i++) {
        const uv: Vec2 = [uMin + (uRange * i) / nu, vMin + (vRange * j) / nv];
        if (!insideRegion(uv, polygons)) continue;
        let tooClose = false;
        const [cx, cy] = cellOf(uv);
        search: for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            for (const k of hash.get(`${cx + dx},${cy + dy}`) ?? []) {
              const du = uv[0] - uvs[k][0];
              const dv = uv[1] - uvs[k][1];
              if (du * du + dv * dv < dedup2) { tooClose = true; break search; }
            }
          }
        }
        if (!tooClose) { uvs.push(uv); exact.push(null); }
      }
    }
  }

  const triangles = delaunay2D(uvs);
  const kept: number[] = [];
  for (let t = 0; t < triangles.length; t += 3) {
    const a = uvs[triangles[t]], b = uvs[triangles[t + 1]], c = uvs[triangles[t + 2]];
    if (insideRegion([(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3], polygons)) {
      kept.push(triangles[t], triangles[t + 1], triangles[t + 2]);
    }
  }
  if (kept.length === 0) return null;

  const vertices: Vec3[] = uvs.map((uv, i) => exact[i] ?? evaluator.evaluate(uv[0], uv[1]));
  const normals: Vec3[] = uvs.map((uv) => faceNormal(evaluator, uv, face.sameSense));
  return buildResult(vertices, normals, kept);
}

/** True when a point is inside the first polygon (outer) and outside all the others (holes). */
function insideRegion(uv: Vec2, polygons: readonly Vec2[][]): boolean {
  if (!pointInPolygon(uv, polygons[0])) return false;
  for (let i = 1; i < polygons.length; i++) if (pointInPolygon(uv, polygons[i])) return false;
  return true;
}

/**
 * Bowyer-Watson Delaunay triangulation (unconstrained), with triangle adjacency.
 *
 * Each insertion finds the triangle around the point by walking from the last
 * created one, grows the cavity of triangles whose circumcircle holds the point
 * by flood fill over neighbours, and re-triangulates the cavity border. That is
 * close to O(n log n) on the spatially coherent point orders used here, where the
 * textbook "scan every triangle for every point" form is quadratic and made faces
 * with thousands of points the slowest part of the whole engine.
 *
 * @param points Distinct parameter-space points (duplicates yield degenerate
 *   triangles that `buildResult` drops).
 * @returns Flat triangle index list.
 */
function delaunay2D(points: readonly Vec2[]): number[] {
  const n = points.length;
  if (n < 3) return [];

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  const dmax = Math.max(maxX - minX || 1, maxY - minY || 1);
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  const all: Vec2[] = points.slice();
  all.push([midX - 20 * dmax, midY - dmax], [midX + 20 * dmax, midY - dmax], [midX, midY + 20 * dmax]);

  // Triangle t: vertices tv[3t..3t+2] (counter-clockwise), neighbour nb[3t+i] across the edge opposite vertex i.
  const tv: number[] = [];
  const nb: number[] = [];
  const cc: number[] = []; // circumcircle: centre x, centre y, squared radius
  const alive: boolean[] = [];
  const free: number[] = [];

  const create = (a: number, b: number, c: number): number => {
    const [ux, uy, r2] = circumcircle(all, a, b, c);
    const t = free.pop();
    if (t === undefined) {
      tv.push(a, b, c);
      nb.push(-1, -1, -1);
      cc.push(ux, uy, r2);
      alive.push(true);
      return alive.length - 1;
    }
    tv[3 * t] = a; tv[3 * t + 1] = b; tv[3 * t + 2] = c;
    nb[3 * t] = nb[3 * t + 1] = nb[3 * t + 2] = -1;
    cc[3 * t] = ux; cc[3 * t + 1] = uy; cc[3 * t + 2] = r2;
    alive[t] = true;
    return t;
  };
  const inCircle = (t: number, px: number, py: number): boolean => (px - cc[3 * t]) ** 2 + (py - cc[3 * t + 1]) ** 2 < cc[3 * t + 2] + 1e-10;

  let last = create(n, n + 1, n + 2);
  const bad: number[] = [];
  const isBad = new Set<number>();
  const startAt = new Map<number, number>();
  const endAt = new Map<number, number>();

  for (let p = 0; p < n; p++) {
    const px = all[p][0];
    const py = all[p][1];

    // Walk towards the point, then fall back to a scan if the walk loses its way (degenerate input).
    let start = alive[last] ? last : alive.indexOf(true);
    for (let steps = 0; steps < 4096; steps++) {
      let moved = false;
      for (let i = 0; i < 3; i++) {
        const u = all[tv[3 * start + (i + 1) % 3]];
        const v = all[tv[3 * start + (i + 2) % 3]];
        if ((v[0] - u[0]) * (py - u[1]) - (v[1] - u[1]) * (px - u[0]) < 0 && nb[3 * start + i] >= 0) {
          start = nb[3 * start + i];
          moved = true;
          break;
        }
      }
      if (!moved) break;
    }
    if (!inCircle(start, px, py)) {
      start = -1;
      for (let t = 0; t < alive.length; t++) if (alive[t] && inCircle(t, px, py)) { start = t; break; }
      if (start < 0) continue; // The point lies outside every circumcircle: numerically impossible inside the super triangle.
    }

    bad.length = 0;
    isBad.clear();
    bad.push(start);
    isBad.add(start);
    for (let k = 0; k < bad.length; k++) {
      const t = bad[k];
      for (let i = 0; i < 3; i++) {
        const o = nb[3 * t + i];
        if (o >= 0 && !isBad.has(o) && inCircle(o, px, py)) {
          isBad.add(o);
          bad.push(o);
        }
      }
    }

    startAt.clear();
    endAt.clear();
    const created: number[] = [];
    for (const t of bad) {
      for (let i = 0; i < 3; i++) {
        const outside = nb[3 * t + i];
        if (outside >= 0 && isBad.has(outside)) continue;
        const a = tv[3 * t + (i + 1) % 3];
        const b = tv[3 * t + (i + 2) % 3];
        const fresh = create(a, b, p);
        nb[3 * fresh + 2] = outside;
        if (outside >= 0) {
          for (let j = 0; j < 3; j++) if (nb[3 * outside + j] === t) nb[3 * outside + j] = fresh;
        }
        startAt.set(a, fresh);
        endAt.set(b, fresh);
        created.push(fresh);
      }
    }
    for (const t of created) {
      const a = tv[3 * t];
      const b = tv[3 * t + 1];
      nb[3 * t] = startAt.get(b) ?? -1;
      nb[3 * t + 1] = endAt.get(a) ?? -1;
    }
    for (const t of bad) {
      alive[t] = false;
      free.push(t);
    }
    last = created.length > 0 ? created[0] : last;
  }

  const result: number[] = [];
  for (let t = 0; t < alive.length; t++) {
    if (alive[t] && tv[3 * t] < n && tv[3 * t + 1] < n && tv[3 * t + 2] < n) result.push(tv[3 * t], tv[3 * t + 1], tv[3 * t + 2]);
  }
  return result;
}

function circumcircle(pts: readonly Vec2[], i: number, j: number, k: number): [number, number, number] {
  const [ax, ay] = pts[i];
  const [bx, by] = pts[j];
  const [cx, cy] = pts[k];
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-20) return [(ax + bx + cx) / 3, (ay + by + cy) / 3, 1e30];
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  return [ux, uy, (ax - ux) ** 2 + (ay - uy) ** 2];
}

/**
 * Packs vertices into typed arrays, orienting triangles along the vertex normals.
 *
 * Drops zero-area triangles (duplicate points, collinear corners). A vertex
 * whose surface normal is undefined (a pole) takes the normal of its triangles.
 *
 * @returns null when no triangle remains or any number is not finite: a face
 *   with NaN would corrupt the whole merged mesh.
 */
function buildResult(vertices: readonly Vec3[], normals: Vec3[], indices: number[]): TessellatedFace | null {
  const kept: number[] = [];
  const accumulated: Vec3[] = vertices.map(() => [0, 0, 0]);
  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i], ib = indices[i + 1], ic = indices[i + 2];
    const a = vertices[ia], b = vertices[ib], c = vertices[ic];
    const gn = cross(sub(b, a), sub(c, a));
    const area2 = gn[0] * gn[0] + gn[1] * gn[1] + gn[2] * gn[2];
    if (!(area2 > 1e-24)) continue;
    const ref: Vec3 = [
      normals[ia][0] + normals[ib][0] + normals[ic][0],
      normals[ia][1] + normals[ib][1] + normals[ic][1],
      normals[ia][2] + normals[ib][2] + normals[ic][2],
    ];
    const flip = gn[0] * ref[0] + gn[1] * ref[1] + gn[2] * ref[2] < 0;
    const [ja, jb, jc] = flip ? [ia, ic, ib] : [ia, ib, ic];
    kept.push(ja, jb, jc);
    const unit = normalize(flip ? [-gn[0], -gn[1], -gn[2]] : gn);
    for (const j of [ja, jb, jc]) {
      accumulated[j][0] += unit[0]; accumulated[j][1] += unit[1]; accumulated[j][2] += unit[2];
    }
  }
  if (kept.length === 0) return null;

  const positions = new Float32Array(vertices.length * 3);
  const normalArr = new Float32Array(vertices.length * 3);
  for (let i = 0; i < vertices.length; i++) {
    let n = normals[i];
    if (!isFiniteVec3(n) || n[0] * n[0] + n[1] * n[1] + n[2] * n[2] < 0.25) n = normalize(accumulated[i]);
    if (!isFiniteVec3(vertices[i]) || !isFiniteVec3(n)) return null;
    positions.set(vertices[i], i * 3);
    normalArr.set(n, i * 3);
  }
  return { positions, normals: normalArr, indices: new Uint32Array(kept) };
}
