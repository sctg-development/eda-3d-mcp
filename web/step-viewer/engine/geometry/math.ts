/**
 * Small vector helpers on plain `[x, y, z]` tuples.
 *
 * Tuples (not classes) keep the engine free of any 3D library: it must run in a
 * Web Worker and in Node tests without `three`.
 */
import type { Vec3, Vec2, Axis2Placement3D } from './types';

export function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function scale(v: Vec3, s: number): Vec3 {
  return [v[0] * s, v[1] * s, v[2] * s];
}

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function length(v: Vec3): number {
  return Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
}

/** Unit vector; the zero vector for a (near) zero input, never NaN. */
export function normalize(v: Vec3): Vec3 {
  const len = length(v);
  if (len < 1e-15) return [0, 0, 0];
  return [v[0] / len, v[1] / len, v[2] / len];
}

export function distance(a: Vec3, b: Vec3): number {
  return length(sub(a, b));
}

export function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

export function add2(a: Vec2, b: Vec2): Vec2 {
  return [a[0] + b[0], a[1] + b[1]];
}

export function sub2(a: Vec2, b: Vec2): Vec2 {
  return [a[0] - b[0], a[1] - b[1]];
}

export function scale2(v: Vec2, s: number): Vec2 {
  return [v[0] * s, v[1] * s];
}

/** Orthonormal frame of an AXIS2_PLACEMENT_3D: x = reference direction, z = axis, y = z × x. */
export function getFrame(placement: Axis2Placement3D): { x: Vec3; y: Vec3; z: Vec3 } {
  const z = normalize(placement.axis);
  let x = normalize(placement.refDir);
  // STEP only requires refDir to be non-parallel to the axis, not perpendicular.
  x = normalize(sub(x, scale(z, dot(x, z))));
  if (x[0] === 0 && x[1] === 0 && x[2] === 0) {
    // Degenerate reference direction: pick any vector perpendicular to the axis.
    x = normalize(cross(z, Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  }
  const y = cross(z, x);
  return { x, y, z };
}

/**
 * Rotates a point about the line through `origin` with direction `axis` (unit),
 * by `angle` radians, counter-clockwise when looking against the axis
 * (right-hand rule). Rodrigues' formula.
 */
export function rotateAbout(point: Vec3, origin: Vec3, axis: Vec3, angle: number): Vec3 {
  const p = sub(point, origin);
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const kxp = cross(axis, p);
  const kdp = dot(axis, p) * (1 - c);
  return [
    origin[0] + p[0] * c + kxp[0] * s + axis[0] * kdp,
    origin[1] + p[1] * c + kxp[1] * s + axis[1] * kdp,
    origin[2] + p[2] * c + kxp[2] * s + axis[2] * kdp,
  ];
}

/** True when every component is a finite number. */
export function isFiniteVec3(v: Vec3): boolean {
  return Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
}
