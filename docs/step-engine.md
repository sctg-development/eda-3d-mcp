# STEP engine

`web/step-viewer/engine/` turns the text of a STEP file into coloured triangle meshes. It is
pure TypeScript with no DOM, Node, Workers or `three` dependency: it runs in a
Web Worker (the viewer), in Vitest and in the survey script. The only Node code
is in `scripts/step-survey.ts`.

The engine was derived from the `step-viewer` proof of concept and extended for
the whole KiCad library (7258 files): colours, assemblies, all surface and curve
kinds found in the library, and a robustness contract.

## Public API

```ts
import { parseStep, transferablesOf } from "web/step-viewer/engine";
const model = parseStep(text);                 // StepModel
worker.postMessage(model, transferablesOf(model));
```

| Type | Content |
|---|---|
| `StepMesh` | `positions`, `normals` (`Float32Array`), `indices` (`Uint32Array`), `color` `[r,g,b]` 0..1 as written in the file, `opacity` 0..1 |
| `StepModel` | `meshes` (one per distinct colour and opacity) and `stats` |
| `StepStats` | `faces`, `tessellated`, `skipped`, `unsupported` (entity type → count), `solids` (instances), `triangles`, `parseMs`, `tessellateMs`, `bbox` (null if empty) |

`parseStep` throws a readable `Error` only when the text is not STEP or holds no
solid. For any file with at least one solid it returns a model: faces that cannot
be tessellated are skipped and counted in `stats.unsupported`.
`TESSELLATION_FAILED` is the cause for a supported surface whose boundary could
not be triangulated; `UNREADABLE_SOLID` and `TIME_BUDGET` are described below.

`parseStep` is synchronous and CPU-bound (up to a few seconds on the largest
files): call it from a Worker. `analyseSolids(text)` and `meshHealth(model)`
(`diagnostics.ts`) are diagnostics for tests and the survey, not viewer API.

## Pipeline

```
text ─ syntax/lexer ─ syntax/parser ─ StepResolver ─┬─ brep/assembly  (solids + placement matrices)
                                                    ├─ brep/styles    (StyleTable: face → colour, opacity)
                                                    └─ brep/walker    (faces → BrepFace: surface, loops, edges)
BrepFace ─ geometry/tessellate ─ TessellatedFace (cached per solid) ─ merge per (colour, opacity) ─ StepMesh
```

* `syntax/` tokenises with `charCodeAt` (no regexes in the hot loop), parses
  entities (including complex `( A() B() )` entities) and indexes them by type.
  A malformed entity is counted in `parseErrors` and skipped.
* `brep/walker.ts` reads topology: `MANIFOLD_SOLID_BREP`, `BREP_WITH_VOIDS`
  (outer shell plus void shells), `SHELL_BASED_SURFACE_MODEL`, closed/open and
  oriented shells, face bounds, edge loops, `VERTEX_LOOP`, and unwraps
  `SURFACE_CURVE`, `SEAM_CURVE` and `INTERSECTION_CURVE` to their 3D curve.
* `geometry/` evaluates surfaces and curves and triangulates faces.

## Colours

`StyleTable` is built once from the `STYLED_ITEM` and `OVER_RIDING_STYLED_ITEM`
entities. The chain followed from each one is

```
STYLED_ITEM ─ PRESENTATION_STYLE_ASSIGNMENT ─ SURFACE_STYLE_USAGE ─ SURFACE_SIDE_STYLE
   ─ SURFACE_STYLE_FILL_AREA ─ FILL_AREA_STYLE ─ FILL_AREA_STYLE_COLOUR ─ COLOUR_RGB
   └ or SURFACE_STYLE_RENDERING[_WITH_PROPERTIES] (colour + SURFACE_STYLE_TRANSPARENT)
```

`DRAUGHTING_PRE_DEFINED_COLOUR` (red, green, ...) is also understood. `CURVE_STYLE`
and `POINT_STYLE` assignments are ignored (they paint edges, not faces).
Opacity is `1 - transparency` (lowest value if several).

Precedence, highest first: override on the face (`OVER_RIDING_STYLED_ITEM`) >
styled item on the face > override/styled item on the shell > override/styled
item on the solid > default colour (`0.792, 0.82, 0.933`).

Colours are returned exactly as written (no sRGB conversion): the viewer decides
how to interpret them. Faces are merged per `(colour, opacity)`, so a model has a
handful of meshes whatever its face count; a viewer renders `opacity < 1` meshes
as transparent.

## Assemblies

`brep/assembly.ts` walks the product structure from the root products
(`SHAPE_DEFINITION_REPRESENTATION` → representation → its solids), following
`NEXT_ASSEMBLY_USAGE_OCCURRENCE` and the
`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION` / `REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION` /
`ITEM_DEFINED_TRANSFORMATION` that places each component. With frames `F1`
(operand 1, in the component) and `F2` (operand 2, in the assembly) the matrix is
`F2·F1⁻¹` when the relationship's first representation is the component, else
`F1·F2⁻¹`. Matrices compose down the tree. Each instance is a `SolidInstance`;
a solid used several times is tessellated once and transformed per instance
(mirroring placements flip the winding). Guards: depth 32, 20 000 instances.

It never fails: a missing or inconsistent structure falls back to identity
placement, and solids not reached from any root are still shown, unplaced.

## Geometry coverage

| Kind | Entities | Notes |
|---|---|---|
| Surfaces | `PLANE`, `CYLINDRICAL_SURFACE`, `CONICAL_SURFACE`, `SPHERICAL_SURFACE`, `TOROIDAL_SURFACE`, `SURFACE_OF_REVOLUTION`, `SURFACE_OF_LINEAR_EXTRUSION`, `B_SPLINE_SURFACE_WITH_KNOTS`, rational (complex entity) | closed splines are periodic |
| Curves | `LINE`, `CIRCLE`, `ELLIPSE`, `HYPERBOLA`, `PARABOLA`, `B_SPLINE_CURVE_WITH_KNOTS` (and rational), `SURFACE_CURVE`, `SEAM_CURVE`, `INTERSECTION_CURVE` | `TRIMMED_CURVE` is read through its basis curve when used as an edge |
| Topology | `ADVANCED_FACE`, `FACE_BOUND`/`FACE_OUTER_BOUND`, `EDGE_LOOP`, `VERTEX_LOOP`, `ORIENTED_EDGE`, `EDGE_CURVE`, shells | a loop of the face that encloses more area than the labelled outer one is treated as the outer boundary |

Tessellation of a face:

1. Edges are sampled (lines: one segment; circles and ellipses 48 segments per
   turn; splines 3 per control point, 12–96); end points are the exact vertices,
   so neighbouring faces share their boundary points.
2. Boundary points are projected to the surface parameter space (analytic inverse;
   grid + Gauss-Newton for B-splines), unwrapped across periodic seams, with
   poles repaired.
3. Planar faces are ear-clipped with holes bridged to the outer ring
   (`geometry/earclip.ts`): no vertex is added on an edge, so planar faces fit
   their neighbours with no T-junction.
4. Other faces get an interior grid (strictly inside the boundary, density per
   surface kind; cylinders, cones and line-profile revolutions need one row),
   a Delaunay triangulation of boundary plus interior points (Bowyer-Watson with
   triangle adjacency, near O(n log n)) and a centroid point-in-polygon filter.
   A band bounded by two seamless circles (two loops that each wind once around a
   periodic parameter) is first merged into one strip polygon.
5. Zero-area triangles are dropped, winding follows the face normal, zero normals
   are repaired, and a face with any non-finite number is rejected (skipped,
   never emitted).

Source-file defects handled on the way in:

* edge loops whose ORIENTED_EDGE flags contradict the edge vertices are re-chained
  by vertex coincidence (`repairLoop` in `brep/walker.ts`);
* B-spline surfaces closing on themselves with their closed flags left at false
  are detected from the control net, so their seam edges project to the right side;
* a face whose outline encloses no area is reported as tessellated, with nothing
  to draw.

Each solid whose triangles enclose a clearly negative volume (more than 2% of its
bounding box) is flipped: some exporters write inside-out shells.

## Robustness contract

For a file with at least one solid, `parseStep`:

* does not throw: every face, and every solid, is guarded; an unreadable solid is
  one skipped face (`UNREADABLE_SOLID`); a broken product structure degrades to
  identity placement;
* does not emit NaN or infinities (faces and instance matrices are checked);
* is bounded in time: tessellation stops after a 90 s budget (`TIME_BUDGET`
  skips the rest). Every loop in the geometry code has a fixed iteration bound.

## Known limits

* Visual correctness cannot be verified without a renderer; the checks are
  numerical (counts, finite numbers, per-solid volume sign and ratio, bounding box
  against the footprint, tests with closed-form volumes).
* Edges are sampled independently per face. Faces that describe the same edge with
  different curve kinds (a circle on one face, an approximating B-spline on the
  neighbour) leave sub-pixel cracks; `meshHealth.crackEdges` counts them.
* Interior points of curved faces come from a regular grid in parameter space,
  without adaptive refinement: very distorted B-spline patches can look faceted.
* Poles are handled for loops that touch a single pole.
* Unit scaling is not applied: coordinates are in the file's length unit (KiCad:
  millimetres). Cone semi-angles are read as radians (KiCad declares SI radians).
* The extrusion vector magnitude is ignored (direction only).

## Survey results

Last full run (`--all --health`, 7258 files, 11 processes, 11 min wall, mean
0.42 s per file): 0 failed, 0 partial, **2 613 851 of 2 613 851 faces tessellated**.
Slowest file 12 s alone (62 s with 11 processes competing):
`Samtec_FMC_ASP-134602-01_10x40` (8.6 MB, 265 k triangles); BGA packages with
1300 balls take about 4 s. Eight files hold an inside-out solid, which the engine
flips. Two files remain flagged by the volume check (not fixed):
`Inductor_SMD.3dshapes/L_Coilcraft_2929SQ-331` (a spring coil whose B-spline helix
gives a near-zero volume) and `Symbol.3dshapes/Smolhaj_Scale_0.1` (a sculpted
logo with overlapping surfaces). 31.5 % of the files are strictly watertight; the
rest have open edges that are mostly T-junctions or two faces sampling one edge
with different curve kinds (see the limits above), which leave no visible gap.

## Running the checks

```
npx vitest run test/step                      # unit tests (inline STEP) + real files
npx tsx scripts/step-survey.ts --every 50     # sample of the library (1 file in 50)
npx tsx scripts/step-survey.ts --all --health --json out.json
npx tsx scripts/step-survey.ts --lib Connector_USB --health
```

Options: `--every N` (default 10), `--all`, `--lib NAME` (library folder
substring), `--jobs N` (processes, default CPU count − 1), `--json FILE`,
`--health` (watertightness, crack count, per-solid volume sanity, flipped
solids), `--dir PATH` (models directory, default `public/models`). The survey
prints ok/partial/failed counts, the share of tessellated faces, skipped faces by
cause, the 10 slowest and 10 largest files, and with `--health` the flagged
files. The library tests (`test/step/library.test.ts`) are skipped when
`public/models` has not been synced.
