export type Vec3 = [number, number, number];
export type Vec2 = [number, number];

/** AXIS2_PLACEMENT_3D: a point and two directions defining a right-handed frame. */
export interface Axis2Placement3D {
  location: Vec3;
  /** Z direction. */
  axis: Vec3;
  /** X direction. */
  refDir: Vec3;
}
