/**
 * Solid discovery and assembly placement.
 *
 * A STEP file is a product structure: product definitions own shape
 * representations (which list solids and placements), and
 * NEXT_ASSEMBLY_USAGE_OCCURRENCE entities place a component product inside an
 * assembly product through an ITEM_DEFINED_TRANSFORMATION. This module walks that
 * tree from the root products and returns every solid together with the matrix
 * that moves it into the root frame.
 *
 * It never fails: whenever the structure is missing or inconsistent it falls
 * back to identity placement, and solids not reachable from a root are still
 * returned, so the whole model is always rendered.
 */
import { StepResolver } from '../syntax/resolver';
import type { StepEntity } from '../syntax/types';
import { type Mat34, IDENTITY, invert, multiply, placementMatrix } from '../geometry/transform';
import { isSolidEntity } from './walker';

/** One occurrence of a solid in the final model. */
export interface SolidInstance {
  solidId: number;
  /** Placement into the root frame (`IDENTITY` for non-assembled files). */
  matrix: Mat34;
}

/** Guards against pathological or cyclic structures. */
const MAX_DEPTH = 32;
const MAX_INSTANCES = 20000;

const REPRESENTATION_TYPES = [
  'SHAPE_REPRESENTATION',
  'ADVANCED_BREP_SHAPE_REPRESENTATION',
  'MANIFOLD_SURFACE_SHAPE_REPRESENTATION',
  'FACETED_BREP_SHAPE_REPRESENTATION',
  'GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION',
  'NON_MANIFOLD_SURFACE_SHAPE_REPRESENTATION',
];

interface Component {
  /** Product definition of the component. */
  child: number;
  /** Component frame -> assembly frame. */
  matrix: Mat34;
}

/** Reference id stored in a STEP argument, or null. */
function refId(resolver: StepResolver, entity: StepEntity, type: string, index: number): number | null {
  const value = resolver.getTypedArgs(entity, type)[index];
  return value?.kind === 'ref' ? value.id : null;
}

/** Placement matrix of an AXIS2_PLACEMENT_3D entity id, or null when it is not one. */
function placementOf(resolver: StepResolver, id: number | null): Mat34 | null {
  const entity = id === null ? undefined : resolver.tryGet(id);
  if (!entity || !entity.typeNames.includes('AXIS2_PLACEMENT_3D')) return null;
  return placementMatrix(resolver.getAxis2Placement3D(entity.id));
}

/**
 * Finds every solid of the file with its placement.
 *
 * @param resolver Parsed file.
 * @returns Instances in discovery order; empty only when the file has no solid at all.
 */
export function collectSolidInstances(resolver: StepResolver): SolidInstance[] {
  const allSolids: number[] = [];
  for (const type of ['MANIFOLD_SOLID_BREP', 'BREP_WITH_VOIDS', 'SHELL_BASED_SURFACE_MODEL']) {
    for (const entity of resolver.findByType(type)) if (isSolidEntity(entity)) allSolids.push(entity.id);
  }
  if (allSolids.length === 0) return [];

  try {
    const instances = walkProductStructure(resolver);
    if (instances.length > 0) {
      // Solids that the product tree does not reach are still shown, unplaced.
      const reached = new Set(instances.map((instance) => instance.solidId));
      for (const id of allSolids) if (!reached.has(id)) instances.push({ solidId: id, matrix: IDENTITY });
      return instances;
    }
  } catch {
    // A malformed product structure must not hide the geometry.
  }
  return allSolids.map((solidId) => ({ solidId, matrix: IDENTITY }));
}

function walkProductStructure(resolver: StepResolver): SolidInstance[] {
  // representation id -> solids it lists directly
  const repSolids = new Map<number, number[]>();
  const repIds = new Set<number>();
  for (const type of REPRESENTATION_TYPES) {
    for (const rep of resolver.findByType(type)) {
      if (repIds.has(rep.id)) continue;
      repIds.add(rep.id);
      const items = resolver.getTypedArgs(rep, type)[1];
      const solids: number[] = [];
      if (items?.kind === 'list') {
        for (const item of items.items) {
          if (item.kind !== 'ref') continue;
          const target = resolver.tryGet(item.id);
          if (target && isSolidEntity(target)) solids.push(item.id);
        }
      }
      repSolids.set(rep.id, solids);
    }
  }

  // PRODUCT_DEFINITION_SHAPE id -> definition (product definition or NAUO)
  const shapeDefinition = new Map<number, number>();
  for (const pds of resolver.findByType('PRODUCT_DEFINITION_SHAPE')) {
    const definition = refId(resolver, pds, 'PRODUCT_DEFINITION_SHAPE', 2);
    if (definition !== null) shapeDefinition.set(pds.id, definition);
  }

  // product definition -> representations (SHAPE_DEFINITION_REPRESENTATION(pds, rep))
  const productReps = new Map<number, number[]>();
  for (const sdr of resolver.findByType('SHAPE_DEFINITION_REPRESENTATION')) {
    const pds = refId(resolver, sdr, 'SHAPE_DEFINITION_REPRESENTATION', 0);
    const rep = refId(resolver, sdr, 'SHAPE_DEFINITION_REPRESENTATION', 1);
    const definition = pds === null ? undefined : shapeDefinition.get(pds);
    if (definition === undefined || rep === null) continue;
    const target = resolver.tryGet(definition);
    if (target && target.typeNames.includes('PRODUCT_DEFINITION')) {
      const list = productReps.get(definition) ?? [];
      list.push(rep);
      productReps.set(definition, list);
    }
  }

  // Plain REPRESENTATION_RELATIONSHIPs (no transformation) tie a geometry
  // representation to the product representation: treat them as one.
  const linked = new Map<number, number[]>();
  const transforms = new Map<number, { rep1: number; rep2: number; item1: number | null; item2: number | null }>();
  for (const relation of resolver.findByType('REPRESENTATION_RELATIONSHIP')) {
    const args = resolver.getTypedArgs(relation, 'REPRESENTATION_RELATIONSHIP');
    const a = args[2], b = args[3];
    if (a?.kind !== 'ref' || b?.kind !== 'ref') continue;
    if (relation.typeNames.includes('REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION')) {
      const transformRef = resolver.getTypedArgs(relation, 'REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION')[0];
      const transform = transformRef?.kind === 'ref' ? resolver.tryGet(transformRef.id) : undefined;
      if (transform && transform.typeNames.includes('ITEM_DEFINED_TRANSFORMATION')) {
        // ITEM_DEFINED_TRANSFORMATION(name, description, item_1, item_2)
        transforms.set(relation.id, {
          rep1: a.id,
          rep2: b.id,
          item1: refId(resolver, transform, 'ITEM_DEFINED_TRANSFORMATION', 2),
          item2: refId(resolver, transform, 'ITEM_DEFINED_TRANSFORMATION', 3),
        });
      }
    } else {
      (linked.get(a.id) ?? linked.set(a.id, []).get(a.id)!).push(b.id);
      (linked.get(b.id) ?? linked.set(b.id, []).get(b.id)!).push(a.id);
    }
  }

  // NAUO id -> relation (via CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(relation, pds))
  const nauoRelation = new Map<number, number>();
  for (const cdsr of resolver.findByType('CONTEXT_DEPENDENT_SHAPE_REPRESENTATION')) {
    const relation = refId(resolver, cdsr, 'CONTEXT_DEPENDENT_SHAPE_REPRESENTATION', 0);
    const pds = refId(resolver, cdsr, 'CONTEXT_DEPENDENT_SHAPE_REPRESENTATION', 1);
    const definition = pds === null ? undefined : shapeDefinition.get(pds);
    if (relation !== null && definition !== undefined) nauoRelation.set(definition, relation);
  }

  const repsOf = (productDefinition: number): Set<number> => {
    const reps = new Set<number>();
    for (const rep of productReps.get(productDefinition) ?? []) {
      reps.add(rep);
      for (const other of linked.get(rep) ?? []) reps.add(other);
    }
    return reps;
  };

  // assembly product definition -> components
  const components = new Map<number, Component[]>();
  const children = new Set<number>();
  for (const nauo of resolver.findByType('NEXT_ASSEMBLY_USAGE_OCCURRENCE')) {
    // (id, name, description, relating_product_definition, related_product_definition, reference_designator)
    const parent = refId(resolver, nauo, 'NEXT_ASSEMBLY_USAGE_OCCURRENCE', 3);
    const child = refId(resolver, nauo, 'NEXT_ASSEMBLY_USAGE_OCCURRENCE', 4);
    if (parent === null || child === null) continue;
    children.add(child);

    let matrix: Mat34 = IDENTITY;
    const relationId = nauoRelation.get(nauo.id);
    const transform = relationId === undefined ? undefined : transforms.get(relationId);
    if (transform) {
      const m1 = placementOf(resolver, transform.item1);
      const m2 = placementOf(resolver, transform.item2);
      if (m1 && m2) {
        // The transformation moves item_1 (in rep_1) onto item_2 (in rep_2). Which
        // representation belongs to the component tells which way to apply it.
        const childReps = repsOf(child);
        const rep1IsComponent = childReps.has(transform.rep1) || (!childReps.has(transform.rep2) && repsOf(parent).has(transform.rep2));
        matrix = rep1IsComponent ? multiply(m2, invert(m1)) : multiply(m1, invert(m2));
      }
    }
    const list = components.get(parent) ?? [];
    list.push({ child, matrix });
    components.set(parent, list);
  }

  const roots: number[] = [];
  for (const productDefinition of productReps.keys()) if (!children.has(productDefinition)) roots.push(productDefinition);
  if (roots.length === 0) return [];

  const instances: SolidInstance[] = [];
  const visit = (productDefinition: number, matrix: Mat34, depth: number, stack: Set<number>): void => {
    if (depth > MAX_DEPTH || instances.length >= MAX_INSTANCES || stack.has(productDefinition)) return;
    stack.add(productDefinition);
    for (const rep of repsOf(productDefinition)) {
      for (const solidId of repSolids.get(rep) ?? []) instances.push({ solidId, matrix });
    }
    for (const component of components.get(productDefinition) ?? []) {
      visit(component.child, multiply(matrix, component.matrix), depth + 1, stack);
    }
    stack.delete(productDefinition);
  };
  for (const root of roots) visit(root, IDENTITY, 0, new Set());

  // An instance list that repeats the same solid with the same matrix is a structure bug: de-duplicate.
  const seen = new Set<string>();
  return instances.filter((instance) => {
    const key = `${instance.solidId}:${instance.matrix.map((n) => n.toFixed(6)).join(',')}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
