import type { CanvasScene, Point } from './types';

/** Alternating x, y samples in canvas coordinates. Pressure, if present, is one byte per pair. */
export interface InkStroke { color: string; width: number; points: number[]; pressure?: number[] }
type FixedStroke = Omit<InkStroke, 'pressure'>;
interface InkLayer { version: 1; strokes: FixedStroke[] }
interface PressureLayer { version: 1; strokes: Record<string, (string | null)[]> }
type InkScene = Pick<CanvasScene, 'jsonCanvas'>;

export const MAX_INK_STROKES = 10_000;
export const MAX_INK_STROKE_POINTS = 8_192;
export const MAX_INK_POINTS = 100_000;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

/** Check size before the generic JSON Canvas extension copier traverses the coordinates. */
export function validateInk(value: unknown, drawing = false): asserts value is InkLayer {
  if (!record(value)) throw new Error('手写数据格式无效');
  if (value.version !== 1) throw new Error('不支持此手写数据版本，请更新插件');
  if (!Array.isArray(value.strokes) || Object.keys(value).some(key => key !== 'version' && key !== 'strokes')) throw new Error('手写数据格式无效');
  if (value.strokes.length > MAX_INK_STROKES) throw new Error(`手写笔画超过 ${MAX_INK_STROKES} 条，未截断原数据`);
  let total = 0;
  for (const stroke of value.strokes) {
    if (!record(stroke) || Object.keys(stroke).some(key => key !== 'color' && key !== 'width' && key !== 'points' && !(drawing && key === 'pressure'))) throw new Error('手写笔画格式无效');
    const { color, width, points, pressure } = stroke;
    if (typeof color !== 'string' || !/^#[a-f0-9]{6}$/i.test(color)) throw new Error('手写颜色必须是 #RRGGBB');
    if (typeof width !== 'number' || !Number.isFinite(width) || width < 1 || width > 32) throw new Error('手写笔宽须在 1 至 32 之间');
    if (!Array.isArray(points) || !points.length || points.length % 2) throw new Error('手写笔画须包含成对的坐标');
    if (points.length > MAX_INK_STROKE_POINTS * 2) throw new Error(`单条手写笔画超过 ${MAX_INK_STROKE_POINTS} 个点，未截断原数据`);
    total += points.length / 2;
    if (total > MAX_INK_POINTS) throw new Error(`手写点总数超过 ${MAX_INK_POINTS}，未截断原数据`);
    for (const coordinate of points) {
      if (!Number.isFinite(coordinate) || Math.abs(coordinate) > 10_000_000) throw new Error('手写坐标无效或超出画布范围');
    }
    if (pressure !== undefined) {
      if (!Array.isArray(pressure) || pressure.length !== points.length / 2) throw new Error('手写压感须与坐标一一对应');
      for (const sample of pressure) {
        if (!Number.isInteger(sample) || sample < 0 || sample > 255) throw new Error('手写压感须为 0 至 255 的整数');
      }
    }
  }
}

function validSamples(value: unknown, count: number): boolean {
  if (typeof value !== 'string' || value.length !== Math.ceil(count / 3) * 4) return false;
  try {
    const bytes = atob(value);
    return bytes.length === count && btoa(bytes) === value;
  } catch { return false; }
}

/** Older builds can delete or move strokes without updating the pressure extension. */
export function validateInkExtensions(extra: Record<string, unknown>): void {
  if (Object.hasOwn(extra, 'pagescapeInk')) validateInk(extra.pagescapeInk);
  if (!Object.hasOwn(extra, 'pagescapeInkPressure')) return;
  const layer = extra.pagescapeInkPressure;
  if (!record(layer) || layer.version !== 1) throw new Error('不支持此手写压感数据版本，请更新插件');
  if (!record(layer.strokes) || Object.keys(layer).some(key => key !== 'version' && key !== 'strokes')) throw new Error('手写压感数据格式无效');
  let strokes = 0, total = 0;
  for (const key of Object.keys(layer.strokes)) {
    const count = Number(/^([1-9]\d{0,3})-[0-9a-f]{16}$/.exec(key)?.[1]);
    const group = layer.strokes[key];
    if (!count || count > MAX_INK_STROKE_POINTS || !Array.isArray(group) || !group.length) throw new Error('手写压感笔画格式无效');
    strokes += group.length; total += count * group.length;
    if (strokes > MAX_INK_STROKES || total > MAX_INK_POINTS) throw new Error('手写压感数据过大，未截断原数据');
    for (const samples of group) {
      if (samples !== null && !validSamples(samples, count)) throw new Error('手写压感数据无效或长度不符');
    }
  }
}

// Matching by geometry and style lets a line retain its pressure when another
// line is erased. Use two 32-bit checksums over a fixed field order.
function strokeKey(stroke: FixedStroke): string {
  const text = JSON.stringify([stroke.color, stroke.width, stroke.points]);
  let a = 0x811c9dc5, b = 5381;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b, 33) + c;
  }
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
  return `${stroke.points.length / 2}-${hex(a)}${hex(b)}`;
}

// Committed strokes are immutable. Reuse both representations across history
// entries, so appending a line encodes only the new samples.
interface EncodedStroke { key: string; fixed: FixedStroke; samples: string | null }
const encodedInk = new WeakMap<InkStroke, EncodedStroke>();
function encodeStroke(stroke: InkStroke): EncodedStroke {
  const known = encodedInk.get(stroke);
  if (known) return known;
  const fixed = Object.hasOwn(stroke, 'pressure') ? { color: stroke.color, width: stroke.width, points: stroke.points } : stroke;
  const samples = stroke.pressure ? btoa(String.fromCharCode(...stroke.pressure)) : null;
  const encoded = { key: strokeKey(fixed), fixed, samples };
  encodedInk.set(stroke, encoded);
  return encoded;
}

const emptyInk: InkStroke[] = [];
Object.freeze(emptyInk);
const decodedInk = new WeakMap<InkLayer, { pressure: PressureLayer; strokes: InkStroke[] }>();

/** The scene is already validated by normalizeScene or setInkStrokes. */
export function inkStrokes(scene: InkScene): InkStroke[] {
  const layer = scene.jsonCanvas?.pagescapeInk as InkLayer | undefined;
  const pressure = scene.jsonCanvas?.pagescapeInkPressure as PressureLayer | undefined;
  if (!layer) return emptyInk;
  if (!pressure) return layer.strokes;
  const cached = decodedInk.get(layer);
  if (cached?.pressure === pressure) return cached.strokes;
  const strokes: InkStroke[] = layer.strokes.slice();
  const matches = new Map<string, number[]>();
  strokes.forEach((stroke, index) => {
    const { key } = encodeStroke(stroke);
    if (!pressure.strokes[key]) return;
    const indices = matches.get(key) ?? [];
    indices.push(index); matches.set(key, indices);
  });
  for (const [key, indices] of matches) {
    const group = pressure.strokes[key];
    // If an older editor removed one of several identical lines, the remaining
    // samples cannot be assigned unambiguously. Leave the group at fixed width.
    if (group.length !== indices.length) continue;
    indices.forEach((index, i) => {
      const samples = group[i];
      if (samples === null) return;
      const fixed = strokes[index];
      const stroke = { ...fixed, pressure: Array.from(atob(samples), c => c.charCodeAt(0)) };
      encodedInk.set(stroke, { key, fixed, samples });
      strokes[index] = stroke;
    });
  }
  decodedInk.set(layer, { pressure, strokes });
  return strokes;
}

export function setInkStrokes(scene: InkScene, strokes: InkStroke[]): void {
  const extra = { ...scene.jsonCanvas };
  validateInkExtensions(extra);
  const layer: InkLayer = { version: 1, strokes };
  validateInk(layer, true);
  delete extra.pagescapeInkPressure;
  if (strokes.some(stroke => Object.hasOwn(stroke, 'pressure'))) {
    const pressure: PressureLayer = { version: 1, strokes: {} };
    for (const stroke of strokes) if (stroke.pressure) pressure.strokes[encodeStroke(stroke).key] ??= [];
    layer.strokes = strokes.map(stroke => {
      const { key, fixed, samples } = encodeStroke(stroke);
      pressure.strokes[key]?.push(samples);
      return fixed;
    });
    if (Object.keys(pressure.strokes).length) {
      extra.pagescapeInkPressure = pressure;
      decodedInk.set(layer, { pressure, strokes });
    }
  }
  if (strokes.length) extra.pagescapeInk = layer;
  else delete extra.pagescapeInk;
  if (Object.keys(extra).length) scene.jsonCanvas = extra;
  else delete scene.jsonCanvas;
}

export function inkBounds(strokes: InkStroke[]): { x: number; y: number; width: number; height: number } | undefined {
  if (!strokes.length) return;
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  function include(px: number, py: number, r: number) {
    x = Math.min(x, px - r); y = Math.min(y, py - r);
    right = Math.max(right, px + r); bottom = Math.max(bottom, py + r);
  }
  for (const stroke of strokes) {
    const { width, points } = stroke;
    if (stroke.pressure) {
      walkPressure(stroke, (a, b) => { include(a.x, a.y, a.r); include(b.x, b.y, b.r); return false; });
    } else {
      for (let i = 0; i < points.length; i += 2) include(points[i], points[i + 1], width / 2);
    }
  }
  return { x, y, width: right - x, height: bottom - y };
}

/** Both the SVG and the eraser follow the same quadratic curves between sample midpoints. */
function walkStroke({ points: p }: InkStroke, visit: (x: number, y: number, sample: number, cx?: number, cy?: number) => boolean): boolean {
  if (p.length > 4) {
    if (visit((p[0] + p[2]) / 2, (p[1] + p[3]) / 2, 0)) return true;
    for (let i = 2; i < p.length - 2; i += 2) {
      if (visit((p[i] + p[i + 2]) / 2, (p[i + 1] + p[i + 3]) / 2, i / 2, p[i], p[i + 1])) return true;
    }
  }
  // A zero-length SVG line with round caps paints a dot.
  return visit(p[p.length - 2], p[p.length - 1], p.length / 2 - 1);
}

export function inkPath(stroke: InkStroke): string {
  let path = `M ${stroke.points[0]} ${stroke.points[1]}`;
  walkStroke(stroke, (x, y, _, cx, cy) => {
    path += cx === undefined ? ` L ${x} ${y}` : ` Q ${cx} ${cy} ${x} ${y}`;
    return false;
  });
  return path;
}

interface Disc extends Point { r: number }

/** Interpolate radius on the same quadratic as the pen position. The short filter
 * suppresses pressure jitter without attenuating the first or last reading. */
function walkPressure(stroke: InkStroke, visit: (a: Disc, b: Disc) => boolean): boolean {
  const { points, pressure, width } = stroke;
  const last = points.length / 2 - 1;
  function radius(i: number) {
    if (!pressure) return width / 2;
    const value = i === 0 || i === last ? pressure[i] : (pressure[i - 1] + 6 * pressure[i] + pressure[i + 1]) / 8;
    return width / 2 * (.18 + .82 * (value / 255) ** .8);
  }
  let control = radius(0);
  let current: Disc = { x: points[0], y: points[1], r: control };
  function lineTo(x: number, y: number, r: number) {
    const next = { x, y, r };
    const stop = visit(current, next);
    current = next;
    return stop;
  }
  return walkStroke(stroke, (x, y, i, cx, cy) => {
    const next = radius(Math.min(i + 1, last));
    const r = i === last ? next : (control + next) / 2;
    if (cx !== undefined && cy !== undefined) {
      const a = current;
      // Bound the midpoint error to 0.1 world units on normal input. Limit
      // subdivision for imported paths whose samples can be millions of units apart.
      const error = Math.max(Math.abs(a.x - 2 * cx + x), Math.abs(a.y - 2 * cy + y), Math.abs(a.r - 2 * control + r)) / 4;
      const steps = Math.min(12, Math.ceil(Math.sqrt(error / .1)));
      for (let k = 1; k < steps; k++) {
        const t = k / steps, u = 1 - t;
        if (lineTo(u * u * a.x + 2 * u * t * cx + t * t * x, u * u * a.y + 2 * u * t * cy + t * t * y,
          u * u * a.r + 2 * u * t * control + t * t * r)) return true;
      }
    }
    control = next;
    return lineTo(x, y, r);
  });
}

/** Each segment is the convex hull of its two pen discs. Clockwise subpaths
 * overlap with nonzero fill so joins, reversals and crossings stay solid. */
export function pressurePath(stroke: InkStroke): string {
  const n = (v: number) => Math.round(v * 10000) / 10000;
  let path = '';
  walkPressure(stroke, (a, b) => {
    const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
    if (length <= Math.abs(a.r - b.r)) {
      // A tap, a repeated sample or a radius change that contains the previous disc.
      const tip = a.r >= b.r ? a : b;
      const r = n(tip.r);
      path += `M${n(tip.x + r)} ${n(tip.y)}a${r} ${r} 0 1 1 ${-2 * r} 0a${r} ${r} 0 1 1 ${2 * r} 0Z`;
    } else {
      // The common external tangents tilt towards the smaller disc.
      const u = dx / length, v = dy / length, tilt = (a.r - b.r) / length;
      const side = Math.sqrt(1 - tilt * tilt);
      const x1 = u * tilt + v * side, y1 = v * tilt - u * side;
      const x2 = u * tilt - v * side, y2 = v * tilt + u * side;
      const ar = n(a.r), br = n(b.r);
      path += `M${n(a.x + a.r * x1)} ${n(a.y + a.r * y1)}L${n(b.x + b.r * x1)} ${n(b.y + b.r * y1)}` +
        `A${br} ${br} 0 ${b.r > a.r ? 1 : 0} 1 ${n(b.x + b.r * x2)} ${n(b.y + b.r * y2)}` +
        `L${n(a.x + a.r * x2)} ${n(a.y + a.r * y2)}` +
        `A${ar} ${ar} 0 ${a.r > b.r ? 1 : 0} 1 ${n(a.x + a.r * x1)} ${n(a.y + a.r * y1)}Z`;
    }
    return false;
  });
  return path;
}

function pointDistanceSquared(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay, lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / lengthSquared)) : 0;
  return (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2;
}

/** The eraser sweeps the entire segment between pointer events, even on fast moves. */
export function hitsInk(stroke: InkStroke, from: Point, to: Point, radius: number): boolean {
  const reach = radius + stroke.width / 2;
  const left = Math.min(from.x, to.x) - reach, right = Math.max(from.x, to.x) + reach;
  const top = Math.min(from.y, to.y) - reach, bottom = Math.max(from.y, to.y) + reach;
  const dx = to.x - from.x, dy = to.y - from.y;
  function crosses(ax: number, ay: number, bx: number, by: number) {
    const a = (ax - from.x) * dy - (ay - from.y) * dx, b = (bx - from.x) * dy - (by - from.y) * dx;
    const f = (from.x - ax) * (by - ay) - (from.y - ay) * (bx - ax), t = (to.x - ax) * (by - ay) - (to.y - ay) * (bx - ax);
    return a * b < 0 && f * t < 0;
  }
  if (stroke.pressure) return walkPressure(stroke, (a, b) => {
    if (Math.max(a.x, b.x) < left || Math.min(a.x, b.x) > right || Math.max(a.y, b.y) < top || Math.min(a.y, b.y) > bottom) return false;
    const ra = a.r + radius, rb = b.r + radius;
    if (crosses(a.x, a.y, b.x, b.y) ||
      pointDistanceSquared(a.x, a.y, from.x, from.y, to.x, to.y) <= ra * ra ||
      pointDistanceSquared(b.x, b.y, from.x, from.y, to.x, to.y) <= rb * rb) return true;
    // Check either end of the eraser sweep against the taper. Minimize
    // distance² - radius² along the segment, where both position and radius vary linearly.
    const vx = b.x - a.x, vy = b.y - a.y, dr = rb - ra, den = vx * vx + vy * vy - dr * dr;
    if (den <= 0) return false; // One disc contains the entire segment.
    function inside(p: Point) {
      const x = p.x - a.x, y = p.y - a.y, t = (x * vx + y * vy + ra * dr) / den;
      return t > 0 && t < 1 && (x - t * vx) ** 2 + (y - t * vy) ** 2 <= (ra + t * dr) ** 2;
    }
    return inside(from) || inside(to);
  });
  function hit(ax: number, ay: number, bx: number, by: number, cx = (ax + bx) / 2, cy = (ay + by) / 2): boolean {
    if (Math.max(ax, bx, cx) < left || Math.min(ax, bx, cx) > right || Math.max(ay, by, cy) < top || Math.min(ay, by, cy) > bottom) return false;
    // Two segments either cross or have a closest pair involving at least one endpoint.
    const distance = crosses(ax, ay, bx, by) ? 0 : Math.sqrt(Math.min(
      pointDistanceSquared(ax, ay, from.x, from.y, to.x, to.y), pointDistanceSquared(bx, by, from.x, from.y, to.x, to.y),
      pointDistanceSquared(from.x, from.y, ax, ay, bx, by), pointDistanceSquared(to.x, to.y, ax, ay, bx, by),
    ));
    // Split only when the maximum deviation from the chord could change the answer.
    const error = Math.hypot(ax - 2 * cx + bx, ay - 2 * cy + by) / 4;
    if (error < .01 || Math.abs(distance - reach) > error) return distance <= reach;
    const lx = (ax + cx) / 2, ly = (ay + cy) / 2, rx = (bx + cx) / 2, ry = (by + cy) / 2;
    const mx = (lx + rx) / 2, my = (ly + ry) / 2;
    return hit(ax, ay, mx, my, lx, ly) || hit(mx, my, bx, by, rx, ry);
  }
  let [x, y] = stroke.points;
  return walkStroke(stroke, (bx, by, _, cx, cy) => {
    const intersects = hit(x, y, bx, by, cx, cy);
    x = bx; y = by;
    return intersects;
  });
}
