/**
 * B-spline and NURBS evaluation (curves and surfaces).
 *
 * Rational splines are evaluated in homogeneous coordinates `(w·x, w·y, w·z, w)`
 * so that de Boor's algorithm stays linear, then divided by `w`.
 */
import type { Vec3, Vec2 } from './types';
import type { BSplineSurface, BSplineCurve } from '../brep/types';
import { sub, scale, dot, cross, normalize, distance } from './math';
import type { SurfaceEvaluator } from './surfaces';

/** Homogeneous point `[wx, wy, wz, w]`. */
type Hom = [number, number, number, number];

/**
 * Index of the knot span containing `t`, by binary search.
 *
 * @param n Last control point index.
 * @param p Degree.
 * @param knots Expanded knot vector.
 * @param t Parameter, already clamped to `[knots[p], knots[n + 1]]`.
 */
function findSpan(n: number, p: number, knots: readonly number[], t: number): number {
  if (t >= knots[n + 1]) return n;
  let low = p;
  let high = n + 1;
  let mid = (low + high) >> 1;
  while (t < knots[mid] || t >= knots[mid + 1]) {
    if (t < knots[mid]) high = mid;
    else low = mid;
    mid = (low + high) >> 1;
  }
  return mid;
}

/** De Boor's algorithm on homogeneous points. */
function deBoorHom(degree: number, points: readonly Hom[], knots: readonly number[], t: number): Hom {
  const n = points.length - 1;
  const p = degree;
  const tMin = knots[p];
  const tMax = knots[n + 1];
  const tc = Math.max(tMin, Math.min(tMax, t));
  const k = findSpan(n, p, knots, tc);

  const d: Hom[] = [];
  for (let j = 0; j <= p; j++) {
    const source = points[Math.min(Math.max(k - p + j, 0), n)];
    d.push([source[0], source[1], source[2], source[3]]);
  }
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const i = k - p + j;
      const denom = knots[i + p - r + 1] - knots[i];
      const alpha = denom < 1e-15 ? 0 : (tc - knots[i]) / denom;
      const a = d[j - 1];
      const b = d[j];
      d[j] = [
        (1 - alpha) * a[0] + alpha * b[0],
        (1 - alpha) * a[1] + alpha * b[1],
        (1 - alpha) * a[2] + alpha * b[2],
        (1 - alpha) * a[3] + alpha * b[3],
      ];
    }
  }
  return d[p];
}

/** Converts 3D points and optional weights to homogeneous points. */
function toHomogeneous(points: readonly Vec3[], weights?: readonly number[]): Hom[] {
  return points.map((point, i) => {
    const w = weights?.[i] ?? 1;
    return [point[0] * w, point[1] * w, point[2] * w, w];
  });
}

/**
 * Per-curve homogeneous control points, cached: a curve is evaluated hundreds
 * of times per edge and rebuilding them each time dominated the runtime.
 */
const curveCache = new WeakMap<BSplineCurve, Hom[]>();

/**
 * Evaluates a (rational) B-spline curve.
 *
 * @param curve Curve with expanded knots.
 * @param t Parameter; clamped to the valid domain.
 */
export function evaluateBSplineCurve(curve: BSplineCurve, t: number): Vec3 {
  let hom = curveCache.get(curve);
  if (!hom) {
    hom = toHomogeneous(curve.controlPoints, curve.weights);
    curveCache.set(curve, hom);
  }
  const r = deBoorHom(curve.degree, hom, curve.knots, t);
  const w = Math.abs(r[3]) < 1e-15 ? 1 : r[3];
  return [r[0] / w, r[1] / w, r[2] / w];
}

/** Flat homogeneous control net of a surface: `[(i * numV + j) * 4 + c]`. */
interface SurfaceNet {
  data: Float64Array;
  numU: number;
  numV: number;
}

const surfaceCache = new WeakMap<BSplineSurface, SurfaceNet>();

/**
 * The non-zero B-spline basis functions at `t` (Piegl & Tiller A2.2), written
 * into `out[0..p]`. Evaluating a surface through them touches only the
 * (p+1)x(q+1) control points that matter, where de Boor on whole rows and
 * columns allocated thousands of arrays per point.
 */
function basisFunctions(span: number, t: number, p: number, knots: readonly number[], out: Float64Array, left: Float64Array, right: Float64Array): void {
  out[0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = t - knots[span + 1 - j];
    right[j] = knots[span + j] - t;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r];
      const temp = denom === 0 ? 0 : out[r] / denom;
      out[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    out[j] = saved;
  }
}

const scratchU = new Float64Array(32);
const scratchV = new Float64Array(32);
const scratchLeft = new Float64Array(32);
const scratchRight = new Float64Array(32);

/**
 * Evaluates a (rational) B-spline surface.
 *
 * @param surface Surface with expanded knots.
 * @param u First parameter; clamped to the valid domain.
 * @param v Second parameter; clamped to the valid domain.
 */
export function evaluateBSplineSurface(surface: BSplineSurface, u: number, v: number): Vec3 {
  let net = surfaceCache.get(surface);
  if (!net) {
    const numU = surface.controlPoints.length;
    const numV = surface.controlPoints[0].length;
    const data = new Float64Array(numU * numV * 4);
    for (let i = 0; i < numU; i++) {
      for (let j = 0; j < numV; j++) {
        const w = surface.weights?.[i]?.[j] ?? 1;
        const point = surface.controlPoints[i][j];
        const o = (i * numV + j) * 4;
        data[o] = point[0] * w;
        data[o + 1] = point[1] * w;
        data[o + 2] = point[2] * w;
        data[o + 3] = w;
      }
    }
    net = { data, numU, numV };
    surfaceCache.set(surface, net);
  }
  const { data, numU, numV } = net;
  const p = surface.uDegree;
  const q = surface.vDegree;
  const uc = Math.max(surface.uKnots[p], Math.min(surface.uKnots[numU], u));
  const vc = Math.max(surface.vKnots[q], Math.min(surface.vKnots[numV], v));
  const uSpan = findSpan(numU - 1, p, surface.uKnots, uc);
  const vSpan = findSpan(numV - 1, q, surface.vKnots, vc);
  basisFunctions(uSpan, uc, p, surface.uKnots, scratchU, scratchLeft, scratchRight);
  basisFunctions(vSpan, vc, q, surface.vKnots, scratchV, scratchLeft, scratchRight);
  let x = 0;
  let y = 0;
  let z = 0;
  let w = 0;
  for (let a = 0; a <= p; a++) {
    const row = uSpan - p + a;
    for (let b = 0; b <= q; b++) {
      const o = (row * numV + (vSpan - q + b)) * 4;
      const f = scratchU[a] * scratchV[b];
      x += f * data[o];
      y += f * data[o + 1];
      z += f * data[o + 2];
      w += f * data[o + 3];
    }
  }
  if (Math.abs(w) < 1e-15) w = 1;
  return [x / w, y / w, z / w];
}

/** Valid parameter domain of a surface. */
function domain(surface: BSplineSurface): { uMin: number; uMax: number; vMin: number; vMax: number } {
  return {
    uMin: surface.uKnots[surface.uDegree],
    uMax: surface.uKnots[surface.uKnots.length - surface.uDegree - 1],
    vMin: surface.vKnots[surface.vDegree],
    vMax: surface.vKnots[surface.vKnots.length - surface.vDegree - 1],
  };
}

/** True when the first and last control rows (`u`) or columns (`v`) coincide, i.e. the surface closes on itself. */
function rowsCoincide(net: readonly (readonly Vec3[])[], direction: 'u' | 'v'): boolean {
  const first = direction === 'u' ? net[0] : net.map((row) => row[0]);
  const last = direction === 'u' ? net[net.length - 1] : net.map((row) => row[row.length - 1]);
  if (first.length < 2 || net.length < 3 || net[0].length < 3) return false;
  let spread = 0;
  for (let i = 1; i < first.length; i++) spread = Math.max(spread, distance(first[i], first[0]));
  // A row collapsed to one point is a pole, not a seam.
  if (spread < 1e-9) return false;
  return first.every((point, i) => distance(point, last[i]) < 1e-7 * Math.max(1, spread));
}

/**
 * Builds the evaluator of a B-spline surface.
 *
 * `inverse` is a coarse grid search refined by Gauss-Newton: B-spline surfaces
 * have no closed form. It never returns NaN.
 */
export function createBSplineSurfaceEvaluator(surface: BSplineSurface): SurfaceEvaluator {
  const { uMin, uMax, vMin, vMax } = domain(surface);
  const hu = (uMax - uMin) * 1e-6;
  const hv = (vMax - vMin) * 1e-6;
  const uSpan = uMax - uMin;
  const vSpan = vMax - vMin;
  // Exporters often leave the closed flags at false for surfaces whose first and
  // last control rows coincide (cylinder-like patches), so closure is read from
  // the geometry too. Without it the seam edge is projected to the wrong side.
  const closedU = surface.uClosed || rowsCoincide(surface.controlPoints, 'u');
  const closedV = surface.vClosed || rowsCoincide(surface.controlPoints, 'v');
  const periodic: (0 | 1)[] = [];
  if (closedU) periodic.push(0);
  if (closedV) periodic.push(1);
  // A closed surface is periodic: boundary parameters unwrapped past the end must map back into the domain.
  const wrapU = (u: number): number => (closedU && uSpan > 0 ? uMin + ((((u - uMin) % uSpan) + uSpan) % uSpan) : u);
  const wrapV = (v: number): number => (closedV && vSpan > 0 ? vMin + ((((v - vMin) % vSpan) + vSpan) % vSpan) : v);

  const GRID_N = 12;
  let grid: Float64Array | null = null;
  let last: Vec2 | null = null;

  const partials = (u: number, v: number): { du: Vec3; dv: Vec3 } => {
    // One-sided differences at the domain border keep the clamped evaluation honest.
    const u0 = Math.max(uMin, u - hu);
    const u1 = Math.min(uMax, u + hu);
    const v0 = Math.max(vMin, v - hv);
    const v1 = Math.min(vMax, v + hv);
    const du = scale(sub(evaluateBSplineSurface(surface, u1, v), evaluateBSplineSurface(surface, u0, v)), 1 / Math.max(u1 - u0, 1e-30));
    const dv = scale(sub(evaluateBSplineSurface(surface, u, v1), evaluateBSplineSurface(surface, u, v0)), 1 / Math.max(v1 - v0, 1e-30));
    return { du, dv };
  };

  return {
    periodic,
    periods: [uSpan, vSpan],
    evaluate: (u, v) => evaluateBSplineSurface(surface, wrapU(u), wrapV(v)),
    normal(u, v) {
      const { du, dv } = partials(wrapU(u), wrapV(v));
      return normalize(cross(du, dv));
    },
    inverse(pt: Vec3): Vec2 {
      let u = (uMin + uMax) / 2;
      let v = (vMin + vMax) / 2;
      let bestDist = Infinity;
      // The grid is evaluated once per surface: a face asks for hundreds of inverses.
      if (!grid) {
        grid = new Float64Array((GRID_N + 1) * (GRID_N + 1) * 3);
        for (let i = 0; i <= GRID_N; i++) {
          for (let j = 0; j <= GRID_N; j++) {
            const q = evaluateBSplineSurface(surface, uMin + (uSpan * i) / GRID_N, vMin + (vSpan * j) / GRID_N);
            grid.set(q, (i * (GRID_N + 1) + j) * 3);
          }
        }
      }
      for (let i = 0; i <= GRID_N; i++) {
        for (let j = 0; j <= GRID_N; j++) {
          const o = (i * (GRID_N + 1) + j) * 3;
          const d = (grid[o] - pt[0]) ** 2 + (grid[o + 1] - pt[1]) ** 2 + (grid[o + 2] - pt[2]) ** 2;
          if (d < bestDist) {
            bestDist = d;
            u = uMin + (uSpan * i) / GRID_N;
            v = vMin + (vSpan * j) / GRID_N;
          }
        }
      }
      // Consecutive boundary samples are close: the previous answer is often a better start.
      if (last) {
        const q = evaluateBSplineSurface(surface, last[0], last[1]);
        const d = (q[0] - pt[0]) ** 2 + (q[1] - pt[1]) ** 2 + (q[2] - pt[2]) ** 2;
        if (d < bestDist) {
          u = last[0];
          v = last[1];
        }
      }

      for (let iter = 0; iter < 25; iter++) {
        const p = evaluateBSplineSurface(surface, u, v);
        const diff = sub(p, pt);
        if (distance(p, pt) < 1e-10) break;
        const { du, dv } = partials(u, v);
        const a11 = dot(du, du);
        const a12 = dot(du, dv);
        const a22 = dot(dv, dv);
        const b1 = -dot(du, diff);
        const b2 = -dot(dv, diff);
        const det = a11 * a22 - a12 * a12;
        if (Math.abs(det) < 1e-20) break;
        u = Math.max(uMin, Math.min(uMax, u + (a22 * b1 - a12 * b2) / det));
        v = Math.max(vMin, Math.min(vMax, v + (a11 * b2 - a12 * b1) / det));
      }
      last = [u, v];
      return [u, v];
    },
  };
}
