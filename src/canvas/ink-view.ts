import type { CanvasScene, Point } from './types';
import { hitsInk, inkBounds, inkPath, inkStrokes, MAX_INK_STROKE_POINTS, pressurePath, type InkStroke } from './ink';

interface InkOptions {
  stage: HTMLElement;
  world: HTMLElement;
  signal: AbortSignal;
  scene(): CanvasScene | undefined;
  writable(): boolean;
  canStart(): boolean;
  toWorld(point: Point): Point;
  onMode(active: boolean): void;
  onChange(next: InkStroke[]): void;
  error(message: string): void;
}

const SVG = 'http://www.w3.org/2000/svg';
const COLORS = [
  ['蓝色', '#2468db'], ['墨色', '#273447'], ['红色', '#d4404c'],
  ['绿色', '#078466'], ['橙色', '#e48116'], ['紫色', '#8955cf'], ['白色', '#ffffff'],
] as const;
const PENCIL = 'M15 5l4 4M4 16 17 3a2.8 2.8 0 0 1 4 4L8 20l-5 1z';
const ERASER = 'M10 20 3.5 13.5a2 2 0 0 1 0-3L12 2l9 9-9 9H10ZM7 7l9 9M11 20h10';
const PRESSURE_KEY = 'pagescape-pen-pressure';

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

/** Strokes live in world coordinates. Only the input surface covers the viewport. */
export function createInkView(options: InkOptions) {
  const { stage, world, signal } = options;
  const doc = stage.ownerDocument;
  const button = (name: string, title: string, path?: string) => {
    const b = doc.createElement('button');
    b.type = 'button'; b.className = 'scv-button'; b.title = title;
    if (path) {
      const icon = doc.createElementNS(SVG, 'svg'); icon.setAttribute('viewBox', '0 0 24 24');
      icon.setAttribute('aria-hidden', 'true'); icon.classList.add('scv-ink-icon');
      const line = doc.createElementNS(SVG, 'path'); line.setAttribute('d', path);
      icon.append(line); b.append(icon);
    }
    b.append(name); return b;
  };
  const toggle = button('手写', '在画布上手写或涂鸦', PENCIL);
  toggle.classList.add('scv-ink-toggle'); toggle.setAttribute('aria-pressed', 'false');
  const tools = doc.createElement('div'); tools.className = 'scv-toolbar-row scv-ink-tools';
  tools.setAttribute('role', 'group'); tools.setAttribute('aria-label', '手写工具'); tools.hidden = true;
  const pen = button('画笔', '画笔', PENCIL);
  const erase = button('橡皮', '擦除碰到的整笔，可撤销', ERASER);
  const done = button('完成', '退出手写 · Esc', 'M4 12l5 5L20 6'); done.classList.add('scv-ink-done');
  const palette = doc.createElement('div'); palette.className = 'scv-ink-palette';
  const color = doc.createElement('input'); color.type = 'color'; color.className = 'scv-ink-color';
  color.setAttribute('aria-label', '笔迹颜色'); color.title = '自定义笔迹颜色'; color.value = COLORS[0][1];
  const width = doc.createElement('input'); width.type = 'range'; width.min = '1'; width.max = '20';
  width.value = '3'; width.setAttribute('aria-label', '笔迹粗细'); width.title = '笔迹粗细';
  const size = doc.createElement('span'); size.className = 'scv-ink-size';
  const sample = doc.createElement('i'); sample.setAttribute('aria-hidden', 'true');
  const label = doc.createElement('span'); size.append(sample, label);
  const pressure = button('压感', '根据笔尖压力改变粗细，滑块设置最大笔宽');
  pressure.classList.add('scv-ink-pressure'); pressure.setAttribute('aria-label', '压感');
  const meter = doc.createElement('span'); meter.className = 'scv-ink-pressure-value';
  meter.setAttribute('aria-hidden', 'true'); pressure.append(meter);
  let pressureEnabled = true;
  try { pressureEnabled = doc.defaultView?.localStorage.getItem(PRESSURE_KEY) !== '0'; } catch { /* Optional preference. */ }
  const layer = doc.createElementNS(SVG, 'svg'); layer.classList.add('scv-ink-layer');
  layer.setAttribute('role', 'img'); layer.setAttribute('aria-label', '手写笔迹'); world.append(layer);
  const surface = doc.createElement('div'); surface.className = 'scv-ink-surface'; surface.hidden = true;
  const cursor = doc.createElement('div'); cursor.className = 'scv-ink-cursor'; cursor.hidden = true;
  surface.append(cursor); stage.append(surface);
  let erasing = false, active: Gesture | undefined;
  let strokes: InkStroke[] = [];
  let paths: SVGPathElement[] = [];
  const boxes = new WeakMap<InkStroke, NonNullable<ReturnType<typeof inkBounds>>>();
  const swatches = COLORS.map(([name, hex]) => {
    const swatch = button('', name); swatch.className = 'scv-ink-swatch'; swatch.style.backgroundColor = hex;
    swatch.setAttribute('aria-label', name + '笔迹');
    swatch.addEventListener('click', () => { color.value = hex; setTool(false); }, {signal});
    palette.append(swatch); return swatch;
  });
  palette.append(color); tools.append(pen, erase, palette, width, size, pressure, done);

  function setMeter(text: string, fraction = 0) {
    if (meter.textContent === text) return;
    meter.textContent = text;
    meter.style.setProperty('--scv-pressure', Math.round(fraction * 100) + '%');
  }
  function syncPressure() {
    pressure.setAttribute('aria-pressed', String(pressureEnabled));
    pressure.title = pressureEnabled
      ? '笔压越大，笔迹越粗。书写中显示当前压力，抬笔后显示这笔的峰值。若一直显示定宽，请检查驱动的 Windows Ink 设置。'
      : '开启触控笔压感。鼠标和手指始终使用固定笔宽。';
    width.title = pressureEnabled ? '压感笔最大笔宽 / 普通笔笔宽' : '笔迹粗细';
    setMeter(pressureEnabled ? '—' : '关');
  }
  pressure.addEventListener('click', () => {
    pressureEnabled = !pressureEnabled;
    try { doc.defaultView?.localStorage.setItem(PRESSURE_KEY, pressureEnabled ? '1' : '0'); } catch { /* Keep the session setting. */ }
    setTool(false); syncPressure(); stage.focus({preventScroll:true});
  }, {signal});
  syncPressure();

  function setTool(isEraser: boolean) {
    cancel();
    erasing = isEraser;
    pen.setAttribute('aria-pressed', String(!erasing)); erase.setAttribute('aria-pressed', String(erasing));
    swatches.forEach((swatch, i) => swatch.setAttribute('aria-pressed', String(!erasing && COLORS[i][1] === color.value)));
    sample.style.background = color.value; sample.style.width = sample.style.height = width.value + 'px';
    label.textContent = width.value + ' px';
    surface.classList.toggle('scv-erasing', erasing);
  }
  function setMode(enabled: boolean) {
    if (enabled && (!options.writable() || !options.scene())) return;
    if (enabled === !surface.hidden) return;
    cancel();
    surface.hidden = tools.hidden = !enabled;
    toggle.setAttribute('aria-pressed', String(enabled));
    stage.classList.toggle('scv-inking', enabled);
    if (enabled) setTool(false);
    options.onMode(enabled);
  }
  function toggleMode() {
    setMode(Boolean(surface.hidden)); stage.focus({preventScroll: true});
  }
  toggle.addEventListener('click', toggleMode, {signal});
  done.addEventListener('click', toggleMode, {signal});
  pen.addEventListener('click', () => setTool(false), {signal});
  erase.addEventListener('click', () => setTool(true), {signal});
  color.addEventListener('input', () => setTool(false), {signal});
  width.addEventListener('input', () => setTool(false), {signal});
  setTool(false);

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
  function render() {
    const scene = options.scene();
    const next = scene ? inkStrokes(scene) : [];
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
    const worldPoint = options.toWorld({x:event.clientX - rect.left, y:event.clientY - rect.top});
    return {x:Math.round(worldPoint.x * 10) / 10, y:Math.round(worldPoint.y * 10) / 10};
  }
  function eraseAlong(gesture: Gesture, point: Point) {
    const radius = 10 / (options.scene()?.viewport.zoom ?? 1);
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
    const rect = stage.getBoundingClientRect();
    const samples = final ? [] : event.getCoalescedEvents?.() || [];
    const zoom = options.scene()?.viewport.zoom ?? 1;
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
      if (gesture.erase) { eraseAlong(gesture, point); continue; }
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
    if (!options.writable()) { setMode(false); return; }
    stage.focus({preventScroll:true});
    const point = position(event, stage.getBoundingClientRect());
    const stroke: InkStroke = {color:color.value, width:Number(width.value), points:[point.x, point.y]};
    const gesture: Gesture = {pointer:event.pointerId, erase:erasing || penEraser, last:point, stroke, removed:new Set()};
    surface.setPointerCapture(event.pointerId);
    active = gesture;
    if (gesture.erase) eraseAlong(gesture, point);
    else {
      if (pressureEnabled && event.pointerType === 'pen') {
        gesture.pen = {last: .5, peak: 0};
        readPen(gesture, event.pressure);
        if (stroke.pressure) stroke.pressure[0] = Math.round(gesture.pen.last * 255);
        showPen(gesture);
      } else if (pressureEnabled) {
        setMeter(event.pointerType === 'touch' ? '触摸' : '鼠标');
      }
      gesture.draft = makePath(stroke); gesture.draft.classList.add('scv-ink-draft'); layer.append(gesture.draft);
    }
  }, {signal});
  surface.addEventListener('pointermove', event => {
    if (active && event.pointerId !== active.pointer) return;
    if (erasing || active?.erase) {
      const rect = surface.getBoundingClientRect();
      cursor.style.left = (event.clientX - rect.left) + 'px'; cursor.style.top = (event.clientY - rect.top) + 'px'; cursor.hidden = false;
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
  return {
    toggle, tools, render, cancel,
    get active() { return !surface.hidden; },
    get drawing() { return Boolean(active); },
    exit: () => setMode(false),
    syncEnabled() {
      toggle.disabled = !options.scene() || !options.writable();
      if (toggle.disabled) setMode(false);
    },
  };
}
