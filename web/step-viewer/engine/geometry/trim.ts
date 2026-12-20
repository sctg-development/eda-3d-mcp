/**
 * Projection of face boundaries (edge loops) into the parameter space of the
 * surface they trim.
 */
import type { Vec3, Vec2 } from './types';
import type { EdgeLoop, OrientedEdge } from '../brep/types';
import type { SurfaceEvaluator } from './surfaces';
import { evaluateCurve, edgeParamRange, edgeSegmentCount } from './curves';
import { distance } from './math';

/** A boundary polygon in parameter space with the exact 3D position of each vertex. */
export interface UVLoop {
  uv: Vec2[];
  /** Same length as `uv`; shared edges produce identical points in both faces. */
  pts: Vec3[];
}

const TWO_PI = 2 * Math.PI;
/** Two boundary points closer than this are the same vertex (model units, mm for KiCad). */
const COINCIDENT = 1e-9;

/**
 * Samples one oriented edge in 3D, in traversal order.
 *
 * The first and last samples are forced to the exact vertex coordinates so
 * that consecutive edges, and the two faces that share an edge, meet exactly.
 *
 * @param edge Edge with its curve and orientation flags.
 * @returns At least two points.
 */
export function sampleEdge3D(edge: OrientedEdge): Vec3[] {
  const { tStart, tEnd } = edgeParamRange(edge.curve, edge.startPoint, edge.endPoint, edge.edgeSameSense);
  const segments = edgeSegmentCount(edge.curve, tStart, tEnd);
  const points: Vec3[] = [];
  for (let i = 0; i <= segments; i++) {
    const frac = edge.orientation ? i / segments : 1 - i / segments;
    points.push(evaluateCurve(edge.curve, tStart + (tEnd - tStart) * frac));
  }
  points[0] = edge.orientation ? edge.startPoint : edge.endPoint;
  points[segments] = edge.orientation ? edge.endPoint : edge.startPoint;
  return points;
}

/**
 * Projects an edge loop into the parameter space of a surface.
 *
 * Handles the three things that make this hard on curved surfaces:
 * angular parameters are unwrapped so the polygon is continuous; parameters
 * that are undefined at a singular point (a pole or apex) are inherited from the
 * neighbouring vertex; and a loop that goes around a pole gets the missing edge
 * along the pole inserted, otherwise the polygon would not be closed.
 *
 * @param loop Edge loop of a face.
 * @param evaluator Evaluator of the face surface.
 * @returns Polygon vertices (may contain fewer than 3 points for degenerate loops).
 */
export function projectEdgeLoopToUV(loop: EdgeLoop, evaluator: SurfaceEvaluator): UVLoop {
  const pts: Vec3[] = [];
  for (const edge of loop.edges) {
    const samples = sampleEdge3D(edge);
    // The last sample is the first of the next edge.
    for (let i = 0; i < samples.length - 1; i++) {
      const p = samples[i];
      const prev = pts[pts.length - 1];
      if (prev === undefined || distance(prev, p) > COINCIDENT) pts.push(p);
    }
  }
  while (pts.length > 1 && distance(pts[0], pts[pts.length - 1]) <= COINCIDENT) pts.pop();
  if (pts.length < 3) return { uv: [], pts: [] };

  const raw: Vec2[] = pts.map((p) => evaluator.inverse(p));
  const isPole: boolean[] = new Array(pts.length).fill(false);

  for (let dim = 0; dim < 2; dim++) {
    const first = raw.findIndex((uv) => !Number.isNaN(uv[dim]));
    if (first < 0) return { uv: [], pts: [] };
    for (let k = 0; k < raw.length; k++) {
      const i = (first + k) % raw.length;
      if (Number.isNaN(raw[i][dim])) {
        isPole[i] = true;
        raw[i][dim] = raw[(i - 1 + raw.length) % raw.length][dim];
      }
    }
  }

  for (const dim of evaluator.periodic) unwrap(raw, dim, evaluator.periods[dim]);

  let uv = raw;
  let outPts = pts;
  if (evaluator.periodic.includes(0) && isPole.some(Boolean)) {
    const fixed = closeAroundPole(raw, pts, isPole);
    uv = fixed.uv;
    outPts = fixed.pts;
  }
  return { uv, pts: outPts };
}

/** Removes whole-period jumps along a polygon so periodic parameters become continuous. */
function unwrap(uv: Vec2[], dim: 0 | 1, period: number): void {
  let offset = 0;
  let prevRaw = uv[0][dim];
  for (let i = 1; i < uv.length; i++) {
    const current = uv[i][dim];
    const diff = current - prevRaw;
    if (Math.abs(diff) > period / 2) offset -= period * Math.round(diff / period);
    prevRaw = current;
    uv[i][dim] = current + offset;
  }
}

/**
 * Closes a loop that circles a pole.
 *
 * Around a pole the parameter `u` winds by ±2π over the loop, so the polygon
 * ends one period away from where it started. The missing boundary is the
 * pole itself (a segment of constant v spanning the full period): insert it by
 * duplicating the pole vertex and shifting the rest of the loop back one period.
 */
function closeAroundPole(uv: Vec2[], pts: Vec3[], isPole: boolean[]): { uv: Vec2[]; pts: Vec3[] } {
  const drift = Math.round((uv[uv.length - 1][0] - uv[0][0]) / TWO_PI) * TWO_PI;
  if (drift === 0) return { uv, pts };
  const poleIndex = isPole.findIndex(Boolean);
  const outUv: Vec2[] = [];
  const outPts: Vec3[] = [];
  for (let i = 0; i < uv.length; i++) {
    if (i < poleIndex) {
      outUv.push(uv[i]);
      outPts.push(pts[i]);
    } else if (i === poleIndex) {
      outUv.push(uv[i], [uv[i][0] - drift, uv[i][1]]);
      outPts.push(pts[i], pts[i]);
    } else {
      outUv.push([uv[i][0] - drift, uv[i][1]]);
      outPts.push(pts[i]);
    }
  }
  return { uv: outUv, pts: outPts };
}

/** Point-in-polygon test by ray casting. */
export function pointInPolygon(pt: Vec2, polygon: readonly Vec2[]): boolean {
  let inside = false;
  const n = polygon.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polygon[i][0], yi = polygon[i][1];
    const xj = polygon[j][0], yj = polygon[j][1];
    if (((yi > pt[1]) !== (yj > pt[1])) && (pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}
