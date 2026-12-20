import type { StepFile, StepEntity, StepValue } from './types';
import type { Vec3, Axis2Placement3D } from '../geometry/types';
import { normalize, cross } from '../geometry/math';

export class StepResolver {
  constructor(public readonly file: StepFile) {}

  get(id: number): StepEntity {
    const e = this.file.entities.get(id);
    if (!e) throw new Error(`Entity #${id} not found`);
    return e;
  }

  /** Get the args for a specific type on an entity (handles complex multi-type entities) */
  getTypedArgs(entity: StepEntity, typeName: string): StepValue[] {
    const idx = entity.typeNames.indexOf(typeName);
    if (idx >= 0) return entity.args[idx];
    // If entity has one type, just return its args
    if (entity.typeNames.length === 1) return entity.args[0];
    throw new Error(`Entity #${entity.id} does not have type ${typeName}, has: ${entity.typeNames.join(', ')}`);
  }

  /** Check if an entity has a given type */
  hasType(entity: StepEntity, typeName: string): boolean {
    return entity.typeNames.includes(typeName);
  }

  /** Get the primary type name (first one, or specific one for complex entities) */
  primaryType(entity: StepEntity): string {
    return entity.typeNames[0];
  }

  private typeIndex: Map<string, StepEntity[]> | null = null;

  /**
   * All entities that have the given type (also as part of a complex entity).
   *
   * The index is built once on first use: scanning every entity per lookup was
   * quadratic on files with hundreds of thousands of entities.
   */
  findByType(typeName: string): StepEntity[] {
    if (!this.typeIndex) {
      this.typeIndex = new Map();
      for (const entity of this.file.entities.values()) {
        for (const name of entity.typeNames) {
          const list = this.typeIndex.get(name);
          if (list) list.push(entity);
          else this.typeIndex.set(name, [entity]);
        }
      }
    }
    return this.typeIndex.get(typeName) ?? [];
  }

  /** Entity by id, or undefined (the throwing variant is `get`). */
  tryGet(id: number): StepEntity | undefined {
    return this.file.entities.get(id);
  }

  // Value extraction helpers
  ref(val: StepValue): number {
    if (val.kind !== 'ref') throw new Error(`Expected ref, got ${val.kind}`);
    return val.id;
  }

  refOrNull(val: StepValue): number | null {
    if (val.kind === 'omitted') return null;
    if (val.kind !== 'ref') throw new Error(`Expected ref or omitted, got ${val.kind}`);
    return val.id;
  }

  real(val: StepValue): number {
    if (val.kind === 'real') return val.value;
    if (val.kind === 'integer') return val.value;
    throw new Error(`Expected real, got ${val.kind}`);
  }

  int(val: StepValue): number {
    if (val.kind === 'integer') return val.value;
    if (val.kind === 'real') return Math.round(val.value);
    throw new Error(`Expected integer, got ${val.kind}`);
  }

  str(val: StepValue): string {
    if (val.kind === 'string') return val.value;
    throw new Error(`Expected string, got ${val.kind}`);
  }

  enumVal(val: StepValue): string {
    if (val.kind === 'enum') return val.value;
    throw new Error(`Expected enum, got ${val.kind}`);
  }

  bool(val: StepValue): boolean {
    if (val.kind === 'enum') return val.value === 'T' || val.value === 'TRUE';
    throw new Error(`Expected enum/bool, got ${val.kind}`);
  }

  list(val: StepValue): StepValue[] {
    if (val.kind === 'list') return val.items;
    throw new Error(`Expected list, got ${val.kind}`);
  }

  refList(val: StepValue): number[] {
    return this.list(val).map(v => this.ref(v));
  }

  intList(val: StepValue): number[] {
    return this.list(val).map(v => this.int(v));
  }

  realList(val: StepValue): number[] {
    return this.list(val).map(v => this.real(v));
  }

  // Geometric entity helpers
  getCartesianPoint(id: number): Vec3 {
    const e = this.get(id);
    const args = this.getTypedArgs(e, 'CARTESIAN_POINT');
    const coords = this.list(args[1]);
    return [this.real(coords[0]), this.real(coords[1]), this.real(coords[2])];
  }

  getDirection(id: number): Vec3 {
    const e = this.get(id);
    const args = this.getTypedArgs(e, 'DIRECTION');
    const coords = this.list(args[1]);
    return normalize([this.real(coords[0]), this.real(coords[1]), this.real(coords[2])]);
  }

  getAxis2Placement3D(id: number): Axis2Placement3D {
    const e = this.get(id);
    const args = this.getTypedArgs(e, 'AXIS2_PLACEMENT_3D');
    // args: name, location, axis (Z), ref_direction (X)
    const location = this.getCartesianPoint(this.ref(args[1]));

    // axis and ref_direction can be omitted
    let axis: Vec3 = [0, 0, 1];
    let refDir: Vec3 = [1, 0, 0];

    if (args.length > 2 && args[2].kind === 'ref') {
      axis = this.getDirection(this.ref(args[2]));
    }
    if (args.length > 3 && args[3].kind === 'ref') {
      refDir = this.getDirection(this.ref(args[3]));
    }

    return { location, axis, refDir };
  }

  getVector(id: number): { direction: Vec3; magnitude: number } {
    const e = this.get(id);
    const args = this.getTypedArgs(e, 'VECTOR');
    const direction = this.getDirection(this.ref(args[1]));
    const magnitude = this.real(args[2]);
    return { direction, magnitude };
  }
}
