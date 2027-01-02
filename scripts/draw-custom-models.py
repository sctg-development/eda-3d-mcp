# Copyright (c) 2026 SCTG Development - Ronan Le Meillat
# SPDX-License-Identifier: MIT
"""Draws our own STEP models from the data sheets of the makers, with FreeCAD.

    FREECAD=/Applications/FreeCAD.app/Contents/Resources        # the folder that holds bin/, lib/ and Mod/
    QT_QPA_PLATFORM=offscreen PYTHONPATH="$FREECAD/lib:$FREECAD/Mod" "$FREECAD/bin/python" scripts/draw-custom-models.py [NAME ...]

Without a name, every model of MODELS is written again in `public/models/SCTG_Custom.3dshapes/`.

Why a script and not a drawing made by hand: a dimension can be compared with the page of the data sheet, and corrected in one place.
Only the models of MODELS come from here; the older ones of the folder were drawn elsewhere.

Frame of every model, the one that KiCad expects:
  * millimetres, z = 0 on the surface of the board, z upwards;
  * the origin is the origin of the footprint: pad 1 for the parts with legs, unless the function says otherwise;
  * x goes to the right as on the footprint, but y is REVERSED: a footprint counts y downwards, a model upwards.

Where the numbers come from: "sheet" means that the number is written in the data sheet, "scaled" that it was measured on its drawing,
"photo" that it was estimated on a picture of a real part. Only the first kind may be used to design something around the part.
"""
import os
import sys

import FreeCAD
import FreeCADGui
import matplotlib
import Part
from FreeCAD import Vector

# The colours belong to the graphic half of FreeCAD: without a main window (invisible here), the STEP file would be grey.
FreeCADGui.showMainWindow()
# These come after the window on purpose. ImportGui needs it, and the start of FreeCAD runs inside this module and deletes the names
# `math` and `re` when it ends: imported at the top, they would be unknown below.
import math  # noqa: E402
import re  # noqa: E402
import ImportGui  # noqa: E402

OUTPUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public", "models", "SCTG_Custom.3dshapes")

# Long legs are cut after soldering. This length leaves about 1.4 mm under a board of 1.6 mm, like the models of KiCad.
CUT_LEG = 3.0

# Red, green, blue, from 0 to 1, chosen on the photos.
BLACK, DARK, WHITE = (0.10, 0.10, 0.11), (0.05, 0.05, 0.05), (0.90, 0.90, 0.87)
TIN, NICKEL, BRASS = (0.80, 0.80, 0.78), (0.72, 0.72, 0.70), (0.83, 0.68, 0.36)
COPPER, EPOXY_RED, FUSE_BROWN = (0.80, 0.42, 0.24), (0.52, 0.10, 0.09), (0.42, 0.17, 0.15)
FERRITE = (0.23, 0.23, 0.25)
BOARD_BLUE, SILK, IVORY, GOLD = (0.03, 0.19, 0.55), (0.95, 0.95, 0.95), (0.91, 0.88, 0.78), (0.80, 0.58, 0.20)
GLASS, SCREEN, TAN = (0.06, 0.06, 0.07), (0.015, 0.015, 0.03), (0.66, 0.50, 0.36)
# The nickel of a cell is darker than a polished one: a light grey looks like white plastic in a viewer without reflections.
CELL_NICKEL, ENGRAVED, LED_GREEN, LED_YELLOW = (0.55, 0.54, 0.51), (0.27, 0.27, 0.28), (0.25, 0.72, 0.30), (0.95, 0.80, 0.15)

# A font that comes with FreeCAD (free licence), so that the script draws the same letters on any computer.
FONT = os.path.join(matplotlib.get_data_path(), "fonts", "ttf", "DejaVuSans-Bold.ttf")


# ---- small tools ---------------------------------------------------------------------------------------------------------------
def box(x0, x1, y0, y1, z0, z1):
    """A block given by its limits, which are what a drawing shows (FreeCAD wants a corner and three lengths)."""
    return Part.makeBox(x1 - x0, y1 - y0, z1 - z0, Vector(x0, y0, z0))


def cylinder(x, y, z0, z1, radius):
    """An upright cylinder."""
    return Part.makeCylinder(radius, z1 - z0, Vector(x, y, z0))


def prism(points, z0, z1):
    """An upright solid whose base is the polygon `points`, a list of (x, y)."""
    corners = [Vector(x, y, z0) for x, y in points]
    return Part.Face(Part.makePolygon([*corners, corners[0]])).extrude(Vector(0, 0, z1 - z0))


def octagon(width, cut):
    """The corners of a square of side `width` around the origin, whose four corners are cut by `cut`."""
    a, b = width / 2, width / 2 - cut
    return [(-b, -a), (b, -a), (a, -b), (a, b), (b, a), (-b, a), (-a, b), (-a, -b)]


def edges_along(shape, axis, keep=lambda middle: True):
    """The straight edges of `shape` parallel to `axis` whose middle satisfies `keep`: how the edges to round are chosen."""
    found = []
    # A curved edge has no single direction to compare with the axis.
    for edge in shape.Edges:
        if isinstance(edge.Curve, (Part.Line, Part.LineSegment)):
            first, last = edge.Vertexes[0].Point, edge.Vertexes[-1].Point
            # The product of two parallel directions is zero, whichever way the edge was drawn.
            if (last - first).normalize().cross(axis).Length < 1e-6 and keep((first + last) * 0.5):
                found.append(edge)
    return found


def leg(x, y, wide, deep, top, bottom, point=0.4):
    """A flat leg with a narrow tip, so that it does not look like a cut bar. `wide` is along x, `deep` along y."""
    body = box(x - wide / 2, x + wide / 2, y - deep / 2, y + deep / 2, bottom, top)
    # The chamfer follows the small side of the leg, so the tip gets narrow along the large one.
    axis = Vector(0, 1, 0) if wide > deep else Vector(1, 0, 0)
    # Less than half of the width: the two chamfers must not meet.
    size = min(point, max(wide, deep) * 0.4)
    return body.makeChamfer(size, edges_along(body, axis, lambda middle: middle.z < bottom + 1e-6))


def union(shapes):
    """One solid out of several that touch or overlap, without the seams between them."""
    first, *others = shapes
    return first.fuse(others).removeSplitter() if others else first


def printed(text, height, length=None):
    """A text printed on a board: flat faces at z = 0, the first letter at the origin, `height` being the one of the capitals.

    With `length`, the text is squeezed or stretched to it, because our font is wider than the one of the makers. The letters have no
    thickness: as solids, they would make most of the file.
    """
    faces = []
    for wires in Part.makeWireString(text, FONT, height / 0.729, 0):        # a capital of DejaVu is 0.729 of the size of the font
        if wires:                                                           # a space has no outline
            faces.append(Part.makeFace(wires, "Part::FaceMakerBullseye"))   # this maker keeps the holes of letters such as "o"
    shape = Part.makeCompound(faces)
    bounds = shape.BoundBox
    shape.translate(Vector(-bounds.XMin, 0, 0))
    if length:
        matrix = FreeCAD.Matrix()
        matrix.scale(length / bounds.XLength, 1, 1)
        shape = shape.transformGeometry(matrix)
    return shape


# ---- models --------------------------------------------------------------------------------------------------------------------
# Each function returns [(name, shape, colour)].
def kefa_terminal():
    """KEFA KF7.62-3P, barrier terminal, 3 ways. Drawing KF7.62 rev. A. Origin: leg 1; the longer side of the body is towards -y."""
    ways, pitch = 3, 7.62
    left, right = -pitch / 2, (ways - 0.5) * pitch       # sheet: P x 7.62 overall
    rear, front = 2.0, -10.0                             # sheet: 12.00 deep, legs 2.00 from the rear
    height, deck = 12.4, 6.2                             # sheet: 12.40; the deck that carries the metal is scaled
    wall, inset = 1.25, 0.5                              # scaled: barriers, which pass the base by 0.5 on each side
    middle = (rear + front) / 2                          # scaled: the screw is in the middle of the depth

    # The base stays 0.5 inside the barriers, at the front and at the rear.
    housing = [box(left, right, front + inset, rear - inset, 0, deck)]
    for i in range(ways + 1):
        # The two outer barriers are half as thick, so that two terminals side by side keep the pitch.
        x0 = max(left, left + i * pitch - wall / 2)
        x1 = min(right, left + i * pitch + wall / 2)
        barrier = box(x0, x1, front, rear, 0, height)
        housing.append(barrier.makeFillet(1.3, edges_along(barrier, Vector(1, 0, 0), lambda m: m.z > height - 0.01)))
    # Sheet: dovetails of 0.85 on the left side, to join two terminals. They stand outside the pitch.
    housing += [box(left - 0.85, left + 0.1, y - 0.5, y + 0.5, 0, deck) for y in (rear - 2.0, front + 2.0)]

    parts = [("housing", union(housing), BLACK)]
    for i in range(ways):
        x = i * pitch
        # A cross-shaped plate, the clamp on it, then the head of the screw: each one starts at the height where the
        # last one ends.
        plate = union([box(x - 3.1, x + 3.1, middle - 3.1, middle + 3.1, deck, deck + 0.8),
                       box(x - 1.5, x + 1.5, middle - 4.7, middle + 4.7, deck, deck + 0.8)])
        clamp = box(x - 3.0, x + 3.0, middle - 3.0, middle + 3.0, deck + 0.8, deck + 1.8)
        head = cylinder(x, middle, deck + 1.8, deck + 3.7, 2.55)
        # Only the upper circle of the head: the lower one lies on the clamp.
        head = head.makeFillet(0.5, [e for e in head.Edges if isinstance(e.Curve, Part.Circle) and e.CenterOfMass.z > deck + 3.6])
        # Photo: the head takes a cross or a flat screwdriver.
        cross = union([box(x - 2.0, x + 2.0, middle - 0.4, middle + 0.4, deck + 2.7, deck + 4),
                       box(x - 0.4, x + 0.4, middle - 2.0, middle + 2.0, deck + 2.7, deck + 4)])
        parts += [(f"plate_{i + 1}", union([plate, clamp]), TIN), (f"screw_{i + 1}", head.cut(cross), NICKEL),
                  # Sheet: legs of 1.20 x 0.60, 4.60 long.
                  (f"leg_{i + 1}", leg(x, 0, 1.2, 0.6, 0, -4.6), TIN)]
    return parts


def hongfa_relay():
    """Hongfa HF32FV-G, 1 form A, page 86. Origin: coil leg A1. The maker draws the legs from below; here they are seen from above."""
    x0, x1, y0, y1 = -1.6, 16.8, -8.9, 1.3               # sheet: 18.4 x 10.2, coil leg 1.3 from the side, contact 4.1 from the end
    foot, height = 0.4, 15.5                             # sheet: the body stands on feet of 0.4
    body = box(x0, x1, y0, y1, foot, height)
    # The lower edges stay sharp: they are close to the board, where they are hardly seen.
    body = body.makeFillet(0.4, [*edges_along(body, Vector(0, 0, 1)), *edges_along(body, Vector(1, 0, 0), lambda m: m.z > 15),
                                 *edges_along(body, Vector(0, 1, 0), lambda m: m.z > 15)])
    # Photo: raised blocks at both ends, around the legs, with a recess between them.
    feet = [box(x0 + 0.4, x0 + 3.4, y0 + 0.4, y1 - 0.4, 0, foot + 0.1), box(x1 - 5.4, x1 - 0.4, y0 + 0.4, y1 - 0.4, 0, foot + 0.1)]
    legs = [leg(0, y, 0.45, 0.45, 0.1, -3.6, 0.15) for y in (0, -7.6)]                      # sheet: coil, 0.45 square
    legs += [leg(x, y, 0.2, 0.8, 0.1, -3.6, 0.3) for x, y in ((12.7, -7.6), (15.24, 0))]    # sheet: contact, 0.2 x 0.8
    return [("case", union([body, *feet]), BLACK), *((f"leg_{name}", shape, TIN) for name, shape in zip(("A1", "A2", "13", "14"), legs))]


def kyet_capacitor():
    """KYET KP105J2J2002, CBB22 film capacitor dipped in epoxy, page 2. Origin: leg 1."""
    wide, high, thick, pitch = 22.5, 16.0, 8.5, 20.0     # sheet, each +/- 1 mm
    meniscus = 1.5                                       # sheet: the epoxy may run 1.5 down the legs, which lifts the body
    # The sheet gives the legs and the width: the body is taken as centred on the legs.
    x0 = (pitch - wide) / 2
    body = box(x0, x0 + wide, -thick / 2, thick / 2, meniscus, meniscus + high)
    body = body.makeFillet(1.8, body.Edges)              # photo: a dipped part has no sharp edge
    parts = []
    drops = []
    for i, x in enumerate((0, pitch)):
        # A cone from the board to the inside of the body: this is the part of the epoxy that touches the board.
        drops.append(Part.makeCone(0.5, 1.9, meniscus + 1.5, Vector(x, 0, 0)))
        parts.append((f"leg_{i + 1}", cylinder(x, 0, -CUT_LEG, 0, 0.4), TIN))               # sheet: 0.8 across
    # The cone at the end of the body would come out of its rounded edge: keep only what is within its width.
    inside = box(x0, x0 + wide, -thick / 2, thick / 2, 0, high)
    return [("epoxy", union([body, *(drop.common(inside) for drop in drops)]), EPOXY_RED), *parts]


def kemet_choke():
    """KEMET SC-05-100, common mode choke, standing ring. LF0005_SC, page 3, figure 1. Origin: middle of the four legs.

    The axis of the ring is along x. The sheet gives the pitch of 17 mm (b) between the two ends of ONE winding, across the thickness T,
    and the pitch of 6 mm (a) between the two windings. So the body measures 18.5 along x and 25 along y, not the other way round.
    """
    wire = 0.8                                           # sheet, page 6
    outer, thick = 25.0, 18.5                            # sheet, both are maxima
    centre = outer / 2                                   # the ring touches the board
    half = 17.0 / 2                                      # sheet: pitch b, middle of the wire on each face
    r_out, r_in = outer / 2 - 0.1 - wire / 2, 5.6        # the wire outside and inside; the inner one is scaled

    def tube(r0, r1, x0, x1):
        """A ring around the axis of the choke."""
        start, axis = Vector(x0, 0, centre), Vector(1, 0, 0)
        return Part.makeCylinder(r1, x1 - x0, start, axis).cut(Part.makeCylinder(r0, x1 - x0, start, axis))

    # `half`, `r_in` and `r_out` are at the middle of the wire, so the case stops half a wire before them.
    face = half - wire / 2
    case = tube(r_in + wire / 2, r_out - wire / 2, -face, face)
    # Photo: a white bar keeps the two windings apart, thin in the hole and wide on the ring.
    bar = [box(-face - 0.6, face + 0.6, -0.4, 0.4, centre - r_in - 1, centre + r_in + 1),
           *(box(-face - 0.6, face + 0.6, -1.2, 1.2, z0, z1) for z0, z1 in ((0, centre - r_in), (centre + r_in, outer)))]

    def turn(angle):
        """One turn of wire: a rectangle with round corners, in the plane that holds the axis and leaves the ring at `angle`."""
        side = Vector(0, math.sin(angle), math.cos(angle))

        def at(x, radius):
            """A point of this turn: its place along the axis, and its distance from the axis."""
            return Vector(x, 0, centre) + side * radius
        corners = [at(-half, r_in), at(half, r_in), at(half, r_out), at(-half, r_out)]
        curve = Part.makePolygon([*corners, corners[0]])
        # Four straight lines joined by arcs: a sharp corner would give a twisted tube.
        radius, pieces = 1.0, []
        for i in range(4):
            before, corner, after = corners[i - 1], corners[i], corners[(i + 1) % 4]
            into, out = (before - corner).normalize(), (after - corner).normalize()
            pieces.append(Part.Arc(corner + into * radius, corner + (into + out) * radius * (1 - math.sqrt(0.5)), corner + out * radius).toShape())
            pieces.append(Part.makeLine(corner + out * radius, after - out * radius))
        curve = Part.Wire(pieces)
        # The section stands on the first line after the first arc, at right angles to it.
        start = pieces[1]
        middle = start.Vertexes[0].Point
        section = Part.Wire(Part.makeCircle(wire / 2, middle, (start.Vertexes[-1].Point - middle).normalize()))
        # The same closed line, but it begins with the piece that carries the section.
        curve = Part.Wire([*pieces[1:], pieces[0]])
        return curve.makePipeShell([section], True, True)

    parts = [("case", union([case, *bar]), WHITE)]
    turns = 10                                           # photo: about ten turns for each winding
    for number, sign in ((1, 1), (2, -1)):
        for i in range(turns):
            # From 32 to 148 degrees from the top: the bar and the legs need the rest.
            parts.append((f"winding_{number}_{i + 1}", turn(sign * math.radians(32 + i * 116 / (turns - 1))), COPPER))
        for x in (-half, half):
            # The end leaves the hole on the face of the ring and goes straight down. y = +3 is winding 1, pads 1 and 2.
            parts.append((f"end_{number}_{'left' if x < 0 else 'right'}", cylinder(x, sign * 3.0, 1.0, centre - r_in, wire / 2), COPPER))
            parts.append((f"leg_{number}_{'left' if x < 0 else 'right'}", cylinder(x, sign * 3.0, -CUT_LEG, 1.0, wire / 2), TIN))
    # Windings thicker than the maximum of the sheet would not be noticed on the screen.
    assert face + 0.6 <= thick / 2 and half + wire / 2 <= thick / 2, "wider than the data sheet allows"
    return parts


def bourns_choke():
    """Bourns 1140-331K-RC, choke on a bobbin core. 1140 series, page 1. Origin: middle of the part."""
    radius, height, pitch, wire = 38.1 / 2, 26.2, 1.15 * 25.4, 0.051 * 25.4                 # sheet: maxima, dimensions C and D
    flange, inner, hole = 3.0, 34.2 / 2, 4.5 / 2                                            # scaled, scaled, sheet
    # A bobbin: two flanges and a middle. The tube covers the middle, so its radius is never seen.
    core = [cylinder(0, 0, 0, flange, radius), cylinder(0, 0, height - flange, height, radius), cylinder(0, 0, 0, height, 10.0)]
    core = union(core).cut(cylinder(0, 0, -1, height + 1, hole))
    parts = []
    for number, sign in ((1, -1), (2, 1)):
        x = sign * pitch / 2
        # Scaled: each leg comes down in a slot open on the rim of the lower flange, 4 mm wide.
        slot = union([box(min(x, sign * 20), max(x, sign * 20), -2, 2, -1, flange), cylinder(x - sign * 0.8, 0, -1, flange, 2)])
        core = core.cut(slot)
        parts.append((f"leg_{number}", cylinder(x, 0, -CUT_LEG, flange, wire / 2), TIN))
    # The winding itself is hidden: the maker covers it with a shrink tube.
    tube = cylinder(0, 0, flange, height - flange, inner).cut(cylinder(0, 0, flange, height - flange, 10.0))
    return [("core", core, FERRITE), ("shrink_tube", tube, BLACK), *parts]


def walter_fuse():
    """Walter 2010 series, square fuse 8.5 x 4 mm, page 18. Origin: leg 1."""
    pitch, wide, thick, high = 5.08, 8.5, 4.0, 8.5       # sheet, 8.5 is a maximum
    foot = 0.5                                           # sheet: at least 0.5 between the board and the body
    x0 = (pitch - wide) / 2
    cap = box(x0, x0 + wide, -thick / 2, thick / 2, foot, foot + high)
    cap = cap.makeFillet(0.25, [*edges_along(cap, Vector(0, 0, 1)), *edges_along(cap, Vector(1, 0, 0), lambda m: m.z > 5),
                                *edges_along(cap, Vector(0, 1, 0), lambda m: m.z > 5)])
    # Photo: a black base closes the cap from below; it is seen between the legs and through a window on each side.
    cap = cap.cut(box(x0 + 0.5, x0 + wide - 0.5, -thick / 2 + 0.5, thick / 2 - 0.5, foot, foot + 2.2))
    cap = cap.cut(box(x0 - 1, x0 + wide + 1, -0.8, 0.8, foot + 0.8, foot + 1.6))
    # In this order: the part inside the cap, the bar that is seen through the windows, and the foot between the legs.
    base = union([box(x0 + 0.5, x0 + wide - 0.5, -thick / 2 + 0.5, thick / 2 - 0.5, foot + 0.2, foot + 2.2),
                  box(x0 + 0.15, x0 + wide - 0.15, -0.8, 0.8, foot + 0.8, foot + 1.6),
                  box(pitch / 2 - 1.3, pitch / 2 + 1.3, -0.9, 0.9, 0, foot + 0.3)])
    legs = [(f"leg_{i + 1}", cylinder(x, 0, -CUT_LEG, foot + 0.2, 0.3), TIN) for i, x in enumerate((0, pitch))]    # sheet: 0.6 across
    return [("cap", cap, FUSE_BROWN), ("base", base, DARK), *legs]


def xfcn_fuse_holder():
    """XFCN BLX-A-B, fuse holder 5 x 20 mm with its cover CLOSED, without the fuse. Drawing BLX-A-B rev. A1. Origin: leg 1, hinge side."""
    pitch = 22.3                                         # sheet
    x0, x1 = (pitch - 25.8) / 2, (pitch + 25.8) / 2      # sheet: base 25.8 long, taken as centred on the legs
    base_half, cover_half = 9.75 / 2, 10.25 / 2          # sheet
    base_top, top = 10.25, 13.4                          # sheet
    gap0, gap1 = pitch / 2 - 6, pitch / 2 + 6            # sheet: 12.00 between the towers
    floor = 3.0                                          # scaled

    base = box(x0, x1, -base_half, base_half, 0, base_top)
    base = base.makeFillet(0.6, edges_along(base, Vector(0, 0, 1)))
    # Between the two towers, the base is open down to its floor.
    base = base.cut(box(gap0, gap1, -10, 10, floor, 20))
    # Each tower is a box open towards the fuse, where the clip is; the fuse is 5.2 mm across.
    for a, b in ((x0 + 1.2, gap0 + 0.1), (gap1 - 0.1, x1 - 1.2)):
        base = base.cut(box(a, b, -3.4, 3.4, floor, 20))
    # Photo: a pocket under the middle of the base, 1.5 deep.
    base = base.cut(box(gap0 + 1, gap1 - 1, -base_half + 1.2, base_half - 1.2, -1, 1.5))

    lid = box(x0, x1, -cover_half, cover_half, base_top, top)
    lid = lid.makeFillet(0.4, edges_along(lid, Vector(1, 0, 0), lambda m: m.z > top - 0.01))
    lid = lid.cut(box(x0 + 1.2, x1 - 1.2, -cover_half + 1.1, cover_half - 1.1, base_top - 1, top - 1.3))
    # Sheet: 28.5 overall. The fold of the hinge passes the base on the left, the hook of the lock on the right.
    end = x1 + 28.5 - 25.8 - 1.25
    # Seen from the side, the fold is a triangle; it is then stretched over 8 mm of the width.
    hinge = Part.Face(Part.makePolygon([Vector(x0, -4, z) + Vector(dx, 0, 0) for dx, z in
                                        ((0.2, 9.0), (-1.25, 10.25), (0.2, 11.5), (0.2, 9.0))])).extrude(Vector(0, 8, 0))
    hook = union([box(x1 - 0.1, end, -2.5, 2.5, 6.85, top), box(x1 - 1.0, x1, -2.5, 2.5, 11.5, top)])     # sheet: 6.55 high
    cover = union([lid, hinge, hook])

    parts = [("base", base, BLACK), ("cover", cover, BLACK)]
    for i, x in enumerate((0, pitch)):
        # Photo: two springs hold the cap of the fuse, joined by a plate on the floor. Their exact shape is not in the data sheet.
        springs = [box(x - 1.5, x + 1.5, y - 0.2, y + 0.2, floor, 9.0) for y in (-2.9, 2.9)]
        clip = union([*springs, box(x - 1.5, x + 1.5, -3.1, 3.1, floor, floor + 0.4)])
        # Sheet: legs of 1.31, 4.76 long. The thickness of 0.5 is scaled.
        parts += [(f"clip_{i + 1}", clip, TIN), (f"leg_{i + 1}", leg(x, 0, 0.5, 1.31, 0, -4.76), TIN)]
    return parts


def xkb_button():
    """XKB TS-1187A-B-A-B, SMD push button 5.1 x 5.1 x 1.5 mm. Drawing TS-1187A rev. A0. Origin: middle of the part."""
    body, height, plate, dome = 5.1, 1.5, 0.9, 1.2       # sheet: size, code A, edge of the cover, top of the cover
    # Scaled: the cover is flat over 2.5 mm on each side; its corners are cut, and the black base is seen under them.
    base = prism(octagon(body - 0.2, 1.15), 0, plate - 0.15)
    cover = prism(octagon(body, 1.3), plate - 0.15, plate)
    # The folded sides of the cover go down to the board on the four flats.
    sides = [box(*limits, 0.05, plate) for a in (-1, 1) for limits in
             ((-1.25, 1.25, *sorted((a * body / 2, a * (body / 2 - 0.15)))), (*sorted((a * body / 2, a * (body / 2 - 0.15))), -1.25, 1.25))]
    raised = prism(octagon(3.65, 0.95), plate, dome)     # scaled
    raised = raised.makeFillet(0.12, [e for e in raised.Edges if e.CenterOfMass.z > dome - 1e-6])
    button = cylinder(0, 0, dome, height, 1.0)           # sheet: 2.0 across
    button = button.makeFillet(0.08, [e for e in button.Edges if isinstance(e.Curve, Part.Circle) and e.CenterOfMass.z > height - 1e-6])
    # The base is cut where the folded sides pass, and the legs below are cut by the base: no two solids in one place.
    parts = [("base", base.cut(union(sides)), BLACK), ("cover", union([cover, *sides, raised]), NICKEL), ("button", button, BRASS)]
    # Sheet: 6.5 over the legs, 3.7 between them, 0.5 wide. The list of materials says 0.30 thick, the drawing shows 0.16: drawn here.
    thin, reach = 0.16, 6.5 / 2
    for sx in (-1, 1):
        for sy in (-1, 1):
            side = [(reach, 0), (reach - 0.45, 0), (reach - 0.7, 0.2), (1.8, 0.2), (1.8, 0.2 + thin), (reach - 0.63, 0.2 + thin),
                    (reach - 0.38, thin), (reach, thin)]
            outline = [Vector(sx * x, sy * 1.85 - 0.25, z) for x, z in side]
            shape = Part.Face(Part.makePolygon([*outline, outline[0]])).extrude(Vector(0, 0.5, 0))
            # The inner end is inside the base: remove it, two solids in the same place would flicker on the screen.
            parts.append((f"leg_{'right' if sx > 0 else 'left'}_{'rear' if sy > 0 else 'front'}", shape.cut(parts[0][1]), TIN))
    return parts


def waveshare_display():
    """Waveshare 1.54inch LCD Module, SKU 18079, 240 x 240, ST7789. Origin: middle of the four holes, on the BACK of its board.

    This is a module on spacers and not a part soldered on the board: raise the model by the height of the spacers in KiCad. The screen
    looks up, the plug is under the module, on the +x side. The spacers and the screws of the photos are not in the parcel, so not here.
    "sheet" is the 2D drawing of the maker, and "maker" a measure on its 3D model, which was not copied. Numbers count from the lower
    left corner of the board; everything is moved to the origin at the end.
    """
    wide, high, board = 50.0, 35.0, 1.6                                     # sheet
    holes = [(x, y) for x in (3, 47) for y in (3, 32)]                      # sheet: 44 x 29, 3.0 across
    pins = [(2.6, 17.5 + (3.5 - i) * 2.54) for i in range(8)]               # sheet: pitch; maker: x, hole of 0.88. VCC is the upper one
    parts = []

    pcb = box(0, wide, 0, high, 0, board)
    pcb = pcb.makeFillet(2.5, edges_along(pcb, Vector(0, 0, 1)))            # sheet
    rings = []
    for places, hole, ring in ((holes, 1.5, 2.05), (pins, 0.44, 0.92)):     # photo: the width of the rings
        for x, y in places:
            # The hole is cut a little larger than the finished one: the metal of the ring takes this room through the
            # board.
            pcb = pcb.cut(cylinder(x, y, -1, 3, hole + 0.03))
            tube = union([cylinder(x, y, -0.03, board + 0.03, hole + 0.03), cylinder(x, y, -0.03, 0, ring),
                          cylinder(x, y, board, board + 0.03, ring)])
            rings.append(tube.cut(cylinder(x, y, -1, 3, hole)))
    parts += [("board", pcb, BOARD_BLUE), *((f"ring_{i + 1}", ring, TIN) for i, ring in enumerate(rings))]

    # Sheet: 31.52 x 33.72 outside, 3.70 from the back of the board to the front of the screen, active area of 27.72.
    x0, x1, y0, y1 = 8.18, 41.90, 1.74, 33.26                               # maker: position on the board
    back, front = 2.2, 3.7                                                  # sheet: a gap of 0.6 is left under the screen
    parts.append(("backlight", box(x0, x1, y0, y1, back, 3.5), WHITE))
    parts.append(("glass", box(11.3, 41.7, 2.2, 32.8, 3.5, 3.65), GLASS))   # photo: black almost to the edge
    parts.append(("active_area", box(12.73, 40.45, 3.64, 31.36, 3.65, front), SCREEN))
    # Photo: a black tape covers the connections of the glass, with the shape of the controller under it.
    tape = union([box(8.4, 11.3, 2.2, 32.8, 3.5, 3.6), box(7.7, 9.0, 7.4, 28.5, 3.5, 3.6), box(7.7, 7.8, 7.4, 28.5, 2.6, 3.6),
                  box(9.5, 10.5, 10.2, 25.6, 3.6, front)])
    parts.append(("tape", tape, BLACK))
    # The flexible circuit goes round the edge of the screen and is soldered under it.
    flex = union([box(7.35, 22.5, 11.8, 23.2, board, board + 0.15), box(7.2, 7.35, 11.8, 23.2, board, 2.6), box(7.2, x0, 11.8, 23.2, 2.45, 2.6)])
    parts.append(("flex", flex, GOLD))
    # Not visible on any photo: something holds the screen above the board, drawn here as a sheet of adhesive foam.
    parts.append(("adhesive", box(23.5, 41.0, 3, 32, board, back), DARK))

    # The plug is a side entry connector of 8 ways with a pitch of 2.0 (sheet), PH series, 5.0 high (maker).
    c0, c1, d0, d1, deep = 43.5, 49.62, 7.4, 27.6, -5.0                     # maker
    housing = box(c0, c1, d0, d1, deep, 0).cut(box(c0 + 0.9, 60, d0 + 0.8, d1 - 0.8, deep + 0.6, -0.6))
    # Two walls go on behind the plug, one at each end.
    for y in (d0, d1 - 0.7):
        housing = housing.fuse(box(42.2, c0 + 0.1, y, y + 0.7, deep, 0))
    for y in (9.3, 25.1):                                                   # photo: two windows for the lock of the cable
        housing = housing.cut(box(45.5, 48.6, y, y + 1.1, deep - 1, deep + 0.6))
    parts.append(("plug", housing.removeSplitter(), IVORY))
    for i in range(8):
        y = 17.5 + (3.5 - i) * 2.0
        # One bent strip for each way: on the board, then down inside the plug, then towards its opening.
        contact = union([box(41.0, 43.7, y - 0.25, y + 0.25, -0.4, 0), box(43.2, 43.7, y - 0.25, y + 0.25, -3.15, 0),
                         box(43.2, 48.5, y - 0.25, y + 0.25, -3.15, -2.65)])
        parts.append((f"contact_{i + 1}", contact, TIN))
    parts += [(f"plug_foot_{i + 1}", box(45.3, 48.7, y - 0.25, y + 0.25, -0.3, 0), TIN) for i, y in enumerate((d0 - 0.2, d1 + 0.2))]

    # Small parts on the back. Position: maker, size: usual one of the 0603 and SOT-23 packages.
    for name, x, body, thick in (("R1", 31.79, BLACK, 0.45), ("R2", 28.49, BLACK, 0.45), ("R3", 19.49, BLACK, 0.45), ("C1", 15.5, TAN, 0.8)):
        parts.append((name, box(x - 0.4, x + 0.4, 5.47, 6.47, -thick, 0), body))
        parts += [(f"{name}_end_{i + 1}", box(x - 0.4, x + 0.4, y, y + 0.3, -thick, 0), TIN) for i, y in enumerate((5.17, 6.47))]
    parts.append(("Q1", box(22.6, 25.5, 5.5, 6.8, -1.1, -0.1), BLACK))
    legs = ((24.05, 6.8, 7.4), (23.1, 4.9, 5.5), (25.0, 4.9, 5.5))          # photo: the single leg is towards the upper edge
    parts += [(f"Q1_leg_{i + 1}", box(x - 0.2, x + 0.2, ya, yb, -0.5, 0), TIN) for i, (x, ya, yb) in enumerate(legs)]

    # Printed texts, a little above the surface: exactly on it, the two colours would flicker. The logo of the maker is left out.
    above, turn = 0.01, FreeCAD.Rotation(Vector(0, 0, 1), 90)
    title = printed("1.54inch LCD Module", 1.65, 23.0)
    # Turned by a quarter: the title runs along the right edge of the board.
    title.Placement = FreeCAD.Placement(Vector(47.5, 6.1, board + above), turn).multiply(title.Placement)
    frame = Part.makePlane(34.6, 32.4, Vector(7.75, 1.3, board + above)).cut(Part.makePlane(34.3, 32.1, Vector(7.9, 1.45, board + above)))
    parts += [("print_title", title, SILK), ("print_frame", frame, SILK)]

    def behind(text, x, y, height, length):
        """A text on the back, readable from there. (x, y) is its left end for the reader, who sees x grow towards the left."""
        shape = printed(text, height, length)
        # Turned over and not mirrored: the text looks down and can be read from there.
        shape.rotate(Vector(0, 0, 0), Vector(0, 1, 0), 180)
        shape.translate(Vector(x, y, -above))
        return shape
    lines = [behind("1.54inch LCD Module", 32.6, 30.9, 1.6, 22.8), behind("ST7789 Controller", 32.6, 28.8, 1.25, 15.5),
             behind("240x240 Pixels", 32.6, 26.8, 1.25, 12.8)]
    # Each name is written twice: near the plug, with its pitch of 2.0, and near the row of holes, with its pitch of
    # 2.54.
    for i, name in enumerate(("VCC", "GND", "DIN", "CLK", "CS", "DC", "RST", "BL")):     # photo; the same order on both connectors
        length = {3: 3.2, 2: 2.0}[len(name)]
        lines.append(behind(name, 38.9, 17.5 + (3.5 - i) * 2.0 - 0.6, 1.2, length))
        lines.append(behind(name, 4.4 + length, 17.5 + (3.5 - i) * 2.54 - 0.6, 1.2, length))
    parts.append(("print_back", Part.makeCompound(lines), SILK))

    for _, shape, _ in parts:
        shape.translate(Vector(-wide / 2, -high / 2, 0))
    return parts


def hirose_receptacle():
    """Hirose DF40C-100DS-0.4V(51), receptacle for a stacking height of 1.5 mm, page 4. Origin: centre of the part, like the KiCad footprint."""
    count, pitch = 50, 0.4                               # sheet: 2 x 50 contacts, 0.4 apart, so 19.6 from the first to the last
    long, wide, height = 22.6, 2.88, 1.45                # sheet: A, body, D
    housing = box(-long / 2, long / 2, -wide / 2, wide / 2, 0.03, height)
    # Scaled: between its two ends the wall is lower by 0.2, and a ditch goes around a middle island. The plug enters the ditch.
    housing = housing.cut(box(-10.3, 10.3, -2, 2, height - 0.2, 2))
    # A block without its middle, which stays as the island.
    ditch = box(-10.35, 10.35, -1.08, 1.08, 0.4, 2).cut(box(-10.0, 10.0, -0.5, 0.5, 0, height - 0.25))
    housing = housing.cut(ditch)
    # Photo: the entry is bevelled at the two ends, which guide the plug.
    for side in (-1, 1):
        wedge = Part.Face(Part.makePolygon([Vector(side * x, -1.25, z) for x, z in ((10.3, 1.0), (10.95, 1.5), (10.3, 1.5), (10.3, 1.0))]))
        housing = housing.cut(wedge.extrude(Vector(0, 2.5, 0)))
    # Scaled: slots of the island, seen on the top view between the two suction areas.
    slots = [box(x - 0.1, x + 0.1, -0.22, 0.22, 1.0, 2) for x in [0.45 * i for i in range(-7, 8)]]
    slots += [box(x - 1.0, x + 1.0, -0.2, 0.2, 1.0, 2) for x in (-4.9, 4.9)]
    housing = housing.cut(slots)
    contacts = []
    for i in range(count):
        x = (i - (count - 1) / 2) * pitch
        for side in (-1, 1):
            # Sheet: 0.12 wide, tails 3.38 apart. Scaled: one strip goes from the tail over the wall, down and up again on the island.
            path = [(1.69, 0), (1.44, 0), (1.44, 0.95), (1.06, 0.95), (1.06, 0.42), (0.52, 0.42), (0.52, 1.1), (0.62, 1.1), (0.62, 0.52),
                    (0.96, 0.52), (0.96, 1.05), (1.52, 1.05), (1.52, 0.1), (1.69, 0.1)]
            corners = [Vector(x - 0.06, side * y, z) for y, z in path]
            contacts.append(Part.Face(Part.makePolygon([*corners, corners[0]])).extrude(Vector(0.12, 0, 0)))
    # A simple group: the contacts do not touch each other, so there is nothing to join.
    return [("housing", housing, BLACK), ("contacts", Part.makeCompound(contacts), GOLD)]


def qj_battery_holder():
    """Q&J CR2032-BS-6-1, holder for a CR2032, drawing QJ.BS-6. Origin: centre of the part; "+" is towards +x.

    The springs are drawn bent, as with a cell: put the model Battery_CR2032 at the same place, 1.9 mm higher.
    """
    height, floor = 5.5, 1.5                             # sheet: 5.5; the floor is scaled
    corner = prism([(-11.05, -8), (11.05, -8), (11.05, 6.6), (9.65, 8), (-11.05, 8)], 0, height)     # sheet: 22.1 x 16; cut corner scaled
    ears = box(-14.25, 14.25, -3.55, 3.55, 0, height)    # sheet: 28.5; width scaled
    housing = union([corner, ears]).cut(cylinder(0, 0, floor, height + 1, 10.15))    # sheet: a cell of 20
    # Scaled: openings of the floor, which leave two bridges; passages of the springs through the ears.
    openings = []
    # One oval is drawn, then mirrored to the other corners. The passages of the spring are made once for each side.
    for sx in (-1, 1):
        for sy in (-1, 1):
            oval = union([box(4.9, 8.0, 4.2, 6.7, -1, floor + 1), cylinder(4.9, 5.45, -1, floor + 1, 1.25), cylinder(8.0, 5.45, -1, floor + 1, 1.25)])
            mirrored = oval if sx > 0 else oval.mirror(Vector(0, 0, 0), Vector(1, 0, 0))
            openings.append(mirrored if sy > 0 else mirrored.mirror(Vector(0, 0, 0), Vector(0, 1, 0)))
        openings += [box(*sorted((sx * 8.9, sx * 10.9)), -2.0, 2.0, 0.4, height + 1), box(*sorted((sx * 12.9, sx * 14.3)), -2.0, 2.0, -1, height - 0.9),
                     box(*sorted((sx * 10.8, sx * 14.3)), -2.0, 2.0, height - 0.9, height + 1)]
    # Sheet: "+" and "-" in circles, hollow, on two corners.
    marks = [cylinder(x, y, height - 0.15, height + 1, 0.95).cut(cylinder(x, y, 0, height + 2, 0.8)) for x, y in ((9.6, -6.4), (-9.6, 6.4))]
    marks += [box(9.05, 10.15, -6.5, -6.3, height - 0.15, height + 1), box(9.5, 9.7, -6.95, -5.85, height - 0.15, height + 1),
              box(-10.15, -9.05, 6.3, 6.5, height - 0.15, height + 1)]
    housing = housing.cut([*openings, *marks])

    def spring(path, wide):
        """A strip of 0.15 (sheet) that follows `path`, a list of (x, z)."""
        pieces = []
        for (xa, za), (xb, zb) in zip(path, path[1:]):
            # Half of the thickness. Each piece is longer by this at both ends, so that two pieces overlap in a bend.
            along = Vector(xb - xa, 0, zb - za).normalize() * 0.075
            across = Vector(-along.z, 0, along.x)
            a, b = Vector(xa, -wide / 2, za) - along, Vector(xb, -wide / 2, zb) + along
            ring = [a + across, b + across, b - across, a - across]
            pieces.append(Part.Face(Part.makePolygon([*ring, ring[0]])).extrude(Vector(0, wide, 0)))
        return union(pieces)
    # Sheet: tails 31.3 apart, 3.5 wide. Scaled: from the tail the strip climbs outside the ear, passes over it and comes back to the cell.
    plus = spring([(15.57, 0.075), (13.3, 0.075), (13.3, 4.7), (10.6, 4.7), (10.5, 1.2), (10.12, 3.3), (10.45, 4.3)], 3.5)
    minus = spring([(-15.57, 0.075), (-13.3, 0.075), (-13.3, 4.7), (-10.6, 4.7), (-10.5, 0.7), (-9.2, 0.7), (-8.9, 1.62), (-3.2, 1.8)], 3.5)
    slit = box(-6.2, -3.0, -0.5, 0.5, 1.0, 2.5)          # sheet: the end of the lower spring is a fork
    return [("housing", housing, WHITE), ("contact_plus", plus, TIN), ("contact_minus", minus.cut(slit), TIN)]


def cell_cr2032():
    """Lithium cell CR2032, sizes of IEC 60086-3: 20 x 3.2 mm. Origin: centre of its lower side, the negative one, on z = 0."""
    can = cylinder(0, 0, 0.35, 3.2, 10.0)
    # Two radii, large at the top and small at the bottom: the height of an edge tells which one it is.
    can = can.makeFillet(0.5, [e for e in can.Edges if isinstance(e.Curve, Part.Circle) and e.CenterOfMass.z > 3])
    can = can.makeFillet(0.25, [e for e in can.Edges if isinstance(e.Curve, Part.Circle) and e.CenterOfMass.z < 0.4])
    cap = cylinder(0, 0, 0, 0.5, 8.6)
    cap = cap.makeFillet(0.25, [e for e in cap.Edges if isinstance(e.Curve, Part.Circle) and e.CenterOfMass.z < 0.1])
    seal = cylinder(0, 0, 0.3, 0.45, 9.1)
    texts = []
    for text, x, y, size, length in (("+", -1.3, 4.2, 2.6, 2.6), ("CR2032", -5.6, -0.9, 2.2, 11.2), ("3V", -1.9, -5.2, 2.0, 3.8)):
        shape = printed(text, size, length)
        # A little above the metal, or the two colours would flicker.
        shape.translate(Vector(x, y, 3.2 + 0.01))
        texts.append(shape)
    # The can is open at the bottom for the seal and the cap, and the seal is cut by the cap: no two solids in one
    # place.
    return [("can", can.cut(cylinder(0, 0, 0, 0.45, 9.1)), CELL_NICKEL), ("cap", cap, CELL_NICKEL), ("seal", seal.cut(cap), DARK),
            ("print_type", Part.makeCompound(texts), ENGRAVED)]


def hanrun_network():
    """Hanrun HR911130A, RJ45 with its transformers and two LED, page 2. Origin: middle of the two posts; the opening is towards -y."""
    half, front, back, height = 8.02, -10.92, 10.38, 13.5     # sheet: 16.04 x 21.30 x 13.50
    metal = 0.25
    shield = box(-half, half, front, back, 0.35, height)
    shield = shield.makeFillet(0.35, [*edges_along(shield, Vector(0, 1, 0), lambda m: m.z > 13), *edges_along(shield, Vector(0, 0, 1), lambda m: m.y > 10)])
    # The inside is removed down to the board: the shield has no bottom.
    shield = shield.cut(box(-half + metal, half - metal, front + metal, back - metal, 0, height - metal))
    window = box(-6.55, 6.55, front - 1, front + 1, 0, 11.9)                                 # scaled on the front view
    shield = shield.cut(window)
    # Sheet, side view: the rear plate is folded over the two sides, and a square boss holds it.
    for side in (-1, 1):
        flap = box(*sorted((side * half, side * (half + 0.2))), 7.2, back, 0.6, height - 0.6)
        boss = box(*sorted((side * half, side * (half + 0.35))), 8.0, 9.1, 1.9, 3.0)
        shield = shield.fuse([flap, boss])
    # Sheet: shield legs 15.49 apart, 3.05 behind the posts, at least 3.05 long.
    tabs = [leg(side * 7.745, 3.05, 0.3, 1.3, 1.0, -3.05, 0.4) for side in (-1, 1)]

    # A full block behind the front plate. The openings are cut in it afterwards.
    core = box(-half + metal, half - metal, front + 0.12, back - metal, 0, height - metal)
    # Scaled on the front view: room of the plug (11.8 wide), then two steps for its clip, which is on the side of the board.
    room = [box(-5.9, 5.9, front - 1, 1.6, 3.7, 11.3), box(-3.4, 3.4, front - 1, 0.5, 2.4, 3.8), box(-2.05, 2.05, front - 1, 0.5, 1.2, 2.5)]
    lamps = [box(x - 1.35, x + 1.35, front - 1, front + 3, 0.95, 2.75) for x in (-5.2, 5.2)]
    # The three last blocks leave the room of the front plate, above the window and on its two sides.
    core = core.cut([*room, *lamps, box(-half, half, front - 1, front + metal, 11.9, height), box(-half, -6.5, front - 1, front + metal, 0, height),
                     box(6.5, half, front - 1, front + metal, 0, height)])
    posts = []
    for x in (-5.715, 5.715):                            # sheet: holes of 3.25; the post is slit so that it can bend
        post = cylinder(x, 0, -3.4, 0.1, 1.55)
        post = post.makeChamfer(0.5, [e for e in post.Edges if isinstance(e.Curve, Part.Circle) and e.CenterOfMass.z < -3])
        posts.append(post.cut([box(x - 0.3, x + 0.3, -2, 2, -4, -0.8)]))
    parts = [("body", union([core, *posts]), BLACK), ("shield", union([shield, *tabs]), NICKEL)]
    # Photo: inside, two leaves of the shield touch the shell of the plug.
    leaves = [box(*sorted((side * 5.9, side * 5.55)), front + 0.6, front + 5.5, 7.0, 9.4) for side in (-1, 1)]
    parts.append(("leaves", Part.makeCompound(leaves), NICKEL))
    wires = []
    for i in range(8):                                   # sheet: eight contacts; 1.02 apart is the standard of the RJ45 plug
        x = (i - 3.5) * 1.02
        path = [(front + 1.6, 11.32), (front + 2.1, 11.32), (0.2, 8.2), (0.0, 8.0), (front + 1.9, 10.95), (front + 1.6, 10.95)]
        corners = [Vector(x - 0.17, y, z) for y, z in path]
        wires.append(Part.Face(Part.makePolygon([*corners, corners[0]])).extrude(Vector(0.34, 0, 0)))
    parts.append(("contacts", Part.makeCompound(wires), GOLD))
    # Sheet: seen from the opening, green on the left and yellow on the right.
    parts += [("led_green", box(-6.5, -3.9, front + 0.05, front + 2.9, 1.0, 2.7), LED_GREEN), ("led_yellow", box(3.9, 6.5, front + 0.05, front + 2.9, 1.0, 2.7), LED_YELLOW)]
    # Two rows of five, shifted by half a pitch, then the four legs at the front.
    legs = [leg(-5.715 + 2.54 * i, 8.89, 0.45, 0.45, 0.1, -3.05, 0.15) for i in range(5)]
    legs += [leg(-4.445 + 2.54 * i, 6.35, 0.45, 0.45, 0.1, -3.05, 0.15) for i in range(5)]
    legs += [leg(x, -4.9, 0.5, 0.5, 0.1, -3.05, 0.15) for x in (-6.625, -4.085, 4.085, 6.625)]
    parts.append(("legs", Part.makeCompound(legs), TIN))
    mark = printed("HR911130A", 1.6, 12.0)
    mark.translate(Vector(-6.0, -1.0, height + 0.01))
    parts.append(("print_type", mark, ENGRAVED))
    return parts


def lailan_usb():
    """LAILAN LAIL-TYPE-A-4P-06Y-ZC, USB-A that looks up. Origin: middle of the four contacts; the legs of the shell are towards -y."""
    height, metal = 13.8, 0.3                            # sheet: 13.80; metal: half of 13.10 - 12.50
    low, high = -4.0, 1.72                               # sheet: contacts 2.40 + 1.60 from the side of the legs; 5.12 inside
    middle = (low + high) / 2
    shell = box(-6.55, 6.55, low, high, 0.2, height)
    shell = shell.makeFillet(0.6, edges_along(shell, Vector(0, 0, 1)))
    # Sheet: lips of 14.50 and 7.20, each on its own side, so the corners stay free. They are bent outwards to guide the plug.
    lips = [box(-5.7, 5.7, middle - 3.6, middle + 3.6, height - metal, height), box(-7.25, 7.25, middle - 1.83, middle + 1.83, height - metal, height)]
    shell = shell.fuse([lip.makeFillet(0.25, edges_along(lip, Vector(0, 0, 1))) for lip in lips])
    # A tube open at both ends: the insulator closes it from below.
    shell = shell.cut(box(-6.25, 6.25, low + metal, high - metal, -1, height + 1))
    springs = []
    for x in (-3.15, 3.15):                              # scaled: windows of 3.7 x 6.4 on both large sides
        shell = shell.cut(box(x - 1.85, x + 1.85, low - 1, high + 1, 6.2, 12.6))
        for y, inwards in ((low, 1), (high, -1)):
            # The leaf starts at the bottom of the window, enters the opening by 0.6 and comes back: it holds the plug.
            path = [(0, 6.0), (0.6, 10.6), (0.1, 12.0), (0.35, 12.0), (0.9, 10.6), (0.3, 6.0)]
            corners = [Vector(x - 1.1, y + inwards * d, z) for d, z in path]
            springs.append(Part.Face(Part.makePolygon([*corners, corners[0]])).extrude(Vector(2.2, 0, 0)))
    for side in (-1, 1):                                 # scaled: one smaller window on each narrow side
        shell = shell.cut(box(*sorted((side * 6.0, side * 7.0)), middle - 1.6, middle + 1.6, 6.2, 11.9))
        path = [(6.55, 6.0), (5.95, 10.2), (6.4, 11.4), (6.15, 11.4), (5.65, 10.2), (6.25, 6.0)]
        corners = [Vector(side * x, middle - 1.0, z) for x, z in path]
        springs.append(Part.Face(Part.makePolygon([*corners, corners[0]])).extrude(Vector(0, 2.0, 0)))
        # Sheet: legs 15.30 apart at their widest, 1.70 under the board, 4.00 long. This elbow holds the part before soldering.
        path = [(6.25, 1.6), (6.25, 0.0), (7.35, -1.7), (6.3, -4.0), (6.6, -4.0), (7.65, -1.7), (6.55, 0.0), (6.55, 1.6)]
        corners = [Vector(side * x, -3.2, z) for x, z in path]
        springs.append(Part.Face(Part.makePolygon([*corners, corners[0]])).extrude(Vector(0, 1.6, 0)))
    shell = shell.fuse(springs)

    # A little smaller than the inside of the shell, so that the two solids do not touch.
    inner = box(-6.2, 6.2, low + metal + 0.02, high - metal - 0.02, 0, 2.6)
    tongue = box(-5.55, 5.55, -0.95, 0.75, 2.5, 12.9)    # sheet: 11.10; its place in the opening is scaled
    tongue = tongue.makeChamfer(0.35, edges_along(tongue, Vector(1, 0, 0), lambda m: m.z > 12.8))
    contacts = []
    for i, x in enumerate((-3.5, -1.0, 1.0, 3.5)):       # sheet: 2.00 and 7.00
        # Each contact lies in a groove of the tongue, and stands out of it by 0.15.
        tongue = tongue.cut(box(x - 0.55, x + 0.55, -1.0, -0.8, 2.6, 12.2))
        # The two outer contacts (5 V and ground) touch first: this is the rule of USB, not a dimension of this drawing.
        contacts += [box(x - 0.5, x + 0.5, -1.1, -0.82, 2.6, 12.1 if i in (0, 3) else 11.1), leg(x, 0, 0.65, 0.25, 0.1, -3.0, 0.2)]
    return [("shell", shell, NICKEL), ("insulator", union([inner, tongue]), WHITE), ("contacts", Part.makeCompound(contacts), GOLD)]


# {name of the file: function that draws it}. The names are built like those of KiCad: kind, maker, sizes.
# A board finds its model by this name: a new name breaks the boards that use the old one.
MODELS = {
    "LCD_Waveshare_1.54inch_240x240_SKU18079": waveshare_display,
    "KEFA_KF7.62-3P_1x03_P7.62mm_Barrier": kefa_terminal,
    "Relay_SPST_Hongfa_HF32FV-G": hongfa_relay,
    "C_Film_KYET_CBB22_L22.5mm_W8.5mm_H16.0mm_P20.00mm": kyet_capacitor,
    "L_CommonMode_KEMET_SC-05-100_Vertical": kemet_choke,
    "L_Bourns_1140_D38.1mm_H26.2mm_P29.21mm": bourns_choke,
    "Fuse_Walter_2010_8.5x4.0mm_P5.08mm": walter_fuse,
    "Fuseholder_XFCN_BLX-A-B_5x20mm_P22.30mm_Closed": xfcn_fuse_holder,
    "SW_Push_1P1T_XKB_TS-1187A": xkb_button,
    "Hirose_DF40C-100DS-0.4V_2x50_P0.4mm": hirose_receptacle,
    "BatteryHolder_QJ_CR2032-BS-6-1_1x2032": qj_battery_holder,
    "Battery_CR2032": cell_cr2032,
    "RJ45_Hanrun_HR911130A_Horizontal": hanrun_network,
    "USB_A_LAILAN_LAIL-TYPE-A-4P-06Y-ZC_Vertical": lailan_usb,
}


def write(name, parts):
    """Writes one model as a coloured STEP file, after checking that every shape is a closed solid (or a face, for a print)."""
    document = FreeCAD.newDocument("model")
    objects = []
    for label, shape, colour in parts:
        # A failed operation of the CAD kernel often gives an empty or open shape instead of an error.
        # The prints are the only shapes that are flat on purpose.
        flat = label.startswith("print_")
        if not shape.isValid() or not shape.Faces or (not flat and (not shape.Solids or shape.Volume <= 0)):
            raise ValueError(f"{name}: {label} is not a valid solid")
        item = document.addObject("Part::Feature", label)
        item.Shape = shape
        item.ViewObject.ShapeColor = colour
        objects.append(item)
    document.recompute()
    path = os.path.abspath(os.path.join(OUTPUT, f"{name}.step"))
    ImportGui.export(objects, path)
    # Otherwise the shapes of all the models stay in memory until the end.
    FreeCAD.closeDocument(document.Name)
    # FreeCAD writes the hour and the path of the computer: this repository is public, so they are removed. Two runs still give files that
    # differ, because FreeCAD lists the colours in any order; the shapes are the same. Draw only the model that you changed.
    with open(path, encoding="utf-8") as file:
        text = file.read()
    text = re.sub(r"FILE_NAME\(.*?\);", f"FILE_NAME('{name}.step','',('SCTG Development'),(''),'','','');", text, count=1, flags=re.S)
    with open(path, "w", encoding="utf-8") as file:
        file.write(text)
    # Printed to be compared with the data sheet: a wrong sign or a wrong origin is seen at once.
    bounds = Part.makeCompound([shape for _, shape, _ in parts]).BoundBox
    print(f"{name}: x {bounds.XMin:.2f}..{bounds.XMax:.2f}  y {bounds.YMin:.2f}..{bounds.YMax:.2f}  z {bounds.ZMin:.2f}..{bounds.ZMax:.2f}",
          f"{os.path.getsize(path) // 1024} KB", flush=True)


if __name__ == "__main__":
    # An unknown name stops the script with a KeyError, after the models asked before it.
    chosen = sys.argv[1:] or list(MODELS)
    for wanted in chosen:
        write(wanted, MODELS[wanted]())
    # Closing the invisible window the usual way may wait for ever for an answer about unsaved documents.
    sys.stdout.flush()
    os._exit(0)
