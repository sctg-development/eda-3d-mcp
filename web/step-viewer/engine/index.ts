/**
 * STEP engine entry point: STEP text in, coloured triangle meshes out.
 *
 * Pure TypeScript with no DOM, Node, Workers or `three` dependency, so it runs
 * in a Web Worker, in the Vitest tests and in the survey script alike.
 */
import { tokenize } from './syntax/lexer';
import { parseStepFile } from './syntax/parser';
import { StepResolver } from './syntax/resolver';
import { BrepReader, readSolid, UnsupportedGeometryError } from './brep/walker';
import { collectSolidInstances } from './brep/assembly';
import { DEFAULT_STYLE, StyleTable } from './brep/styles';
import { tessellateFace, type TessellatedFace } from './geometry/tessellate';
import { IDENTITY, determinant, isIdentity, transformPoint, type Mat34 } from './geometry/transform';
import type { StepMesh, StepModel, StepStats } from './types';

export type { StepMesh, StepModel, StepStats } from './types';

/** Faces of one shell, cached after the first tessellation (None = skipped). */
interface FaceResult {
  tessellated: TessellatedFace | null;
  /** Entity type blamed for a skip, if any. */
  unsupported: string | null;
  colorKey: string;
  color: [number, number, number];
  opacity: number;
}

/** Accumulates the triangles of one (colour, opacity) bucket. */
interface Bucket {
  color: [number, number, number];
  opacity: number;
  positions: number[][];
  normals: number[][];
  indices: number[][];
  vertexCount: number;
}

/**
 * Wall-clock budget for tessellation. Past it the remaining faces are skipped
 * (and counted as TIME_BUDGET) instead of freezing the caller: a viewer prefers
 * a partial model to a hung worker. The slowest file of the library takes a
 * small fraction of it.
 */
const TIME_BUDGET_MS = 90_000;

/** Solid instances of the file; never throws (a broken product structure degrades to bare solids). */
function safeInstances(resolver: StepResolver): ReturnType<typeof collectSolidInstances> {
  try {
    return collectSolidInstances(resolver);
  } catch {
    return resolver
      .findByType('MANIFOLD_SOLID_BREP')
      .map((entity) => ({ solidId: entity.id, matrix: IDENTITY }));
  }
}

/**
 * Parses a STEP file and tessellates its solids.
 *
 * Faces with unsupported geometry are skipped and counted in `stats`; the rest
 * of the model is still returned.
 *
 * @param text Content of a `.step` / `.stp` file (AP203, AP214 or AP242 geometry).
 * @returns Meshes merged per material, and statistics.
 * @throws Error with a readable message when the text is not a STEP file or
 *   contains no solid.
 */
export function parseStep(text: string): StepModel {
  const t0 = now();
  const file = (() => {
    try {
      return parseStepFile(tokenize(text));
    } catch (error) {
      throw new Error(`Not a valid STEP file: ${error instanceof Error ? error.message : String(error)}`);
    }
  })();
  const resolver = new StepResolver(file);
  const instances = safeInstances(resolver);
  if (instances.length === 0) throw new Error('This STEP file contains no solid geometry (MANIFOLD_SOLID_BREP).');
  const styles = new StyleTable(resolver);
  const parseMs = now() - t0;

  const t1 = now();
  const reader = new BrepReader(resolver);
  const stats: StepStats = {
    faces: 0, tessellated: 0, skipped: 0, unsupported: {}, solids: 0, triangles: 0,
    parseMs, tessellateMs: 0, bbox: null,
  };
  const buckets = new Map<string, Bucket>();
  const solidFaces = new Map<number, FaceResult[]>();

  const deadline = t1 + TIME_BUDGET_MS;
  for (const instance of instances) {
    let faces = solidFaces.get(instance.solidId);
    if (!faces) {
      faces = tessellateSolid(resolver, reader, styles, instance.solidId, deadline);
      solidFaces.set(instance.solidId, faces);
    }
    stats.solids++;
    for (const face of faces) {
      stats.faces++;
      if (!face.tessellated) {
        stats.skipped++;
        const type = face.unsupported ?? 'TESSELLATION_FAILED';
        stats.unsupported[type] = (stats.unsupported[type] ?? 0) + 1;
        continue;
      }
      stats.tessellated++;
      addToBucket(buckets, face, instance.matrix.every(Number.isFinite) ? instance.matrix : IDENTITY);
    }
  }

  const meshes = [...buckets.values()].map(finishBucket).filter((mesh) => mesh.indices.length > 0);
  for (const mesh of meshes) stats.triangles += mesh.indices.length / 3;
  stats.bbox = boundingBox(meshes);
  stats.tessellateMs = now() - t1;
  return { meshes, stats };
}

/**
 * Tessellates every face of a solid once (the result is reused for each
 * instance of the solid) and attaches its style.
 */
function tessellateSolid(
  resolver: StepResolver,
  reader: BrepReader,
  styles: StyleTable,
  solidId: number,
  deadline: number,
): FaceResult[] {
  const faces = tessellateSolidRaw(resolver, reader, styles, solidId, deadline);
  correctSolidOrientation(faces);
  return faces;
}

/** Tessellates the faces of a solid without the orientation check. */
function tessellateSolidRaw(
  resolver: StepResolver,
  reader: BrepReader,
  styles: StyleTable,
  solidId: number,
  deadline = Infinity,
): FaceResult[] {
  const results: FaceResult[] = [];
  let solid: ReturnType<typeof readSolid>;
  try {
    solid = readSolid(resolver, solidId);
  } catch (error) {
    // A solid whose topology cannot be read counts as one skipped face.
    const unsupported = error instanceof UnsupportedGeometryError ? error.entityType : 'UNREADABLE_SOLID';
    return [{ tessellated: null, unsupported, colorKey: 'default', color: DEFAULT_STYLE.color, opacity: DEFAULT_STYLE.opacity }];
  }
  for (const shell of solid.shells) {
    for (const faceId of shell.faceIds) {
      const style = styles.styleOf(faceId, shell.id, solid.id);
      const base = {
        color: style.color,
        opacity: style.opacity,
        colorKey: `${style.color.map((c) => c.toFixed(4)).join(',')}|${style.opacity.toFixed(3)}`,
      };
      if (now() > deadline) {
        results.push({ ...base, tessellated: null, unsupported: 'TIME_BUDGET' });
        continue;
      }
      try {
        const tessellated = tessellateFace(reader.resolveFace(faceId, shell.flipped));
        results.push({ ...base, tessellated, unsupported: null });
      } catch (error) {
        const unsupported = error instanceof UnsupportedGeometryError ? error.entityType : null;
        results.push({ ...base, tessellated: null, unsupported });
      }
    }
  }
  return results;
}

/** Outcome of the orientation check of one solid, for diagnostics. */
interface OrientationCheck {
  /** Signed volume of the solid's triangles, in model units cubed. */
  volume: number;
  /** Volume of the solid's bounding box. */
  bboxVolume: number;
}

/** Signed volume (divergence theorem) and bounding-box volume of tessellated faces. */
function measureSolid(faces: readonly FaceResult[]): OrientationCheck {
  let volume = 0;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const { tessellated: t } of faces) {
    if (!t) continue;
    const p = t.positions;
    for (let i = 0; i < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        if (p[i + k] < min[k]) min[k] = p[i + k];
        if (p[i + k] > max[k]) max[k] = p[i + k];
      }
    }
    for (let i = 0; i < t.indices.length; i += 3) {
      const a = t.indices[i] * 3, b = t.indices[i + 1] * 3, c = t.indices[i + 2] * 3;
      volume += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
        - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c])
        + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
    }
  }
  const bboxVolume = min[0] === Infinity ? 0 : (max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2]);
  return { volume, bboxVolume };
}

/**
 * Flips a solid whose triangles enclose a clearly negative volume.
 *
 * Some exporters write a closed shell with inverted face orientation. A negative
 * signed volume is the one symptom that does not depend on how the shell is
 * split into faces. The threshold keeps open or nearly flat shells, whose volume
 * is numerical noise of either sign, untouched.
 *
 * @returns true when the faces were flipped.
 */
function correctSolidOrientation(faces: FaceResult[]): boolean {
  const { volume, bboxVolume } = measureSolid(faces);
  if (!(volume < 0) || -volume < bboxVolume * FLIP_THRESHOLD) return false;
  for (const { tessellated: t } of faces) {
    if (!t) continue;
    for (let i = 0; i < t.indices.length; i += 3) {
      const swap = t.indices[i + 1];
      t.indices[i + 1] = t.indices[i + 2];
      t.indices[i + 2] = swap;
    }
    for (let i = 0; i < t.normals.length; i++) t.normals[i] = -t.normals[i];
  }
  return true;
}

/** Fraction of the bounding-box volume the negative volume must exceed to flip a solid. */
const FLIP_THRESHOLD = 0.02;

/** Per-solid findings of {@link analyseSolids}. */
export interface SolidReport {
  /** Entity id of the solid in the file. */
  solidId: number;
  /** Faces of the solid. */
  faces: number;
  /** Signed volume after orientation correction. */
  volume: number;
  /** Volume of the solid's bounding box. */
  bboxVolume: number;
  /** Whether the engine had to flip the solid because its volume was negative. */
  flipped: boolean;
}

/**
 * Diagnostics: tessellates every distinct solid and reports its volume checks.
 * Not part of the viewer API; used by the survey script to find inside-out or
 * leaking solids, which cannot be seen without a renderer.
 *
 * @param text STEP file content.
 * @returns One report per distinct solid (empty if the file has none).
 */
export function analyseSolids(text: string): SolidReport[] {
  const resolver = new StepResolver(parseStepFile(tokenize(text)));
  const reader = new BrepReader(resolver);
  const styles = new StyleTable(resolver);
  const reports: SolidReport[] = [];
  const seen = new Set<number>();
  for (const { solidId } of collectSolidInstances(resolver)) {
    if (seen.has(solidId)) continue;
    seen.add(solidId);
    const faces = tessellateSolidRaw(resolver, reader, styles, solidId);
    const flipped = correctSolidOrientation(faces);
    reports.push({ solidId, faces: faces.length, ...measureSolid(faces), flipped });
  }
  return reports;
}

/** Copies a face into its material bucket, applying the instance placement. */
function addToBucket(buckets: Map<string, Bucket>, face: FaceResult, matrix: Mat34): void {
  let bucket = buckets.get(face.colorKey);
  if (!bucket) {
    bucket = { color: face.color, opacity: face.opacity, positions: [], normals: [], indices: [], vertexCount: 0 };
    buckets.set(face.colorKey, bucket);
  }
  const source = face.tessellated as TessellatedFace;
  const count = source.positions.length / 3;

  if (isIdentity(matrix)) {
    bucket.positions.push(Array.from(source.positions));
    bucket.normals.push(Array.from(source.normals));
    bucket.indices.push(Array.from(source.indices, (i) => i + bucket.vertexCount));
  } else {
    const positions = new Array<number>(count * 3);
    const normals = new Array<number>(count * 3);
    for (let i = 0; i < count; i++) {
      const p = transformPoint(matrix, [source.positions[i * 3], source.positions[i * 3 + 1], source.positions[i * 3 + 2]]);
      positions[i * 3] = p[0]; positions[i * 3 + 1] = p[1]; positions[i * 3 + 2] = p[2];
      // Placements are rigid: the rotation part transforms normals as well.
      const nx = source.normals[i * 3], ny = source.normals[i * 3 + 1], nz = source.normals[i * 3 + 2];
      normals[i * 3] = matrix[0] * nx + matrix[1] * ny + matrix[2] * nz;
      normals[i * 3 + 1] = matrix[4] * nx + matrix[5] * ny + matrix[6] * nz;
      normals[i * 3 + 2] = matrix[8] * nx + matrix[9] * ny + matrix[10] * nz;
    }
    const mirrored = determinant(matrix) < 0;
    const indices = new Array<number>(source.indices.length);
    for (let i = 0; i < source.indices.length; i += 3) {
      const a = source.indices[i] + bucket.vertexCount;
      const b = source.indices[i + 1] + bucket.vertexCount;
      const c = source.indices[i + 2] + bucket.vertexCount;
      indices[i] = a; indices[i + 1] = mirrored ? c : b; indices[i + 2] = mirrored ? b : c;
    }
    bucket.positions.push(positions);
    bucket.normals.push(normals);
    bucket.indices.push(indices);
  }
  bucket.vertexCount += count;
}

function finishBucket(bucket: Bucket): StepMesh {
  const flatten = <T extends Float32Array | Uint32Array>(chunks: number[][], make: (n: number) => T): T => {
    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const out = make(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  };
  return {
    positions: flatten(bucket.positions, (n) => new Float32Array(n)),
    normals: flatten(bucket.normals, (n) => new Float32Array(n)),
    indices: flatten(bucket.indices, (n) => new Uint32Array(n)),
    color: bucket.color,
    opacity: bucket.opacity,
  };
}

function boundingBox(meshes: readonly StepMesh[]): StepStats['bbox'] {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let any = false;
  for (const mesh of meshes) {
    for (let i = 0; i < mesh.positions.length; i += 3) {
      any = true;
      for (let k = 0; k < 3; k++) {
        const value = mesh.positions[i + k];
        if (value < min[k]) min[k] = value;
        if (value > max[k]) max[k] = value;
      }
    }
  }
  return any ? { min, max } : null;
}

/**
 * Buffers of a model, for `postMessage(model, transferablesOf(model))` from a
 * Web Worker (moves the memory instead of copying it).
 */
export function transferablesOf(model: StepModel): ArrayBuffer[] {
  return model.meshes.flatMap((mesh) => [mesh.positions.buffer, mesh.normals.buffer, mesh.indices.buffer] as ArrayBuffer[]);
}

/** Monotonic milliseconds; `performance` exists in browsers, Workers and Node 16+. */
function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}
