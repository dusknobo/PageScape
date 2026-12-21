import type { CanvasScene, Point } from './types';

/** Alternating x, y samples in canvas coordinates. One pair represents a dot. */
export interface InkStroke { color: string; width: number; points: number[] }
interface InkLayer { version: 1; strokes: InkStroke[] }
type InkScene = Pick<CanvasScene, 'jsonCanvas'>;

export const MAX_INK_STROKES = 10_000;
export const MAX_INK_STROKE_POINTS = 8_192;
export const MAX_INK_POINTS = 100_000;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

/** Check size before the generic JSON Canvas extension copier traverses the coordinates. */
export function validateInk(value: unknown): asserts value is InkLayer {
  if (!record(value)) throw new Error('手写数据格式无效');
  if (value.version !== 1) throw new Error('不支持此手写数据版本，请更新插件');
  if (!Array.isArray(value.strokes) || Object.keys(value).some(key => key !== 'version' && key !== 'strokes')) throw new Error('手写数据格式无效');
  if (value.strokes.length > MAX_INK_STROKES) throw new Error(`手写笔画超过 ${MAX_INK_STROKES} 条，未截断原数据`);
  let total = 0;
  for (const stroke of value.strokes) {
    if (!record(stroke) || Object.keys(stroke).some(key => key !== 'color' && key !== 'width' && key !== 'points')) throw new Error('手写笔画格式无效');
    const { color, width, points } = stroke;
    if (typeof color !== 'string' || !/^#[a-f0-9]{6}$/i.test(color)) throw new Error('手写颜色必须是 #RRGGBB');
    if (typeof width !== 'number' || !Number.isFinite(width) || width < 1 || width > 32) throw new Error('手写笔宽须在 1 至 32 之间');
    if (!Array.isArray(points) || !points.length || points.length % 2) throw new Error('手写笔画须包含成对的坐标');
    if (points.length > MAX_INK_STROKE_POINTS * 2) throw new Error(`单条手写笔画超过 ${MAX_INK_STROKE_POINTS} 个点，未截断原数据`);
    total += points.length / 2;
    if (total > MAX_INK_POINTS) throw new Error(`手写点总数超过 ${MAX_INK_POINTS}，未截断原数据`);
    for (const coordinate of points) {
      if (!Number.isFinite(coordinate) || Math.abs(coordinate) > 10_000_000) throw new Error('手写坐标无效或超出画布范围');
    }
  }
}

/** The scene is already validated by normalizeScene or setInkStrokes. */
export function inkStrokes(scene: InkScene): InkStroke[] {
  return (scene.jsonCanvas?.pagescapeInk as InkLayer | undefined)?.strokes ?? [];
}

export function setInkStrokes(scene: InkScene, strokes: InkStroke[]): void {
  const extra = { ...scene.jsonCanvas };
  if (Object.hasOwn(extra, 'pagescapeInk')) validateInk(extra.pagescapeInk);
  const layer: InkLayer = { version: 1, strokes };
  validateInk(layer);
  if (strokes.length) extra.pagescapeInk = layer;
  else delete extra.pagescapeInk;
  if (Object.keys(extra).length) scene.jsonCanvas = extra;
  else delete scene.jsonCanvas;
}

export function inkBounds(strokes: InkStroke[]): { x: number; y: number; width: number; height: number } | undefined {
  if (!strokes.length) return;
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { width, points } of strokes) {
    const radius = width / 2;
    for (let i = 0; i < points.length; i += 2) {
      x = Math.min(x, points[i] - radius); y = Math.min(y, points[i + 1] - radius);
      right = Math.max(right, points[i] + radius); bottom = Math.max(bottom, points[i + 1] + radius);
    }
  }
  return { x, y, width: right - x, height: bottom - y };
}

/** Both the SVG and the eraser follow the same quadratic curves between sample midpoints. */
function walkStroke({ points: p }: InkStroke, visit: (x: number, y: number, cx?: number, cy?: number) => boolean): boolean {
  if (p.length > 4) {
    if (visit((p[0] + p[2]) / 2, (p[1] + p[3]) / 2)) return true;
    for (let i = 2; i < p.length - 2; i += 2) {
      if (visit((p[i] + p[i + 2]) / 2, (p[i + 1] + p[i + 3]) / 2, p[i], p[i + 1])) return true;
    }
  }
  // A zero-length SVG line with round caps paints a dot.
  return visit(p[p.length - 2], p[p.length - 1]);
}

export function inkPath(stroke: InkStroke): string {
  let path = `M ${stroke.points[0]} ${stroke.points[1]}`;
  walkStroke(stroke, (x, y, cx, cy) => {
    path += cx === undefined ? ` L ${x} ${y}` : ` Q ${cx} ${cy} ${x} ${y}`;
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
  function hit(ax: number, ay: number, bx: number, by: number, cx = (ax + bx) / 2, cy = (ay + by) / 2): boolean {
    if (Math.max(ax, bx, cx) < left || Math.min(ax, bx, cx) > right || Math.max(ay, by, cy) < top || Math.min(ay, by, cy) > bottom) return false;
    // Two segments either cross or have a closest pair involving at least one endpoint.
    const a = (ax - from.x) * dy - (ay - from.y) * dx, b = (bx - from.x) * dy - (by - from.y) * dx;
    const f = (from.x - ax) * (by - ay) - (from.y - ay) * (bx - ax), t = (to.x - ax) * (by - ay) - (to.y - ay) * (bx - ax);
    const distance = a * b < 0 && f * t < 0 ? 0 : Math.sqrt(Math.min(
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
  return walkStroke(stroke, (bx, by, cx, cy) => {
    const intersects = hit(x, y, bx, by, cx, cy);
    x = bx; y = by;
    return intersects;
  });
}
