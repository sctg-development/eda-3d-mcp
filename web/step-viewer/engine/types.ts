/**
 * Public types of the STEP engine (see index.ts for the entry point).
 */

/** Triangles of one material. One mesh per distinct (colour, opacity). */
export interface StepMesh {
  /** xyz triples, in the model (root) frame and the units of the file (mm for KiCad). */
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** 0..1 per channel, exactly as written in the file (the viewer converts sRGB). */
  color: [number, number, number];
  /** 1 = opaque. */
  opacity: number;
}

/** Counters describing what was read and what could not be rendered. */
export interface StepStats {
  /** Faces found in the file, counted per instance after assembly expansion. */
  faces: number;
  /** Faces that produced triangles. */
  tessellated: number;
  /** Faces dropped (unsupported geometry or failed tessellation). */
  skipped: number;
  /** STEP entity type -> number of faces affected, e.g. `{ SURFACE_OF_REVOLUTION: 3 }`. */
  unsupported: Record<string, number>;
  solids: number;
  triangles: number;
  parseMs: number;
  tessellateMs: number;
  bbox: { min: [number, number, number]; max: [number, number, number] } | null;
}

export interface StepModel {
  meshes: StepMesh[];
  stats: StepStats;
}
