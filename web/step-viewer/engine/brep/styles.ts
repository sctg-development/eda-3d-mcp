/**
 * Colours and opacity of faces.
 *
 * STEP stores presentation separately from geometry: a STYLED_ITEM points at the
 * geometric item it paints and at a PRESENTATION_STYLE_ASSIGNMENT, which leads
 * through
 *
 *   SURFACE_STYLE_USAGE -> SURFACE_SIDE_STYLE -> SURFACE_STYLE_FILL_AREA
 *     -> FILL_AREA_STYLE -> FILL_AREA_STYLE_COLOUR -> COLOUR_RGB
 *
 * (or SURFACE_STYLE_RENDERING[_WITH_PROPERTIES], which also carries
 * SURFACE_STYLE_TRANSPARENT). KiCad models paint every face individually and
 * paint whole solids through STYLED_ITEM, with OVER_RIDING_STYLED_ITEM for
 * faces that differ from their solid.
 */
import { StepResolver } from '../syntax/resolver';
import type { StepEntity, StepValue } from '../syntax/types';

/** Colour as written in the file (0..1 per channel) and opacity (1 = opaque). */
export interface FaceStyle {
  color: [number, number, number];
  opacity: number;
}

/** Used when nothing in the file paints a face. */
export const DEFAULT_STYLE: FaceStyle = { color: [0.792, 0.82, 0.933], opacity: 1 };

/** Named colours of DRAUGHTING_PRE_DEFINED_COLOUR. */
const PREDEFINED_COLOURS: Readonly<Record<string, [number, number, number]>> = {
  red: [1, 0, 0], green: [0, 1, 0], blue: [0, 0, 1], yellow: [1, 1, 0],
  black: [0, 0, 0], white: [1, 1, 1], cyan: [0, 1, 1], magenta: [1, 0, 1],
};

/**
 * Index of the styled items of a file.
 *
 * Built once in a single pass over the STYLED_ITEM entities, so looking up the
 * style of a face afterwards is O(1).
 */
export class StyleTable {
  private readonly direct = new Map<number, FaceStyle>();
  private readonly overrides = new Map<number, FaceStyle>();
  private readonly assignmentCache = new Map<number, FaceStyle | null>();

  constructor(private readonly resolver: StepResolver) {
    // STYLED_ITEM(name, styles, item); OVER_RIDING_STYLED_ITEM adds the overridden item.
    for (const [type, target] of [
      ['STYLED_ITEM', this.direct],
      ['OVER_RIDING_STYLED_ITEM', this.overrides],
    ] as const) {
      for (const entity of resolver.findByType(type)) {
        // OVER_RIDING_STYLED_ITEM is a subtype and also lists STYLED_ITEM in a complex entity: only the exact type counts here.
        if (type === 'STYLED_ITEM' && entity.typeNames.includes('OVER_RIDING_STYLED_ITEM')) continue;
        const style = this.styleOfItem(entity, type);
        if (!style) continue;
        const args = resolver.getTypedArgs(entity, type);
        const item = args[2];
        if (item?.kind === 'ref') target.set(item.id, style);
      }
    }
  }

  /** First usable surface style among the assignments of a styled item. */
  private styleOfItem(entity: StepEntity, type: string): FaceStyle | null {
    const r = this.resolver;
    const args = r.getTypedArgs(entity, type);
    if (args[1]?.kind !== 'list') return null;
    for (const assignment of args[1].items) {
      if (assignment.kind !== 'ref') continue;
      const style = this.styleOfAssignment(assignment.id);
      if (style) return style;
    }
    return null;
  }

  private styleOfAssignment(assignmentId: number): FaceStyle | null {
    const cached = this.assignmentCache.get(assignmentId);
    if (cached !== undefined) return cached;
    let result: FaceStyle | null = null;
    const assignment = this.resolver.tryGet(assignmentId);
    if (assignment && assignment.typeNames.includes('PRESENTATION_STYLE_ASSIGNMENT')) {
      const styles = this.resolver.getTypedArgs(assignment, 'PRESENTATION_STYLE_ASSIGNMENT')[0];
      if (styles?.kind === 'list') {
        for (const style of styles.items) {
          if (style.kind !== 'ref') continue;
          const usage = this.resolver.tryGet(style.id);
          // CURVE_STYLE and POINT_STYLE paint edges and points: not faces.
          if (usage?.typeNames.includes('SURFACE_STYLE_USAGE')) {
            result = this.styleOfSurfaceUsage(usage);
            if (result) break;
          }
        }
      }
    }
    this.assignmentCache.set(assignmentId, result);
    return result;
  }

  private styleOfSurfaceUsage(usage: StepEntity): FaceStyle | null {
    const r = this.resolver;
    // SURFACE_STYLE_USAGE(side, style)
    const sideRef = r.getTypedArgs(usage, 'SURFACE_STYLE_USAGE')[1];
    const side = sideRef?.kind === 'ref' ? r.tryGet(sideRef.id) : undefined;
    if (!side || !side.typeNames.includes('SURFACE_SIDE_STYLE')) return null;
    // SURFACE_SIDE_STYLE(name, styles)
    const styles = r.getTypedArgs(side, 'SURFACE_SIDE_STYLE')[1];
    if (styles?.kind !== 'list') return null;

    let color: [number, number, number] | null = null;
    let renderingColor: [number, number, number] | null = null;
    let opacity = 1;
    for (const item of styles.items) {
      if (item.kind !== 'ref') continue;
      const entity = r.tryGet(item.id);
      if (!entity) continue;
      if (entity.typeNames.includes('SURFACE_STYLE_FILL_AREA')) {
        color ??= this.colorOfFillArea(entity);
      } else if (entity.typeNames.includes('SURFACE_STYLE_RENDERING_WITH_PROPERTIES')) {
        // (shading_method, surface_colour, properties)
        const args = r.getTypedArgs(entity, 'SURFACE_STYLE_RENDERING_WITH_PROPERTIES');
        renderingColor ??= this.colorOfRef(args[1]);
        opacity = Math.min(opacity, this.opacityOfProperties(args[2]));
      } else if (entity.typeNames.includes('SURFACE_STYLE_RENDERING')) {
        renderingColor ??= this.colorOfRef(r.getTypedArgs(entity, 'SURFACE_STYLE_RENDERING')[1]);
      }
    }
    const resolved = color ?? renderingColor;
    return resolved ? { color: resolved, opacity } : null;
  }

  private colorOfFillArea(fill: StepEntity): [number, number, number] | null {
    const r = this.resolver;
    // SURFACE_STYLE_FILL_AREA(fill_area_style)
    const fillStyleRef = r.getTypedArgs(fill, 'SURFACE_STYLE_FILL_AREA')[0];
    const fillStyle = fillStyleRef?.kind === 'ref' ? r.tryGet(fillStyleRef.id) : undefined;
    if (!fillStyle || !fillStyle.typeNames.includes('FILL_AREA_STYLE')) return null;
    // FILL_AREA_STYLE(name, fill_styles)
    const fills = r.getTypedArgs(fillStyle, 'FILL_AREA_STYLE')[1];
    if (fills?.kind !== 'list') return null;
    for (const item of fills.items) {
      if (item.kind !== 'ref') continue;
      const entity = r.tryGet(item.id);
      if (entity?.typeNames.includes('FILL_AREA_STYLE_COLOUR')) {
        // FILL_AREA_STYLE_COLOUR(name, fill_colour)
        const color = this.colorOfRef(r.getTypedArgs(entity, 'FILL_AREA_STYLE_COLOUR')[1]);
        if (color) return color;
      }
    }
    return null;
  }

  private colorOfRef(value: StepValue | undefined): [number, number, number] | null {
    if (value?.kind !== 'ref') return null;
    const r = this.resolver;
    const entity = r.tryGet(value.id);
    if (!entity) return null;
    if (entity.typeNames.includes('COLOUR_RGB')) {
      // COLOUR_RGB(name, red, green, blue)
      const args = r.getTypedArgs(entity, 'COLOUR_RGB');
      try {
        return [r.real(args[1]), r.real(args[2]), r.real(args[3])];
      } catch {
        return null;
      }
    }
    const named = entity.typeNames.find((name) => name === 'DRAUGHTING_PRE_DEFINED_COLOUR' || name === 'PRE_DEFINED_COLOUR');
    if (named) {
      const nameArg = r.getTypedArgs(entity, named)[0];
      if (nameArg?.kind === 'string') return PREDEFINED_COLOURS[nameArg.value.toLowerCase()] ?? null;
    }
    return null;
  }

  /** Lowest opacity among the SURFACE_STYLE_TRANSPARENT properties of a rendering style. */
  private opacityOfProperties(value: StepValue | undefined): number {
    if (value?.kind !== 'list') return 1;
    let opacity = 1;
    for (const item of value.items) {
      if (item.kind !== 'ref') continue;
      const entity = this.resolver.tryGet(item.id);
      if (entity?.typeNames.includes('SURFACE_STYLE_TRANSPARENT')) {
        const transparency = this.resolver.getTypedArgs(entity, 'SURFACE_STYLE_TRANSPARENT')[0];
        if (transparency?.kind === 'real' || transparency?.kind === 'integer') {
          opacity = Math.min(opacity, 1 - Math.min(Math.max(transparency.value, 0), 1));
        }
      }
    }
    return opacity;
  }

  /**
   * Style of a face.
   *
   * Precedence: override on the face > styled item on the face > styled item on
   * its shell > styled item on its solid > `DEFAULT_STYLE`.
   *
   * @param faceId ADVANCED_FACE id.
   * @param shellId Id of the shell containing the face.
   * @param solidId Id of the solid containing the shell.
   */
  styleOf(faceId: number, shellId: number, solidId: number): FaceStyle {
    return (
      this.overrides.get(faceId) ??
      this.direct.get(faceId) ??
      this.overrides.get(shellId) ??
      this.direct.get(shellId) ??
      this.overrides.get(solidId) ??
      this.direct.get(solidId) ??
      DEFAULT_STYLE
    );
  }

  /** Number of styled items that resolved to a style (diagnostics and tests). */
  get size(): number {
    return this.direct.size + this.overrides.size;
  }
}
