/**
 * Surface evaluators: position, normal and inverse mapping for every supported
 * STEP surface.
 *
 * `inverse` returns NaN for a parameter that is undefined at a singular point
 * (sphere poles, cone apex, axis crossing of a revolution): the caller repairs
 * it from the neighbouring boundary points.
 */
import type { Vec3, Vec2 } from './types';
import type {
  Surface, PlaneSurface, CylindricalSurface, ConicalSurface, SphericalSurface,
  ToroidalSurface, RevolutionSurface, ExtrusionSurface,
} from '../brep/types';
import { add, sub, scale, dot, cross, normalize, length, getFrame, rotateAbout } from './math';
import { createBSplineSurfaceEvaluator } from './bspline';
import { evaluateCurve, closestParam, isAngularCurve } from './curves';

export interface SurfaceEvaluator {
  /** Parameter dimensions that wrap around (angles, closed B-splines), for boundary unwrapping. */
  periodic: (0 | 1)[];
  /** Period of each parameter (2π unless the surface is a closed B-spline). */
  periods: Vec2;
  evaluate(u: number, v: number): Vec3;
  /** Unit normal in the natural orientation of the surface (before the face's same_sense). */
  normal(u: number, v: number): Vec3;
  inverse(pt: Vec3): Vec2;
}

const FULL_TURN: Vec2 = [2 * Math.PI, 2 * Math.PI];

/** Relative size of the finite-difference step used for numerical normals. */
const DIFF_STEP = 1e-6;

/** Normal from central differences, for surfaces without a closed form. */
function numericNormal(evaluate: (u: number, v: number) => Vec3, u: number, v: number): Vec3 {
  const du = scale(sub(evaluate(u + DIFF_STEP, v), evaluate(u - DIFF_STEP, v)), 0.5 / DIFF_STEP);
  const dv = scale(sub(evaluate(u, v + DIFF_STEP), evaluate(u, v - DIFF_STEP)), 0.5 / DIFF_STEP);
  return normalize(cross(du, dv));
}

export function createPlaneEvaluator(surface: PlaneSurface): SurfaceEvaluator {
  const { location } = surface.placement;
  const { x, y, z } = getFrame(surface.placement);
  return {
    periodic: [],
    periods: FULL_TURN,
    evaluate: (u, v) => add(add(location, scale(x, u)), scale(y, v)),
    normal: () => z,
    inverse(pt) {
      const d = sub(pt, location);
      return [dot(d, x), dot(d, y)];
    },
  };
}

export function createCylinderEvaluator(surface: CylindricalSurface): SurfaceEvaluator {
  const { location } = surface.placement;
  const { x, y, z } = getFrame(surface.placement);
  const R = surface.radius;
  return {
    periodic: [0],
    periods: FULL_TURN,
    evaluate: (u, v) => add(add(location, scale(z, v)), add(scale(x, R * Math.cos(u)), scale(y, R * Math.sin(u)))),
    normal: (u) => normalize(add(scale(x, Math.cos(u)), scale(y, Math.sin(u)))),
    inverse(pt) {
      const d = sub(pt, location);
      const v = dot(d, z);
      const proj = sub(d, scale(z, v));
      return [Math.atan2(dot(proj, y), dot(proj, x)), v];
    },
  };
}

export function createConeEvaluator(surface: ConicalSurface): SurfaceEvaluator {
  const { location } = surface.placement;
  const { x, y, z } = getFrame(surface.placement);
  const R = surface.radius;
  const tanA = Math.tan(surface.semiAngle);
  return {
    periodic: [0],
    periods: FULL_TURN,
    // v is the axial coordinate; the radius grows linearly with it.
    evaluate(u, v) {
      const rho = R + v * tanA;
      return add(add(location, scale(z, v)), add(scale(x, rho * Math.cos(u)), scale(y, rho * Math.sin(u))));
    },
    normal(u) {
      const radial = add(scale(x, Math.cos(u)), scale(y, Math.sin(u)));
      return normalize(sub(radial, scale(z, tanA)));
    },
    inverse(pt) {
      const d = sub(pt, location);
      const v = dot(d, z);
      const proj = sub(d, scale(z, v));
      const rho = length(proj);
      // At the apex the angle is undefined.
      const u = rho < 1e-9 * Math.max(1, Math.abs(R) + Math.abs(v)) ? NaN : Math.atan2(dot(proj, y), dot(proj, x));
      return [u, v];
    },
  };
}

export function createSphereEvaluator(surface: SphericalSurface): SurfaceEvaluator {
  const { location } = surface.placement;
  const { x, y, z } = getFrame(surface.placement);
  const R = surface.radius;
  return {
    periodic: [0],
    periods: FULL_TURN,
    // u: longitude, v: latitude in [-π/2, π/2].
    evaluate(u, v) {
      const cv = Math.cos(v);
      return add(location, scale(add(add(scale(x, cv * Math.cos(u)), scale(y, cv * Math.sin(u))), scale(z, Math.sin(v))), R));
    },
    normal(u, v) {
      const cv = Math.cos(v);
      return normalize(add(add(scale(x, cv * Math.cos(u)), scale(y, cv * Math.sin(u))), scale(z, Math.sin(v))));
    },
    inverse(pt) {
      const d = sub(pt, location);
      const px = dot(d, x);
      const py = dot(d, y);
      const horizontal = Math.hypot(px, py);
      const v = Math.atan2(dot(d, z), horizontal);
      return [horizontal < 1e-9 * Math.max(R, 1e-9) ? NaN : Math.atan2(py, px), v];
    },
  };
}

export function createTorusEvaluator(surface: ToroidalSurface): SurfaceEvaluator {
  const { location } = surface.placement;
  const { x, y, z } = getFrame(surface.placement);
  const R = surface.majorRadius;
  const r = surface.minorRadius;
  return {
    periodic: [0, 1],
    periods: FULL_TURN,
    evaluate(u, v) {
      const majorDir = add(scale(x, Math.cos(u)), scale(y, Math.sin(u)));
      return add(add(location, scale(majorDir, R + r * Math.cos(v))), scale(z, r * Math.sin(v)));
    },
    normal(u, v) {
      const majorDir = add(scale(x, Math.cos(u)), scale(y, Math.sin(u)));
      return normalize(add(scale(majorDir, Math.cos(v)), scale(z, Math.sin(v))));
    },
    inverse(pt) {
      const d = sub(pt, location);
      const px = dot(d, x);
      const py = dot(d, y);
      const u = Math.atan2(py, px);
      const projR = px * Math.cos(u) + py * Math.sin(u);
      return [u, Math.atan2(dot(d, z), projR - R)];
    },
  };
}

export function createRevolutionEvaluator(surface: RevolutionSurface): SurfaceEvaluator {
  const { curve, axisLocation: o, axisDirection: a } = surface;

  // u = 0 is the half-plane that contains the profile curve; find a profile
  // point away from the axis to anchor it.
  const candidates = curve.kind === 'bspline_curve'
    ? [0, 0.25, 0.5, 0.75, 1].map((f) => curve.knots[curve.degree] + f * (curve.knots[curve.knots.length - curve.degree - 1] - curve.knots[curve.degree]))
    : [0, 0.5, 1, 2];
  let e0: Vec3 = [1, 0, 0];
  let best = -1;
  for (const t of candidates) {
    const rel = sub(evaluateCurve(curve, t), o);
    const perp = sub(rel, scale(a, dot(rel, a)));
    const len = length(perp);
    if (len > best) {
      best = len;
      e0 = len > 1e-12 ? scale(perp, 1 / len) : e0;
    }
  }
  const e1 = cross(a, e0);
  const scaleRef = Math.max(best, 1e-9);

  const evaluate = (u: number, v: number): Vec3 => rotateAbout(evaluateCurve(curve, v), o, a, u);

  return {
    periodic: isAngularCurve(curve) ? [0, 1] : [0],
    periods: FULL_TURN,
    evaluate,
    normal: (u, v) => numericNormal(evaluate, u, v),
    inverse(pt) {
      const rel = sub(pt, o);
      const perp = sub(rel, scale(a, dot(rel, a)));
      if (length(perp) < 1e-9 * scaleRef) return [NaN, closestParam(curve, pt)];
      const u0 = Math.atan2(dot(perp, e1), dot(perp, e0));
      // The profile may cross the axis, in which case the point sits at u0 + π.
      let bestU = u0;
      let bestV = 0;
      let bestErr = Infinity;
      for (const u of [u0, u0 + Math.PI]) {
        const q = rotateAbout(pt, o, a, -u);
        const v = closestParam(curve, q);
        const err = length(sub(evaluateCurve(curve, v), q));
        if (err < bestErr) {
          bestErr = err;
          bestU = u;
          bestV = v;
        }
      }
      return [Math.atan2(Math.sin(bestU), Math.cos(bestU)), bestV];
    },
  };
}

export function createExtrusionEvaluator(surface: ExtrusionSurface): SurfaceEvaluator {
  const { curve, direction: d } = surface;
  const evaluate = (u: number, v: number): Vec3 => add(evaluateCurve(curve, u), scale(d, v));
  const anchor = evaluateCurve(curve, 0);
  return {
    periodic: isAngularCurve(curve) ? [0] : [],
    periods: FULL_TURN,
    evaluate,
    normal: (u, v) => numericNormal(evaluate, u, v),
    inverse(pt) {
      // Slide the point back into the plane of the profile, then locate it on the curve.
      const q = sub(pt, scale(d, dot(sub(pt, anchor), d)));
      const u = closestParam(curve, q);
      return [u, dot(sub(pt, evaluateCurve(curve, u)), d)];
    },
  };
}

/**
 * Builds the evaluator for a surface.
 *
 * @param surface Any supported surface.
 */
export function createSurfaceEvaluator(surface: Surface): SurfaceEvaluator {
  switch (surface.kind) {
    case 'plane': return createPlaneEvaluator(surface);
    case 'cylindrical': return createCylinderEvaluator(surface);
    case 'conical': return createConeEvaluator(surface);
    case 'spherical': return createSphereEvaluator(surface);
    case 'toroidal': return createTorusEvaluator(surface);
    case 'revolution': return createRevolutionEvaluator(surface);
    case 'extrusion': return createExtrusionEvaluator(surface);
    case 'bspline_surface': return createBSplineSurfaceEvaluator(surface);
  }
}
