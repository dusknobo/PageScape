import type { CanvasScene, Point } from './types';
import { hitsInk, inkPath, inkStrokes, MAX_INK_STROKE_POINTS, type InkStroke } from './ink';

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

interface Gesture {
  pointer: number;
  erase: boolean;
  stroke: InkStroke;
  last: Point;
  removed: Set<number>;
  draft?: SVGPathElement;
  frame?: number;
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
  const layer = doc.createElementNS(SVG, 'svg'); layer.classList.add('scv-ink-layer');
  layer.setAttribute('role', 'img'); layer.setAttribute('aria-label', '手写笔迹'); world.append(layer);
  const surface = doc.createElement('div'); surface.className = 'scv-ink-surface'; surface.hidden = true;
  const cursor = doc.createElement('div'); cursor.className = 'scv-ink-cursor'; cursor.hidden = true;
  surface.append(cursor); stage.append(surface);
  let erasing = false, active: Gesture | undefined;
  let strokes: InkStroke[] = [];
  let paths: SVGPathElement[] = [];
  const swatches = COLORS.map(([name, hex]) => {
    const swatch = button('', name); swatch.className = 'scv-ink-swatch'; swatch.style.backgroundColor = hex;
    swatch.setAttribute('aria-label', name + '笔迹');
    swatch.addEventListener('click', () => { color.value = hex; setTool(false); }, {signal});
    palette.append(swatch); return swatch;
  });
  palette.append(color); tools.append(pen, erase, palette, width, size, done);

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

  function makePath(stroke: InkStroke): SVGPathElement {
    const path = doc.createElementNS(SVG, 'path');
    path.setAttribute('stroke', stroke.color); path.setAttribute('stroke-width', String(stroke.width));
    path.setAttribute('d', inkPath(stroke));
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
    for (let i = 0; i < strokes.length; i++) {
      if (!gesture.removed.has(i) && hitsInk(strokes[i], gesture.last, point, radius)) {
        gesture.removed.add(i); paths[i].style.visibility = 'hidden';
      }
    }
    gesture.last = point;
  }
  function extend(gesture: Gesture, event: PointerEvent, final = false) {
    const rect = stage.getBoundingClientRect();
    const samples = final ? [] : event.getCoalescedEvents?.() || [];
    const zoom = options.scene()?.viewport.zoom ?? 1;
    for (const sample of [...samples, event]) {
      const point = position(sample, rect);
      const distance = Math.hypot(gesture.last.x - point.x, gesture.last.y - point.y);
      if (distance === 0 || !final && distance * zoom < 1) continue;
      if (gesture.erase) { eraseAlong(gesture, point); continue; }
      const points = gesture.stroke.points;
      if (points.length >= MAX_INK_STROKE_POINTS * 2) {
        // Decimate a very long gesture in place instead of dropping its tail.
        let write = 2;
        for (let read = 4; read < points.length; read += 4) { points[write++] = points[read]; points[write++] = points[read + 1]; }
        points.length = write;
      }
      points.push(point.x, point.y); gesture.last = point;
    }
    if (!final && gesture.draft && gesture.frame === undefined) {
      gesture.frame = requestAnimationFrame(() => {
        gesture.frame = undefined;
        if (active === gesture) gesture.draft?.setAttribute('d', inkPath(gesture.stroke));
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
