/**
 * Ear-clipping triangulation of polygons with holes.
 *
 * Holes are joined to the outer ring by a zero-width bridge, then the single
 * resulting ring is clipped ear by ear. Unlike a Delaunay triangulation of the
 * boundary points, this never adds a vertex on a boundary edge, so a planar face
 * keeps exactly the vertices of its edges and meets its neighbours without
 * T-junctions. The algorithm follows the well-known earcut design (hole bridging
 * from the leftmost hole point, strict ears first, collinear clean-up when
 * stalled) without the z-order acceleration, which faces of CAD models do not need.
 */
import type { Vec2 } from './types';

interface RingNode {
  /** Index into the caller's vertex list (bridge vertices appear twice). */
  i: number;
  x: number;
  y: number;
  prev: RingNode;
  next: RingNode;
  /** Z-order (Morton) code of the position, for the spatial index of large polygons. */
  z: number;
  prevZ: RingNode | null;
  nextZ: RingNode | null;
}

/** Twice the signed area of a ring: positive for counter-clockwise. */
function ringArea(uv: readonly Vec2[], start: number, end: number): number {
  let sum = 0;
  for (let i = start, j = end - 1; i < end; j = i++) sum += (uv[j][0] - uv[i][0]) * (uv[i][1] + uv[j][1]);
  return sum;
}

function makeNode(i: number, x: number, y: number): RingNode {
  return { i, x, y, prev: undefined as unknown as RingNode, next: undefined as unknown as RingNode, z: 0, prevZ: null, nextZ: null };
}

function insertNode(i: number, uv: Vec2, last: RingNode | undefined): RingNode {
  const node = makeNode(i, uv[0], uv[1]);
  if (!last) {
    node.prev = node;
    node.next = node;
  } else {
    node.next = last.next;
    node.prev = last;
    last.next.prev = node;
    last.next = node;
  }
  return node;
}

function removeNode(node: RingNode): void {
  node.next.prev = node.prev;
  node.prev.next = node.next;
  if (node.prevZ) node.prevZ.nextZ = node.nextZ;
  if (node.nextZ) node.nextZ.prevZ = node.prevZ;
}

function equal(a: RingNode, b: RingNode): boolean {
  return a.x === b.x && a.y === b.y;
}

/** Builds a circular list of vertices `start..end-1`, oriented counter-clockwise or clockwise. */
function linkedList(uv: readonly Vec2[], start: number, end: number, counterClockwise: boolean): RingNode | null {
  let last: RingNode | undefined;
  if (counterClockwise === ringArea(uv, start, end) > 0) {
    for (let i = start; i < end; i++) last = insertNode(i, uv[i], last);
  } else {
    for (let i = end - 1; i >= start; i--) last = insertNode(i, uv[i], last);
  }
  if (last && equal(last, last.next)) {
    removeNode(last);
    last = last.next;
  }
  return last ?? null;
}

/** Cross product of (b - a) x (c - a): positive when a, b, c turn counter-clockwise. */
function turn(a: RingNode, b: RingNode, c: RingNode): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

/** Removes duplicate and collinear vertices. Returns a surviving node, or null when nothing is left. */
function filterPoints(start: RingNode | null, end?: RingNode): RingNode | null {
  if (!start) return start;
  let stop = end ?? start;
  let p = start;
  let again: boolean;
  do {
    again = false;
    if (equal(p, p.next) || turn(p.prev, p, p.next) === 0) {
      removeNode(p);
      p = stop = p.prev;
      if (p === p.next) return null;
      again = true;
    } else {
      p = p.next;
    }
  } while (again || p !== stop);
  return stop;
}

function pointInTriangle(px: number, py: number, a: RingNode, b: RingNode, c: RingNode): boolean {
  const d1 = (b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x);
  const d2 = (c.x - b.x) * (py - b.y) - (c.y - b.y) * (px - b.x);
  const d3 = (a.x - c.x) * (py - c.y) - (a.y - c.y) * (px - c.x);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

/** A strictly convex corner whose triangle contains no reflex vertex of the ring. */
function isEar(ear: RingNode): boolean {
  const a = ear.prev, b = ear, c = ear.next;
  if (turn(a, b, c) <= 0) return false;
  for (let p = c.next; p !== a; p = p.next) {
    if ((p.x === a.x && p.y === a.y) || (p.x === b.x && p.y === b.y) || (p.x === c.x && p.y === c.y)) continue;
    if (pointInTriangle(p.x, p.y, a, b, c) && turn(p.prev, p, p.next) <= 0) return false;
  }
  return true;
}

/** Interleaves the 15-bit scaled coordinates into a Morton code. */
function zOrder(x: number, y: number, minX: number, minY: number, invSize: number): number {
  let xi = ((x - minX) * invSize) | 0;
  let yi = ((y - minY) * invSize) | 0;
  xi = (xi | (xi << 8)) & 0x00ff00ff;
  xi = (xi | (xi << 4)) & 0x0f0f0f0f;
  xi = (xi | (xi << 2)) & 0x33333333;
  xi = (xi | (xi << 1)) & 0x55555555;
  yi = (yi | (yi << 8)) & 0x00ff00ff;
  yi = (yi | (yi << 4)) & 0x0f0f0f0f;
  yi = (yi | (yi << 2)) & 0x33333333;
  yi = (yi | (yi << 1)) & 0x55555555;
  return xi | (yi << 1);
}

/** Merge sort of the z-linked list (by `z`), returning its head. */
function sortLinked(head: RingNode | null): RingNode | null {
  let list = head;
  let size = 1;
  let merges: number;
  do {
    let p = list;
    list = null;
    let tail: RingNode | null = null;
    merges = 0;
    while (p) {
      merges++;
      let q: RingNode | null = p;
      let pSize = 0;
      for (let i = 0; i < size; i++) {
        pSize++;
        q = q.nextZ;
        if (!q) break;
      }
      let qSize = size;
      while (pSize > 0 || (qSize > 0 && q)) {
        let e: RingNode;
        if (pSize !== 0 && (qSize === 0 || !q || p!.z <= q.z)) {
          e = p!;
          p = p!.nextZ;
          pSize--;
        } else {
          e = q!;
          q = q!.nextZ;
          qSize--;
        }
        if (tail) tail.nextZ = e;
        else list = e;
        e.prevZ = tail;
        tail = e;
      }
      p = q;
    }
    if (tail) tail.nextZ = null;
    size *= 2;
  } while (merges > 1);
  return list;
}

/** Builds the z-order index of the ring: each node knows its neighbours along the Morton curve. */
function indexCurve(start: RingNode, minX: number, minY: number, invSize: number): void {
  let p = start;
  do {
    p.z = zOrder(p.x, p.y, minX, minY, invSize);
    p.prevZ = p.prev;
    p.nextZ = p.next;
    p = p.next;
  } while (p !== start);
  p.prevZ!.nextZ = null;
  p.prevZ = null;
  sortLinked(p);
}

/** Same test as {@link isEar}, but only looks at the vertices whose z-order falls in the triangle's box. */
function isEarHashed(ear: RingNode, minX: number, minY: number, invSize: number): boolean {
  const a = ear.prev, b = ear, c = ear.next;
  if (turn(a, b, c) <= 0) return false;
  const x0 = Math.min(a.x, b.x, c.x), y0 = Math.min(a.y, b.y, c.y);
  const x1 = Math.max(a.x, b.x, c.x), y1 = Math.max(a.y, b.y, c.y);
  const minZ = zOrder(x0, y0, minX, minY, invSize);
  const maxZ = zOrder(x1, y1, minX, minY, invSize);
  const blocks = (p: RingNode): boolean =>
    p !== a && p !== c && p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1 &&
    !((p.x === a.x && p.y === a.y) || (p.x === b.x && p.y === b.y) || (p.x === c.x && p.y === c.y)) &&
    pointInTriangle(p.x, p.y, a, b, c) && turn(p.prev, p, p.next) <= 0;
  let p = ear.prevZ;
  let n = ear.nextZ;
  while (p && p.z >= minZ && n && n.z <= maxZ) {
    if (blocks(p) || blocks(n)) return false;
    p = p.prevZ;
    n = n.nextZ;
  }
  while (p && p.z >= minZ) {
    if (blocks(p)) return false;
    p = p.prevZ;
  }
  while (n && n.z <= maxZ) {
    if (blocks(n)) return false;
    n = n.nextZ;
  }
  return true;
}

/**
 * Clips ears until the ring is exhausted.
 *
 * @returns false when no ear can be found even after removing collinear points
 *   (self-touching polygon): the caller falls back to another method.
 */
function clipEars(start: RingNode | null, triangles: number[], index?: { minX: number; minY: number; invSize: number }): boolean {
  if (!start) return true;
  if (index) indexCurve(start, index.minX, index.minY, index.invSize);
  let ear: RingNode = start;
  let cleaned = false;
  let stop: RingNode = ear;
  while (ear.prev !== ear.next) {
    const prev = ear.prev;
    const next = ear.next;
    if (index ? isEarHashed(ear, index.minX, index.minY, index.invSize) : isEar(ear)) {
      triangles.push(prev.i, ear.i, next.i);
      removeNode(ear);
      ear = next.next;
      stop = next.next;
      continue;
    }
    ear = next;
    if (ear === stop) {
      if (cleaned) return false;
      cleaned = true;
      const filtered = filterPoints(ear);
      if (!filtered) return true;
      ear = filtered;
      stop = filtered;
    }
  }
  return true;
}

/** Splits the ring in two at a and b, creating the bridge. Returns the node of the new ring that follows b. */
function splitPolygon(a: RingNode, b: RingNode): RingNode {
  const a2 = makeNode(a.i, a.x, a.y);
  const b2 = makeNode(b.i, b.x, b.y);
  const an = a.next;
  const bp = b.prev;
  a.next = b;
  b.prev = a;
  a2.next = an;
  an.prev = a2;
  b2.next = a2;
  a2.prev = b2;
  bp.next = b2;
  b2.prev = bp;
  return b2;
}

/** Outer ring vertex that sees the leftmost point of `hole` (earcut's bridge search). */
function findHoleBridge(hole: RingNode, outer: RingNode): RingNode | null {
  let p = outer;
  const hx = hole.x;
  const hy = hole.y;
  let qx = -Infinity;
  let m: RingNode | null = null;

  // Cast a ray to the left from the hole point and find the nearest crossed segment.
  do {
    if (equal(hole, p)) return p;
    if (hy <= p.y && hy >= p.next.y && p.next.y !== p.y) {
      const x = p.x + ((hy - p.y) * (p.next.x - p.x)) / (p.next.y - p.y);
      if (x <= hx && x > qx) {
        qx = x;
        m = p.x < p.next.x ? p : p.next;
        if (x === hx) return m;
      }
    }
    p = p.next;
  } while (p !== outer);
  if (!m) return null;

  // Prefer a reflex vertex inside the triangle (hole point, crossing, m): it blocks the view.
  const stop = m;
  const mx = m.x;
  let tanMin = Infinity;
  p = m;
  const tip = makeNode(-1, qx, hy);
  const hp = makeNode(-1, hx, hy);
  const mn = makeNode(-1, mx, m.y);
  do {
    if (hx >= p.x && p.x >= mx && hx !== p.x && pointInTriangle(p.x, p.y, hp, mn, tip)) {
      const tan = Math.abs(hy - p.y) / (hx - p.x);
      if (tan < tanMin || (tan === tanMin && p.x > m.x)) {
        m = p;
        tanMin = tan;
      }
    }
    p = p.next;
  } while (p !== stop);
  return m;
}

/**
 * Triangulates a polygon with holes.
 *
 * @param uv All vertices, rings concatenated: the outer ring first, then the holes.
 * @param ringStarts Start index of each ring, followed by `uv.length`
 *   (`[0, n0, n0 + n1, ...]`).
 * @returns Flat triangle indices into `uv`, or null when the polygon could not be
 *   triangulated (degenerate or self-touching).
 */
export function triangulateWithHoles(uv: readonly Vec2[], ringStarts: readonly number[]): number[] | null {
  const triangles: number[] = [];
  let outer = linkedList(uv, ringStarts[0], ringStarts[1], true);
  if (!outer || outer.next === outer.prev) return null;

  const holes: RingNode[] = [];
  for (let r = 1; r + 1 < ringStarts.length; r++) {
    const ring = linkedList(uv, ringStarts[r], ringStarts[r + 1], false);
    if (!ring || ring === ring.next) continue;
    // Leftmost vertex of the hole: where the bridge starts.
    let leftmost = ring;
    for (let p = ring.next; p !== ring; p = p.next) if (p.x < leftmost.x || (p.x === leftmost.x && p.y < leftmost.y)) leftmost = p;
    holes.push(leftmost);
  }
  holes.sort((a, b) => a.x - b.x);

  for (const hole of holes) {
    const bridge = findHoleBridge(hole, outer);
    if (!bridge) return null;
    const reverse = splitPolygon(bridge, hole);
    filterPoints(reverse, reverse.next);
    outer = filterPoints(bridge, bridge.next) ?? outer;
  }
  // Past a few dozen vertices the O(n^2) ear test is replaced by the z-order index.
  let index: { minX: number; minY: number; invSize: number } | undefined;
  if (uv.length > 80) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of uv) {
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    }
    const size = Math.max(maxX - minX, maxY - minY);
    if (size > 0) index = { minX, minY, invSize: 32767 / size };
  }
  return clipEars(outer, triangles, index) ? triangles : null;
}
