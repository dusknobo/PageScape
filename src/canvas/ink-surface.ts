import type { Point } from './types';
import { hitsInk, inkBounds, inkPath, MAX_INK_STROKE_POINTS, pressurePath, type InkStroke } from './ink';

const SVG = 'http://www.w3.org/2000/svg';

interface InkSurfaceOptions {
  surface: HTMLElement;
  layer: SVGSVGElement;
  stage: HTMLElement;
  signal: AbortSignal;
  color: HTMLInputElement;
  width: HTMLInputElement;
  pressure(): boolean;
  erasing(): boolean;
  meter?(text: string, fraction?: number): void;
  writable(): boolean;
  canStart(): boolean;
  onLocked(): void;
  toWorld(point: Point, rect: DOMRect): Point;
  zoom(rect: DOMRect): number;
  onChange(next: InkStroke[]): void;
  error(message: string): void;
}

interface Gesture {
  pointer: number;
  erase: boolean;
  stroke: InkStroke;
  last: Point;
  removed: Set<number>;
  draft?: SVGPathElement;
  frame?: number;
  pen?: { last: number; peak: number };
}

/** Pressure sampling, pointer capture and erasing are shared by boards and PDF sheets. */
export function createInkSurface(options: InkSurfaceOptions) {
  const { stage, surface, layer, signal, color, width } = options;
  const doc = surface.ownerDocument;
  const setMeter = options.meter ?? (() => {});
  const cursor = doc.createElement('div'); cursor.className = 'scv-ink-cursor'; cursor.hidden = true;
  surface.append(cursor);
  let active: Gesture | undefined;
  let strokes: InkStroke[] = [];
  let paths: SVGPathElement[] = [];
  const boxes = new WeakMap<InkStroke, NonNullable<ReturnType<typeof inkBounds>>>();
  function drawPath(path: SVGPathElement, stroke: InkStroke) {
    if (stroke.pressure) {
      path.setAttribute('stroke', 'none'); path.style.fill = stroke.color;
      path.setAttribute('fill-rule', 'nonzero'); path.setAttribute('d', pressurePath(stroke));
    } else {
      path.setAttribute('stroke', stroke.color); path.setAttribute('stroke-width', String(stroke.width));
      path.setAttribute('d', inkPath(stroke));
    }
  }
  function makePath(stroke: InkStroke): SVGPathElement {
    const path = doc.createElementNS(SVG, 'path');
    drawPath(path, stroke);
    return path;
  }
  function render(next: InkStroke[]) {
    if (strokes === next || (!strokes.length && !next.length)) return;
    cancel();
    // Persisted strokes are immutable. Reuse the existing paths when appending ink.
    let shared = 0;
    while (shared < strokes.length && shared < next.length && strokes[shared] === next[shared]) shared++;
    for (const path of paths.splice(shared)) path.remove();
    const fragment = doc.createDocumentFragment();
    for (const stroke of next.slice(shared)) {
      const path = makePath(stroke); paths.push(path); fragment.append(path);
    }
    layer.append(fragment); strokes = next;
  }
  function cancel() {
    const gesture = active; active = undefined;
    cursor.hidden = true;
    if (!gesture) return;
    if (gesture.frame !== undefined) cancelAnimationFrame(gesture.frame);
    gesture.draft?.remove();
    for (const i of gesture.removed) paths[i].style.removeProperty('visibility');
    if (surface.hasPointerCapture(gesture.pointer)) surface.releasePointerCapture(gesture.pointer);
  }
  function position(event: PointerEvent, rect: DOMRect) {
    const worldPoint = options.toWorld({x:event.clientX - rect.left, y:event.clientY - rect.top}, rect);
    return {x:Math.round(worldPoint.x * 10) / 10, y:Math.round(worldPoint.y * 10) / 10};
  }
  function eraseAlong(gesture: Gesture, point: Point, zoom: number) {
    const radius = 10 / zoom;
    const left = Math.min(point.x, gesture.last.x) - radius, right = Math.max(point.x, gesture.last.x) + radius;
    const top = Math.min(point.y, gesture.last.y) - radius, bottom = Math.max(point.y, gesture.last.y) + radius;
    for (let i = 0; i < strokes.length; i++) {
      if (gesture.removed.has(i)) continue;
      const stroke = strokes[i];
      let box = boxes.get(stroke);
      if (!box) { box = inkBounds([stroke])!; boxes.set(stroke, box); }
      if (box.x > right || box.x + box.width < left || box.y > bottom || box.y + box.height < top) continue;
      if (hitsInk(stroke, gesture.last, point, radius)) {
        gesture.removed.add(i); paths[i].style.visibility = 'hidden';
      }
    }
    gesture.last = point;
  }
  // A device without pressure support reports 0.5 while pressed. Only allocate
  // samples when the pen supplies an actual pressure signal. Ignore lift-off zero.
  function readPen(gesture: Gesture, value: number) {
    const pen = gesture.pen;
    if (!pen || !Number.isFinite(value) || value <= 0 || value > 1) return;
    pen.last = value;
    pen.peak = Math.max(pen.peak, value);
    if (value !== .5 && !gesture.stroke.pressure) {
      gesture.stroke.pressure = new Array<number>(gesture.stroke.points.length / 2).fill(128);
    }
  }
  function showPen(gesture: Gesture, finished = false) {
    if (!gesture.pen) return;
    const value = finished ? gesture.pen.peak : gesture.pen.last;
    if (!gesture.stroke.pressure) setMeter('定宽');
    else setMeter(Math.round(value * 100) + '%', value);
  }
  function extend(gesture: Gesture, event: PointerEvent, final = false) {
    const rect = surface.getBoundingClientRect();
    const samples = final ? [] : event.getCoalescedEvents?.() || [];
    const zoom = options.zoom(rect);
    for (const sample of samples.length ? samples : [event]) {
      const point = position(sample, rect);
      const distance = Math.hypot(gesture.last.x - point.x, gesture.last.y - point.y);
      if (!final && gesture.pen) readPen(gesture, sample.pressure);
      const { points, pressure } = gesture.stroke;
      const force = gesture.pen ? Math.round(gesture.pen.last * 255) : 0;
      if (distance === 0 || !final && distance * zoom < 1) {
        // A tap can build up pressure without moving. Preserve the strongest point.
        if (pressure) pressure[pressure.length - 1] = Math.max(pressure[pressure.length - 1], force);
        continue;
      }
      if (gesture.erase) { eraseAlong(gesture, point, zoom); continue; }
      if (points.length >= MAX_INK_STROKE_POINTS * 2) {
        // Decimate a very long gesture in place instead of dropping its tail.
        let write = 2;
        for (let read = 4; read < points.length; read += 4) {
          if (pressure) pressure[write / 2] = pressure[read / 2];
          points[write++] = points[read]; points[write++] = points[read + 1];
        }
        points.length = write;
        if (pressure) pressure.length = write / 2;
      }
      points.push(point.x, point.y); pressure?.push(force); gesture.last = point;
    }
    showPen(gesture, final);
    if (!final && gesture.draft && gesture.frame === undefined) {
      gesture.frame = requestAnimationFrame(() => {
        gesture.frame = undefined;
        if (active === gesture && gesture.draft) drawPath(gesture.draft, gesture.stroke);
      });
    }
  }
  surface.addEventListener('pointerdown', event => {
    const penEraser = event.pointerType === 'pen' && (event.button === 5 || Boolean(event.buttons & 32));
    if (active || !event.isPrimary) { event.preventDefault(); event.stopPropagation(); return; }
    if ((!penEraser && event.button !== 0) || !options.canStart()) return;
    event.preventDefault(); event.stopPropagation();
    if (!options.writable()) { options.onLocked(); return; }
    stage.focus({preventScroll:true});
    const rect = surface.getBoundingClientRect();
    const point = position(event, rect);
    const stroke: InkStroke = {color:color.value, width:Number(width.value), points:[point.x, point.y]};
    const gesture: Gesture = {pointer:event.pointerId, erase:options.erasing() || penEraser, last:point, stroke, removed:new Set()};
    surface.setPointerCapture(event.pointerId);
    active = gesture;
    if (gesture.erase) eraseAlong(gesture, point, options.zoom(rect));
    else {
      if (options.pressure() && event.pointerType === 'pen') {
        gesture.pen = {last: .5, peak: 0};
        readPen(gesture, event.pressure);
        if (stroke.pressure) stroke.pressure[0] = Math.round(gesture.pen.last * 255);
        showPen(gesture);
      } else if (options.pressure()) {
        setMeter(event.pointerType === 'touch' ? '触摸' : '鼠标');
      }
      gesture.draft = makePath(stroke); gesture.draft.classList.add('scv-ink-draft'); layer.append(gesture.draft);
    }
  }, {signal});
  surface.addEventListener('pointermove', event => {
    if (active && event.pointerId !== active.pointer) return;
    if (options.erasing() || active?.erase) {
      const rect = surface.getBoundingClientRect();
      const scale = rect.width ? surface.offsetWidth / rect.width : 1;
      cursor.style.left = (event.clientX - rect.left) * scale + 'px';
      cursor.style.top = (event.clientY - rect.top) * scale + 'px';
      cursor.style.width = cursor.style.height = 20 * scale + 'px';
      cursor.hidden = false;
    }
    if (active) { event.preventDefault(); event.stopPropagation(); extend(active, event); }
  }, {signal});
  surface.addEventListener('pointerleave', () => { cursor.hidden = true; }, {signal});
  surface.addEventListener('pointerup', event => {
    const gesture = active;
    if (!gesture || event.pointerId !== gesture.pointer) return;
    event.preventDefault(); event.stopPropagation();
    extend(gesture, event, true); cancel();
    if (!options.writable() || gesture.erase && !gesture.removed.size) return;
    try {
      options.onChange(gesture.erase ? strokes.filter((_, i) => !gesture.removed.has(i)) : [...strokes, gesture.stroke]);
    } catch (error) { options.error(error instanceof Error ? error.message : '手写保存失败'); }
  }, {signal});
  for (const type of ['pointercancel', 'lostpointercapture'] as const) {
    surface.addEventListener(type, event => { if (active?.pointer === event.pointerId) cancel(); }, {signal});
  }
  for (const type of ['dblclick', 'contextmenu', 'click'] as const) {
    surface.addEventListener(type, event => { event.preventDefault(); event.stopPropagation(); }, {signal});
  }
  signal.addEventListener('abort', cancel, {once:true});
  return { render, cancel, get drawing() { return Boolean(active); } };
}
