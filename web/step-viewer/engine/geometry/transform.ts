/**
 * Rigid placements used by STEP assemblies.
 *
 * A placement is a 3x4 row-major matrix `[r00 r01 r02 tx, r10 ... ty, r20 ... tz]`.
 * Assembly transforms are rigid (rotation + translation), so the inverse is
 * computed from the orthonormal rotation, but a general 3x3 inverse is used to
 * stay correct if an exporter writes a slightly non-orthonormal axis.
 */
import type { Axis2Placement3D, Vec3 } from './types';
import { getFrame } from './math';

/** 3x4 row-major affine matrix. */
export type Mat34 = readonly number[];

export const IDENTITY: Mat34 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

/** Matrix of the frame described by an AXIS2_PLACEMENT_3D (local -> parent coordinates). */
export function placementMatrix(placement: Axis2Placement3D): Mat34 {
  const { x, y, z } = getFrame(placement);
  const o = placement.location;
  return [x[0], y[0], z[0], o[0], x[1], y[1], z[1], o[1], x[2], y[2], z[2], o[2]];
}

/** Product `a · b`: applies `b` first, then `a`. */
export function multiply(a: Mat34, b: Mat34): Mat34 {
  const out = new Array<number>(12);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c];
    }
    out[r * 4 + 3] = a[r * 4] * b[3] + a[r * 4 + 1] * b[7] + a[r * 4 + 2] * b[11] + a[r * 4 + 3];
  }
  return out;
}

/**
 * Inverse of an affine matrix.
 *
 * @returns The inverse, or the identity when the matrix is singular (a broken
 *   transform must not make the whole model disappear).
 */
export function invert(m: Mat34): Mat34 {
  const [a, b, c, tx, d, e, f, ty, g, h, i, tz] = m as number[];
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (Math.abs(det) < 1e-18) return IDENTITY;
  const inv = 1 / det;
  const r00 = (e * i - f * h) * inv;
  const r01 = (c * h - b * i) * inv;
  const r02 = (b * f - c * e) * inv;
  const r10 = (f * g - d * i) * inv;
  const r11 = (a * i - c * g) * inv;
  const r12 = (c * d - a * f) * inv;
  const r20 = (d * h - e * g) * inv;
  const r21 = (b * g - a * h) * inv;
  const r22 = (a * e - b * d) * inv;
  return [
    r00, r01, r02, -(r00 * tx + r01 * ty + r02 * tz),
    r10, r11, r12, -(r10 * tx + r11 * ty + r12 * tz),
    r20, r21, r22, -(r20 * tx + r21 * ty + r22 * tz),
  ];
}

/** True for the exact identity matrix (lets callers skip a pointless copy). */
export function isIdentity(m: Mat34): boolean {
  return m.every((value, index) => value === IDENTITY[index]);
}

/** Determinant of the rotation part; negative means the transform mirrors (flips triangle winding). */
export function determinant(m: Mat34): number {
  const [a, b, c, , d, e, f, , g, h, i] = m as number[];
  return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
}

/** Applies the matrix to a point. */
export function transformPoint(m: Mat34, p: Vec3): Vec3 {
  return [
    m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
    m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
    m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
  ];
}
