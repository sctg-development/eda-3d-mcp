/**
 * Minimal STEP writer for the engine tests.
 *
 * Real KiCad files are large and cannot be edited to exercise one feature, so
 * the tests assemble tiny solids entity by entity. Only what the engine reads is
 * written: no header metadata, no units, no uncertainty contexts.
 */
export type V3 = [number, number, number];

/** Formats a number as a STEP real (always with a decimal point). */
function real(n: number): string {
  const text = String(n);
  return /[.eE]/.test(text) ? text : `${text}.`;
}

/** Builds a STEP file one entity at a time; every `add*` returns the new entity id. */
export class StepBuilder {
  private readonly rows: string[] = [];

  /** Appends an entity body (`TYPE(args)`) and returns its id. */
  add(body: string): number {
    this.rows.push(`#${this.rows.length + 1}=${body};`);
    return this.rows.length;
  }

  point(p: V3): number {
    return this.add(`CARTESIAN_POINT('',(${p.map(real).join(",")}))`);
  }

  direction(d: V3): number {
    return this.add(`DIRECTION('',(${d.map(real).join(",")}))`);
  }

  /** AXIS2_PLACEMENT_3D with the given origin, z axis and x reference direction. */
  placement(origin: V3, axis: V3 = [0, 0, 1], ref: V3 = [1, 0, 0]): number {
    return this.add(`AXIS2_PLACEMENT_3D('',#${this.point(origin)},#${this.direction(axis)},#${this.direction(ref)})`);
  }

  vertex(p: V3): number {
    return this.add(`VERTEX_POINT('',#${this.point(p)})`);
  }

  line(origin: V3, direction: V3): number {
    const length = Math.hypot(...direction);
    const unit = direction.map((c) => c / length) as V3;
    return this.add(`LINE('',#${this.point(origin)},#${this.add(`VECTOR('',#${this.direction(unit)},${real(length)})`)})`);
  }

  circle(placement: number, radius: number): number {
    return this.add(`CIRCLE('',#${placement},${real(radius)})`);
  }

  edge(start: number, end: number, curve: number): number {
    return this.add(`EDGE_CURVE('',#${start},#${end},#${curve},.T.)`);
  }

  /** FACE_OUTER_BOUND around oriented edges, given as `[edge, forward]`. */
  bound(edges: readonly (readonly [number, boolean])[], inner = false): number {
    const oriented = edges.map(([edge, forward]) => `#${this.add(`ORIENTED_EDGE('',*,*,#${edge},${forward ? ".T." : ".F."})`)}`);
    const loop = this.add(`EDGE_LOOP('',(${oriented.join(",")}))`);
    return this.add(`${inner ? "FACE_BOUND" : "FACE_OUTER_BOUND"}('',#${loop},.T.)`);
  }

  /** Straight-edged loop through the points, in order. */
  polygonBound(points: readonly V3[]): number {
    const vertices = points.map((p) => this.vertex(p));
    const edges = points.map((p, i) => {
      const next = points[(i + 1) % points.length];
      return [this.edge(vertices[i], vertices[(i + 1) % points.length], this.line(p, [next[0] - p[0], next[1] - p[1], next[2] - p[2]])), true] as const;
    });
    return this.bound(edges);
  }

  plane(origin: V3, normal: V3, ref: V3): number {
    return this.add(`PLANE('',#${this.placement(origin, normal, ref)})`);
  }

  face(surface: number, bounds: readonly number[], sameSense = true): number {
    return this.add(`ADVANCED_FACE('',(${bounds.map((b) => `#${b}`).join(",")}),#${surface},${sameSense ? ".T." : ".F."})`);
  }

  /** Planar face through the points; its normal follows the right-hand rule on their order. */
  polygonFace(points: readonly V3[]): number {
    let nx = 0, ny = 0, nz = 0;
    points.forEach((p, i) => {
      const q = points[(i + 1) % points.length];
      nx += (p[1] - q[1]) * (p[2] + q[2]);
      ny += (p[2] - q[2]) * (p[0] + q[0]);
      nz += (p[0] - q[0]) * (p[1] + q[1]);
    });
    const length = Math.hypot(nx, ny, nz);
    const normal: V3 = [nx / length, ny / length, nz / length];
    const ref: V3 = [points[1][0] - points[0][0], points[1][1] - points[0][1], points[1][2] - points[0][2]];
    return this.face(this.plane(points[0], normal, ref), [this.polygonBound(points)]);
  }

  /** Six outward-facing planar faces of an axis-aligned box (reversed when `inside` is set). */
  boxFaces(min: V3, max: V3, inside = false): number[] {
    const [x0, y0, z0] = min;
    const [x1, y1, z1] = max;
    const loops: V3[][] = [
      [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]],
      [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
      [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],
      [[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]],
      [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]],
      [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]],
    ];
    return loops.map((points) => this.polygonFace(inside ? [...points].reverse() : points));
  }

  /** MANIFOLD_SOLID_BREP over a closed shell of the faces; returns the solid id. */
  solid(faces: readonly number[], name = ""): number {
    const shell = this.add(`CLOSED_SHELL('',(${faces.map((f) => `#${f}`).join(",")}))`);
    return this.add(`MANIFOLD_SOLID_BREP('${name}',#${shell})`);
  }

  /** Axis-aligned box solid; returns `{ solid, faces }`. */
  box(min: V3, max: V3, inside = false): { solid: number; faces: number[] } {
    const faces = this.boxFaces(min, max, inside);
    return { solid: this.solid(faces), faces };
  }

  /**
   * Paints a face or solid through the full presentation chain.
   *
   * @param item Entity painted (ADVANCED_FACE, CLOSED_SHELL or MANIFOLD_SOLID_BREP).
   * @param rgb Colour, 0..1 per channel.
   * @param options `overrideOf`: write an OVER_RIDING_STYLED_ITEM replacing that
   *   STYLED_ITEM; `transparency`: SURFACE_STYLE_TRANSPARENT through a rendering style.
   * @returns Id of the styled item.
   */
  paint(item: number, rgb: V3, options: { overrideOf?: number; transparency?: number } = {}): number {
    const colour = this.add(`COLOUR_RGB('',${rgb.map(real).join(",")})`);
    let style: number;
    if (options.transparency === undefined) {
      const fillColour = this.add(`FILL_AREA_STYLE_COLOUR('',#${colour})`);
      const fillStyle = this.add(`FILL_AREA_STYLE('',(#${fillColour}))`);
      style = this.add(`SURFACE_STYLE_FILL_AREA(#${fillStyle})`);
    } else {
      const transparent = this.add(`SURFACE_STYLE_TRANSPARENT(${real(options.transparency)})`);
      style = this.add(`SURFACE_STYLE_RENDERING_WITH_PROPERTIES(.NORMAL_SHADING.,#${colour},(#${transparent}))`);
    }
    const side = this.add(`SURFACE_SIDE_STYLE('',(#${style}))`);
    const usage = this.add(`SURFACE_STYLE_USAGE(.BOTH.,#${side})`);
    const assignment = this.add(`PRESENTATION_STYLE_ASSIGNMENT((#${usage}))`);
    return options.overrideOf === undefined
      ? this.add(`STYLED_ITEM('',(#${assignment}),#${item})`)
      : this.add(`OVER_RIDING_STYLED_ITEM('',(#${assignment}),#${item},#${options.overrideOf})`);
  }

  /** The complete file text. */
  toString(): string {
    return `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.step','',(''),(''),'','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\n${this.rows.join("\n")}\nENDSEC;\nEND-ISO-10303-21;\n`;
  }
}

/**
 * Adds a solid of revolution about the z axis: a lateral face on `lateral`
 * closed by two planar discs. Both circles are full turns that start on the x
 * axis; `seam` is the meridian curve joining them.
 *
 * @param lateral Surface entity of the side (cone, sphere, revolution...).
 * @param bottom `[z, radius]` of the lower circle.
 * @param top `[z, radius]` of the upper circle.
 * @param seam Curve entity running from the bottom to the top circle.
 */
export function lathe(b: StepBuilder, lateral: number, bottom: [number, number], top: [number, number], seam: number): number {
  const vb = b.vertex([bottom[1], 0, bottom[0]]);
  const vt = b.vertex([top[1], 0, top[0]]);
  const cb = b.edge(vb, vb, b.circle(b.placement([0, 0, bottom[0]]), bottom[1]));
  const ct = b.edge(vt, vt, b.circle(b.placement([0, 0, top[0]]), top[1]));
  const meridian = b.edge(vb, vt, seam);
  const side = b.face(lateral, [b.bound([[cb, true], [meridian, true], [ct, false], [meridian, false]])]);
  // Discs: the plane normal points out of the solid and the circle is clockwise seen from it, hence the reversed edge on the top.
  const bottomDisc = b.face(b.plane([0, 0, bottom[0]], [0, 0, -1], [1, 0, 0]), [b.bound([[cb, false]])]);
  const topDisc = b.face(b.plane([0, 0, top[0]], [0, 0, 1], [1, 0, 0]), [b.bound([[ct, true]])]);
  return b.solid([side, bottomDisc, topDisc]);
}
