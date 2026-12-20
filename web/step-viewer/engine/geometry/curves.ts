/**
 * Curve evaluation, closest-parameter search and edge parameter ranges.
 *
 * An EDGE_CURVE only stores two vertices, a curve and a same-sense flag, so the
 * arc between the vertices has to be reconstructed here.
 */
import type { Vec3 } from './types';
import type { Curve, LineCurve, CircleCurve, EllipseCurve, HyperbolaCurve, ParabolaCurve, BSplineCurve } from '../brep/types';
import { add, scale, sub, dot, distance, getFrame } from './math';
import { evaluateBSplineCurve } from './bspline';

/** Angular step of sampled circles and ellipses: 48 segments per full turn. */
const SEGMENT_ANGLE = (2 * Math.PI) / 48;

export function evaluateLine(curve: LineCurve, t: number): Vec3 {
  return add(curve.point, scale(curve.direction, t * curve.magnitude));
}

export function evaluateCircle(curve: CircleCurve, t: number): Vec3 {
  const { x, y } = getFrame(curve.placement);
  const R = curve.radius;
  return add(curve.placement.location, add(scale(x, R * Math.cos(t)), scale(y, R * Math.sin(t))));
}

export function evaluateEllipse(curve: EllipseCurve, t: number): Vec3 {
  const { x, y } = getFrame(curve.placement);
  return add(
    curve.placement.location,
    add(scale(x, curve.semiAxis1 * Math.cos(t)), scale(y, curve.semiAxis2 * Math.sin(t))),
  );
}

export function evaluateHyperbola(curve: HyperbolaCurve, t: number): Vec3 {
  const { x, y } = getFrame(curve.placement);
  return add(
    curve.placement.location,
    add(scale(x, curve.semiAxis * Math.cosh(t)), scale(y, curve.semiImagAxis * Math.sinh(t))),
  );
}

export function evaluateParabola(curve: ParabolaCurve, t: number): Vec3 {
  const { x, y } = getFrame(curve.placement);
  const f = curve.focalDist;
  return add(curve.placement.location, add(scale(x, f * t * t), scale(y, 2 * f * t)));
}

/** Parameter interval of a B-spline curve. */
function splineDomain(curve: BSplineCurve): [number, number] {
  return [curve.knots[curve.degree], curve.knots[curve.knots.length - curve.degree - 1]];
}

/**
 * Evaluates any curve.
 *
 * @param curve Curve to evaluate.
 * @param t Parameter. For a closed B-spline it wraps around the domain, so an
 *   edge crossing the seam of a closed curve can use parameters past the end.
 */
export function evaluateCurve(curve: Curve, t: number): Vec3 {
  switch (curve.kind) {
    case 'line': return evaluateLine(curve, t);
    case 'circle': return evaluateCircle(curve, t);
    case 'ellipse': return evaluateEllipse(curve, t);
    case 'hyperbola': return evaluateHyperbola(curve, t);
    case 'parabola': return evaluateParabola(curve, t);
    case 'bspline_curve': {
      if (curve.closed) {
        const [lo, hi] = splineDomain(curve);
        const span = hi - lo;
        if (span > 0 && (t < lo || t > hi)) t = lo + ((((t - lo) % span) + span) % span);
      }
      return evaluateBSplineCurve(curve, t);
    }
  }
}

/** True for curves whose parameter is an angle (periodic with period 2π). */
export function isAngularCurve(curve: Curve): boolean {
  return curve.kind === 'circle' || curve.kind === 'ellipse';
}

/**
 * Parameter of the point of the curve closest to `pt`.
 *
 * Exact for analytic curves (the point is assumed to lie on the curve); a
 * sampled search refined by golden-section for B-splines.
 *
 * @returns A parameter, never NaN. Angles are in `(-π, π]`.
 */
export function closestParam(curve: Curve, pt: Vec3): number {
  switch (curve.kind) {
    case 'line':
      return dot(sub(pt, curve.point), curve.direction) / curve.magnitude;
    case 'circle': {
      const { x, y } = getFrame(curve.placement);
      const d = sub(pt, curve.placement.location);
      return Math.atan2(dot(d, y), dot(d, x));
    }
    case 'ellipse': {
      const { x, y } = getFrame(curve.placement);
      const d = sub(pt, curve.placement.location);
      return Math.atan2(dot(d, y) / curve.semiAxis2, dot(d, x) / curve.semiAxis1);
    }
    case 'hyperbola': {
      const { y } = getFrame(curve.placement);
      return Math.asinh(dot(sub(pt, curve.placement.location), y) / curve.semiImagAxis);
    }
    case 'parabola': {
      const { y } = getFrame(curve.placement);
      return dot(sub(pt, curve.placement.location), y) / (2 * curve.focalDist);
    }
    case 'bspline_curve': {
      const [lo, hi] = splineDomain(curve);
      const samples = Math.max(64, curve.controlPoints.length * 8);
      let bestIndex = 0;
      let bestDist = Infinity;
      for (let i = 0; i <= samples; i++) {
        const d = distance(evaluateBSplineCurve(curve, lo + ((hi - lo) * i) / samples), pt);
        if (d < bestDist) {
          bestDist = d;
          bestIndex = i;
        }
      }
      let a = lo + ((hi - lo) * Math.max(bestIndex - 1, 0)) / samples;
      let b = lo + ((hi - lo) * Math.min(bestIndex + 1, samples)) / samples;
      const golden = 0.6180339887498949;
      for (let iter = 0; iter < 40; iter++) {
        const c = b - golden * (b - a);
        const d = a + golden * (b - a);
        if (distance(evaluateBSplineCurve(curve, c), pt) < distance(evaluateBSplineCurve(curve, d), pt)) b = d;
        else a = c;
      }
      return (a + b) / 2;
    }
  }
}

/**
 * Parameter interval `[tStart, tEnd]` of an EDGE_CURVE.
 *
 * `evaluate(tStart)` is the start vertex and `evaluate(tEnd)` the end vertex.
 * `sameSense = true` means the parameter grows from start to end. When start and
 * end coincide on a closed curve (a full circle), the whole period is used.
 */
export function edgeParamRange(
  curve: Curve,
  startPt: Vec3,
  endPt: Vec3,
  sameSense: boolean,
): { tStart: number; tEnd: number } {
  const tS = closestParam(curve, startPt);
  let tE = closestParam(curve, endPt);
  const coincident = distance(startPt, endPt) < 1e-7;

  if (isAngularCurve(curve)) {
    if (coincident) tE = sameSense ? tS + 2 * Math.PI : tS - 2 * Math.PI;
    else if (sameSense) while (tE < tS - 1e-10) tE += 2 * Math.PI;
    else while (tE > tS + 1e-10) tE -= 2 * Math.PI;
    return { tStart: tS, tEnd: tE };
  }

  if (curve.kind === 'bspline_curve') {
    const [lo, hi] = splineDomain(curve);
    if (coincident) return sameSense ? { tStart: lo, tEnd: hi } : { tStart: hi, tEnd: lo };
    if (curve.closed) {
      const span = hi - lo;
      if (sameSense) while (tE < tS - 1e-9) tE += span;
      else while (tE > tS + 1e-9) tE -= span;
    }
  }
  return { tStart: tS, tEnd: tE };
}

/**
 * Number of segments used to sample an edge.
 *
 * It depends only on the edge, never on the face being tessellated, so the two
 * faces sharing an edge get identical vertices along it (no cracks).
 */
export function edgeSegmentCount(curve: Curve, tStart: number, tEnd: number): number {
  switch (curve.kind) {
    case 'line': return 1;
    case 'circle':
    case 'ellipse': return Math.max(2, Math.ceil(Math.abs(tEnd - tStart) / SEGMENT_ANGLE));
    case 'hyperbola':
    case 'parabola': return 24;
    case 'bspline_curve': return Math.min(Math.max(curve.controlPoints.length * 3, 12), 96);
  }
}
