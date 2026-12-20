/**
 * Boundary-representation model produced by the walker and consumed by the
 * tessellator. Geometry only: styles and assembly placement are resolved
 * separately (see styles.ts and assembly.ts).
 */
import type { Vec3, Axis2Placement3D } from '../geometry/types';

export interface PlaneSurface {
  kind: 'plane';
  placement: Axis2Placement3D;
}

export interface CylindricalSurface {
  kind: 'cylindrical';
  placement: Axis2Placement3D;
  radius: number;
}

export interface ConicalSurface {
  kind: 'conical';
  placement: Axis2Placement3D;
  /** Radius at the placement origin (may be 0 when the origin is the apex). */
  radius: number;
  /** Half opening angle in radians. */
  semiAngle: number;
}

export interface SphericalSurface {
  kind: 'spherical';
  placement: Axis2Placement3D;
  radius: number;
}

export interface ToroidalSurface {
  kind: 'toroidal';
  placement: Axis2Placement3D;
  majorRadius: number;
  minorRadius: number;
}

export interface RevolutionSurface {
  kind: 'revolution';
  /** Profile curve swept around the axis. */
  curve: Curve;
  axisLocation: Vec3;
  /** Unit direction of the rotation axis. */
  axisDirection: Vec3;
}

export interface ExtrusionSurface {
  kind: 'extrusion';
  /** Profile curve translated along `direction`. */
  curve: Curve;
  /** Unit extrusion direction. */
  direction: Vec3;
}

export interface BSplineSurface {
  kind: 'bspline_surface';
  uDegree: number;
  vDegree: number;
  /** `[uRows][vCols]` */
  controlPoints: Vec3[][];
  /** Same shape as `controlPoints`; absent for a non-rational surface. */
  weights?: number[][];
  /** Knot vectors with multiplicities already expanded. */
  uKnots: number[];
  vKnots: number[];
  uClosed: boolean;
  vClosed: boolean;
}

export type Surface =
  | PlaneSurface
  | CylindricalSurface
  | ConicalSurface
  | SphericalSurface
  | ToroidalSurface
  | RevolutionSurface
  | ExtrusionSurface
  | BSplineSurface;

export interface LineCurve {
  kind: 'line';
  point: Vec3;
  direction: Vec3;
  magnitude: number;
}

export interface CircleCurve {
  kind: 'circle';
  placement: Axis2Placement3D;
  radius: number;
}

export interface EllipseCurve {
  kind: 'ellipse';
  placement: Axis2Placement3D;
  semiAxis1: number;
  semiAxis2: number;
}

export interface HyperbolaCurve {
  kind: 'hyperbola';
  placement: Axis2Placement3D;
  semiAxis: number;
  semiImagAxis: number;
}

export interface ParabolaCurve {
  kind: 'parabola';
  placement: Axis2Placement3D;
  focalDist: number;
}

export interface BSplineCurve {
  kind: 'bspline_curve';
  degree: number;
  controlPoints: Vec3[];
  /** Absent for a non-rational curve. */
  weights?: number[];
  knots: number[];
  closed: boolean;
}

export type Curve = LineCurve | CircleCurve | EllipseCurve | HyperbolaCurve | ParabolaCurve | BSplineCurve;

export interface OrientedEdge {
  curve: Curve;
  startPoint: Vec3;
  endPoint: Vec3;
  /** ORIENTED_EDGE orientation: true = traversed from the edge start to its end. */
  orientation: boolean;
  /** EDGE_CURVE same_sense: whether the curve parameter grows from start to end. */
  edgeSameSense: boolean;
}

export interface EdgeLoop {
  edges: OrientedEdge[];
}

export interface BrepFace {
  /** Entity id of the ADVANCED_FACE, used to look up its style. */
  id: number;
  surface: Surface;
  outerBound: EdgeLoop;
  innerBounds: EdgeLoop[];
  sameSense: boolean;
}

/** A closed or open shell of a solid, with the id used for shell-level styles. */
export interface BrepShell {
  id: number;
  faceIds: number[];
  /** True for a void of BREP_WITH_VOIDS whose orientation is reversed. */
  flipped: boolean;
}

/** A solid: one outer shell plus optional void shells. */
export interface BrepSolid {
  id: number;
  shells: BrepShell[];
}
