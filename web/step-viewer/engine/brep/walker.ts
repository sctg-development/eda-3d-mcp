/**
 * Reads the BREP topology and geometry of a STEP file: solids, shells, faces,
 * edges, surfaces and curves.
 *
 * A face that uses an entity this engine cannot evaluate throws
 * `UnsupportedGeometryError`; the caller skips that face and keeps the rest of
 * the model, because a partial model is more useful than an error.
 */
import { StepResolver } from '../syntax/resolver';
import type { StepEntity, StepValue } from '../syntax/types';
import type { Vec3 } from '../geometry/types';
import type {
  BrepFace, BrepShell, BrepSolid, Surface, Curve, EdgeLoop, OrientedEdge,
} from './types';
import { normalize } from '../geometry/math';

/** Raised for an entity type (or form) the engine does not evaluate. */
export class UnsupportedGeometryError extends Error {
  /** STEP entity type to report in `stats.unsupported`. */
  readonly entityType: string;

  constructor(entityType: string) {
    super(`Unsupported geometry: ${entityType}`);
    this.name = 'UnsupportedGeometryError';
    this.entityType = entityType;
  }
}

/** Entity type names that carry no information about what the entity really is. */
const GENERIC_TYPES = new Set([
  'GEOMETRIC_REPRESENTATION_ITEM', 'REPRESENTATION_ITEM', 'BOUNDED_SURFACE', 'BOUNDED_CURVE',
  'SURFACE', 'CURVE', 'GEOMETRIC_REPRESENTATION_ITEM',
]);

/**
 * Most informative type name of an entity (a complex entity lists generic
 * supertypes too).
 */
export function describeType(entity: StepEntity): string {
  return entity.typeNames.find((name) => !GENERIC_TYPES.has(name)) ?? entity.typeNames[0] ?? 'UNKNOWN';
}

/** STEP booleans arrive as `.T.` / `.F.` / `.UNSPECIFIED.`. */
function isTrue(value: StepValue | undefined): boolean {
  return value !== undefined && value.kind === 'enum' && (value.value === 'T' || value.value === 'TRUE');
}

function expandKnots(values: number[], multiplicities: number[]): number[] {
  const result: number[] = [];
  for (let i = 0; i < values.length; i++) {
    for (let j = 0; j < multiplicities[i]; j++) result.push(values[i]);
  }
  return result;
}

/**
 * Arguments of a B-spline entity in one flat list, whether the entity is simple
 * (`B_SPLINE_SURFACE_WITH_KNOTS('name', ...)`) or a complex entity made of
 * `B_SPLINE_SURFACE(...)`, `..._WITH_KNOTS(...)` and optionally the rational part.
 *
 * @returns `base` + `knots` arguments concatenated (without the name), and the
 *   weights argument when the spline is rational.
 */
function splineArgs(
  resolver: StepResolver,
  entity: StepEntity,
  baseType: string,
  knotsType: string,
  rationalType: string,
): { flat: StepValue[]; weights: StepValue | null } {
  if (entity.typeNames.length === 1) {
    return { flat: entity.args[0].slice(1), weights: null };
  }
  if (!entity.typeNames.includes(baseType) || !entity.typeNames.includes(knotsType)) {
    throw new UnsupportedGeometryError(describeType(entity));
  }
  const flat = [...resolver.getTypedArgs(entity, baseType), ...resolver.getTypedArgs(entity, knotsType)];
  const weights = entity.typeNames.includes(rationalType) ? resolver.getTypedArgs(entity, rationalType)[0] : null;
  return { flat, weights };
}

function resolveBSplineSurface(resolver: StepResolver, entity: StepEntity): Surface {
  const { flat, weights } = splineArgs(resolver, entity, 'B_SPLINE_SURFACE', 'B_SPLINE_SURFACE_WITH_KNOTS', 'RATIONAL_B_SPLINE_SURFACE');
  // flat: uDegree, vDegree, controlPoints, form, uClosed, vClosed, selfIntersect,
  //       uMultiplicities, vMultiplicities, uKnots, vKnots, knotSpec
  const controlPoints: Vec3[][] = resolver.list(flat[2]).map((row) =>
    resolver.list(row).map((ref) => resolver.getCartesianPoint(resolver.ref(ref))),
  );
  return {
    kind: 'bspline_surface',
    uDegree: resolver.int(flat[0]),
    vDegree: resolver.int(flat[1]),
    controlPoints,
    weights: weights ? resolver.list(weights).map((row) => resolver.realList(row)) : undefined,
    uKnots: expandKnots(resolver.realList(flat[9]), resolver.intList(flat[7])),
    vKnots: expandKnots(resolver.realList(flat[10]), resolver.intList(flat[8])),
    uClosed: isTrue(flat[4]),
    vClosed: isTrue(flat[5]),
  };
}

function resolveBSplineCurve(resolver: StepResolver, entity: StepEntity): Curve {
  const { flat, weights } = splineArgs(resolver, entity, 'B_SPLINE_CURVE', 'B_SPLINE_CURVE_WITH_KNOTS', 'RATIONAL_B_SPLINE_CURVE');
  // flat: degree, controlPoints, form, closed, selfIntersect, multiplicities, knots, knotSpec
  return {
    kind: 'bspline_curve',
    degree: resolver.int(flat[0]),
    controlPoints: resolver.refList(flat[1]).map((ref) => resolver.getCartesianPoint(ref)),
    weights: weights ? resolver.realList(weights) : undefined,
    knots: expandKnots(resolver.realList(flat[6]), resolver.intList(flat[5])),
    closed: isTrue(flat[3]),
  };
}

function hasType(entity: StepEntity, name: string): boolean {
  return entity.typeNames.includes(name);
}

/**
 * Builds the surface of an ADVANCED_FACE.
 *
 * @throws UnsupportedGeometryError for an unknown surface type.
 */
function resolveSurface(resolver: StepResolver, surfaceId: number): Surface {
  const entity = resolver.get(surfaceId);

  if (hasType(entity, 'PLANE')) {
    const args = resolver.getTypedArgs(entity, 'PLANE');
    return { kind: 'plane', placement: resolver.getAxis2Placement3D(resolver.ref(args[1])) };
  }
  if (hasType(entity, 'CYLINDRICAL_SURFACE')) {
    const args = resolver.getTypedArgs(entity, 'CYLINDRICAL_SURFACE');
    return { kind: 'cylindrical', placement: resolver.getAxis2Placement3D(resolver.ref(args[1])), radius: resolver.real(args[2]) };
  }
  if (hasType(entity, 'CONICAL_SURFACE')) {
    const args = resolver.getTypedArgs(entity, 'CONICAL_SURFACE');
    return {
      kind: 'conical',
      placement: resolver.getAxis2Placement3D(resolver.ref(args[1])),
      radius: resolver.real(args[2]),
      semiAngle: resolver.real(args[3]),
    };
  }
  if (hasType(entity, 'SPHERICAL_SURFACE')) {
    const args = resolver.getTypedArgs(entity, 'SPHERICAL_SURFACE');
    return { kind: 'spherical', placement: resolver.getAxis2Placement3D(resolver.ref(args[1])), radius: resolver.real(args[2]) };
  }
  if (hasType(entity, 'TOROIDAL_SURFACE') && !hasType(entity, 'DEGENERATE_TOROIDAL_SURFACE')) {
    const args = resolver.getTypedArgs(entity, 'TOROIDAL_SURFACE');
    return {
      kind: 'toroidal',
      placement: resolver.getAxis2Placement3D(resolver.ref(args[1])),
      majorRadius: resolver.real(args[2]),
      minorRadius: resolver.real(args[3]),
    };
  }
  if (hasType(entity, 'SURFACE_OF_REVOLUTION')) {
    const args = resolver.getTypedArgs(entity, 'SURFACE_OF_REVOLUTION');
    // AXIS1_PLACEMENT(name, location, axis)
    const axis = resolver.getTypedArgs(resolver.get(resolver.ref(args[2])), 'AXIS1_PLACEMENT');
    return {
      kind: 'revolution',
      curve: resolveCurve(resolver, resolver.ref(args[1])),
      axisLocation: resolver.getCartesianPoint(resolver.ref(axis[1])),
      axisDirection: resolver.getDirection(resolver.ref(axis[2])),
    };
  }
  if (hasType(entity, 'SURFACE_OF_LINEAR_EXTRUSION')) {
    const args = resolver.getTypedArgs(entity, 'SURFACE_OF_LINEAR_EXTRUSION');
    return {
      kind: 'extrusion',
      curve: resolveCurve(resolver, resolver.ref(args[1])),
      direction: normalize(resolver.getVector(resolver.ref(args[2])).direction),
    };
  }
  if (hasType(entity, 'B_SPLINE_SURFACE_WITH_KNOTS')) return resolveBSplineSurface(resolver, entity);

  throw new UnsupportedGeometryError(describeType(entity));
}

/**
 * Builds a curve. Curves that merely wrap a 3D curve with surface
 * parameterisations (SURFACE_CURVE, SEAM_CURVE, INTERSECTION_CURVE) are
 * unwrapped: the 3D curve is all this engine needs.
 *
 * @throws UnsupportedGeometryError for an unknown curve type.
 */
function resolveCurve(resolver: StepResolver, curveId: number): Curve {
  const entity = resolver.get(curveId);

  if (hasType(entity, 'LINE')) {
    const args = resolver.getTypedArgs(entity, 'LINE');
    const vec = resolver.getVector(resolver.ref(args[2]));
    return {
      kind: 'line',
      point: resolver.getCartesianPoint(resolver.ref(args[1])),
      direction: vec.direction,
      magnitude: vec.magnitude,
    };
  }
  if (hasType(entity, 'CIRCLE')) {
    const args = resolver.getTypedArgs(entity, 'CIRCLE');
    return { kind: 'circle', placement: resolver.getAxis2Placement3D(resolver.ref(args[1])), radius: resolver.real(args[2]) };
  }
  if (hasType(entity, 'ELLIPSE')) {
    const args = resolver.getTypedArgs(entity, 'ELLIPSE');
    return {
      kind: 'ellipse',
      placement: resolver.getAxis2Placement3D(resolver.ref(args[1])),
      semiAxis1: resolver.real(args[2]),
      semiAxis2: resolver.real(args[3]),
    };
  }
  if (hasType(entity, 'HYPERBOLA')) {
    const args = resolver.getTypedArgs(entity, 'HYPERBOLA');
    return {
      kind: 'hyperbola',
      placement: resolver.getAxis2Placement3D(resolver.ref(args[1])),
      semiAxis: resolver.real(args[2]),
      semiImagAxis: resolver.real(args[3]),
    };
  }
  if (hasType(entity, 'PARABOLA')) {
    const args = resolver.getTypedArgs(entity, 'PARABOLA');
    return { kind: 'parabola', placement: resolver.getAxis2Placement3D(resolver.ref(args[1])), focalDist: resolver.real(args[2]) };
  }
  if (hasType(entity, 'B_SPLINE_CURVE_WITH_KNOTS')) return resolveBSplineCurve(resolver, entity);
  // A TRIMMED_CURVE as an edge geometry: the edge's own vertices already bound it, so the basis curve is enough.
  for (const wrapper of ['SEAM_CURVE', 'SURFACE_CURVE', 'INTERSECTION_CURVE', 'TRIMMED_CURVE']) {
    if (hasType(entity, wrapper)) {
      return resolveCurve(resolver, resolver.ref(resolver.getTypedArgs(entity, wrapper)[1]));
    }
  }

  throw new UnsupportedGeometryError(describeType(entity));
}

/** Two edge end points closer than this are the same vertex (model units). */
const VERTEX_TOLERANCE = 1e-5;

const samePoint = (a: Vec3, b: Vec3): boolean => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < VERTEX_TOLERANCE;

/** Point where an oriented edge is entered (`false`) or left (`true`). */
function traversalPoint(edge: OrientedEdge, leaving: boolean): Vec3 {
  return edge.orientation === leaving ? edge.endPoint : edge.startPoint;
}

/**
 * Makes the oriented edges of a loop chain head to tail.
 *
 * Some exporters write ORIENTED_EDGE flags that contradict the vertices of their
 * edges, so that the written order does not walk a closed path (the library has
 * such loops, which CAD kernels silently repair). The edges are then re-chained
 * by vertex coincidence, flipping each one as needed. A loop that already chains
 * is returned untouched, and so is one that cannot be repaired.
 */
function repairLoop(edges: OrientedEdge[]): OrientedEdge[] {
  const chained = edges.every((edge, i) => samePoint(traversalPoint(edge, true), traversalPoint(edges[(i + 1) % edges.length], false)));
  if (chained || edges.length < 2) return edges;
  const remaining = edges.slice(1);
  const result = [edges[0]];
  while (remaining.length > 0) {
    const tip = traversalPoint(result[result.length - 1], true);
    const next = remaining.findIndex((edge) => samePoint(edge.startPoint, tip) || samePoint(edge.endPoint, tip));
    if (next < 0) return edges;
    const [edge] = remaining.splice(next, 1);
    result.push(samePoint(traversalPoint(edge, false), tip) ? edge : { ...edge, orientation: !edge.orientation });
  }
  return samePoint(traversalPoint(result[result.length - 1], true), traversalPoint(result[0], false)) ? result : edges;
}

/** Geometry of one EDGE_CURVE, shared by the two faces that use it. */
interface EdgeGeometry {
  curve: Curve;
  startPoint: Vec3;
  endPoint: Vec3;
  sameSense: boolean;
}

/**
 * Resolves BREP faces from a parsed file, caching what faces share (edges).
 */
export class BrepReader {
  private readonly edgeCache = new Map<number, EdgeGeometry>();

  constructor(private readonly resolver: StepResolver) {}

  private edgeGeometry(edgeCurveId: number): EdgeGeometry {
    const cached = this.edgeCache.get(edgeCurveId);
    if (cached) return cached;
    const r = this.resolver;
    // EDGE_CURVE: name, edge_start, edge_end, edge_geometry, same_sense
    const args = r.getTypedArgs(r.get(edgeCurveId), 'EDGE_CURVE');
    const vertexPoint = (vertexId: number): Vec3 => {
      const vertex = r.get(vertexId);
      return r.getCartesianPoint(r.ref(r.getTypedArgs(vertex, 'VERTEX_POINT')[1]));
    };
    const geometry: EdgeGeometry = {
      curve: resolveCurve(r, r.ref(args[3])),
      startPoint: vertexPoint(r.ref(args[1])),
      endPoint: vertexPoint(r.ref(args[2])),
      sameSense: r.bool(args[4]),
    };
    this.edgeCache.set(edgeCurveId, geometry);
    return geometry;
  }

  /** Returns null for a VERTEX_LOOP (a single point: no area to trim). */
  private resolveLoop(loopId: number): EdgeLoop | null {
    const r = this.resolver;
    const loopEntity = r.get(loopId);
    if (!hasType(loopEntity, 'EDGE_LOOP')) return null;
    const edges: OrientedEdge[] = [];
    for (const orientedId of r.refList(r.getTypedArgs(loopEntity, 'EDGE_LOOP')[1])) {
      // ORIENTED_EDGE: name, *, *, edge_element, orientation
      const oArgs = r.getTypedArgs(r.get(orientedId), 'ORIENTED_EDGE');
      const geometry = this.edgeGeometry(r.ref(oArgs[3]));
      edges.push({
        curve: geometry.curve,
        startPoint: geometry.startPoint,
        endPoint: geometry.endPoint,
        orientation: r.bool(oArgs[4]),
        edgeSameSense: geometry.sameSense,
      });
    }
    return { edges: repairLoop(edges) };
  }

  /**
   * Builds one face.
   *
   * @param faceId Entity id of an ADVANCED_FACE (or FACE_SURFACE).
   * @param flip True inside a reversed void shell: the face sense is inverted.
   * @throws UnsupportedGeometryError when the surface or an edge curve is unsupported.
   * @throws Error when the face has no usable bound.
   */
  resolveFace(faceId: number, flip = false): BrepFace {
    const r = this.resolver;
    const entity = r.get(faceId);
    const typeName = hasType(entity, 'ADVANCED_FACE') ? 'ADVANCED_FACE' : 'FACE_SURFACE';
    // name, bounds, face_geometry, same_sense
    const args = r.getTypedArgs(entity, typeName);
    const surface = resolveSurface(r, r.ref(args[2]));

    let outerBound: EdgeLoop | null = null;
    const innerBounds: EdgeLoop[] = [];
    for (const boundId of r.refList(args[1])) {
      const boundEntity = r.get(boundId);
      const isOuter = hasType(boundEntity, 'FACE_OUTER_BOUND');
      const boundArgs = r.getTypedArgs(boundEntity, isOuter ? 'FACE_OUTER_BOUND' : 'FACE_BOUND');
      const loop = this.resolveLoop(r.ref(boundArgs[1]));
      if (!loop) {
        if (isOuter) throw new UnsupportedGeometryError('VERTEX_LOOP');
        continue;
      }
      if (!r.bool(boundArgs[2])) {
        // A reversed bound traverses its edges backwards.
        loop.edges = loop.edges.slice().reverse().map((edge) => ({ ...edge, orientation: !edge.orientation }));
      }
      if (isOuter) outerBound = loop;
      else innerBounds.push(loop);
    }
    if (!outerBound) {
      // Some exporters write FACE_BOUND only: the first one is the outer boundary.
      outerBound = innerBounds.shift() ?? null;
      if (!outerBound) throw new Error(`Face #${faceId} has no bounds`);
    }
    const sameSense = r.bool(args[3]);
    return { id: faceId, surface, outerBound, innerBounds, sameSense: flip ? !sameSense : sameSense };
  }
}

/** Solid-like entity types that contribute geometry. */
const SOLID_TYPES = ['MANIFOLD_SOLID_BREP', 'BREP_WITH_VOIDS', 'SHELL_BASED_SURFACE_MODEL'] as const;

/** True when the entity is a solid-like item this engine renders. */
export function isSolidEntity(entity: StepEntity): boolean {
  return SOLID_TYPES.some((type) => entity.typeNames.includes(type));
}

/** Reads a shell entity (closed, open or oriented) into face ids. */
function readShell(resolver: StepResolver, shellId: number, flipped: boolean): BrepShell | null {
  const entity = resolver.get(shellId);
  if (hasType(entity, 'ORIENTED_CLOSED_SHELL')) {
    // name, *, closed_shell_element, orientation
    const args = resolver.getTypedArgs(entity, 'ORIENTED_CLOSED_SHELL');
    return readShell(resolver, resolver.ref(args[2]), flipped !== !resolver.bool(args[3]));
  }
  const type = hasType(entity, 'CLOSED_SHELL') ? 'CLOSED_SHELL' : hasType(entity, 'OPEN_SHELL') ? 'OPEN_SHELL' : null;
  if (!type) return null;
  return { id: shellId, faceIds: resolver.refList(resolver.getTypedArgs(entity, type)[1]), flipped };
}

/**
 * Reads the shells of a solid entity.
 *
 * @param solidId Entity id of a MANIFOLD_SOLID_BREP, BREP_WITH_VOIDS or SHELL_BASED_SURFACE_MODEL.
 */
export function readSolid(resolver: StepResolver, solidId: number): BrepSolid {
  const entity = resolver.get(solidId);
  const shells: BrepShell[] = [];
  const add = (id: number, flipped: boolean): void => {
    const shell = readShell(resolver, id, flipped);
    if (shell) shells.push(shell);
  };

  if (hasType(entity, 'BREP_WITH_VOIDS')) {
    // name, outer, voids
    const args = resolver.getTypedArgs(entity, 'BREP_WITH_VOIDS');
    add(resolver.ref(args[1]), false);
    for (const voidId of resolver.refList(args[2])) add(voidId, false);
  } else if (hasType(entity, 'MANIFOLD_SOLID_BREP')) {
    add(resolver.ref(resolver.getTypedArgs(entity, 'MANIFOLD_SOLID_BREP')[1]), false);
  } else {
    for (const shellId of resolver.refList(resolver.getTypedArgs(entity, 'SHELL_BASED_SURFACE_MODEL')[1])) add(shellId, false);
  }
  return { id: solidId, shells };
}
