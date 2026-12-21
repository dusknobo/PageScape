import type { CanvasScene, Point } from './types';
import { inkStrokes, type InkStroke } from './ink';
import { createInkSurface } from './ink-surface';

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
  stage.append(surface);
  let erasing = false;
  const input = createInkSurface({
    ...options, layer, surface, color, width, meter: setMeter,
    pressure: () => pressureEnabled, erasing: () => erasing,
    zoom: () => options.scene()?.viewport.zoom ?? 1,
    onLocked: () => setMode(false),
  });
  const { cancel } = input;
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

  function render() {
    const scene = options.scene();
    input.render(scene ? inkStrokes(scene) : []);
  }
  return {
    toggle, tools, render, cancel,
    get active() { return !surface.hidden; },
    get drawing() { return input.drawing; },
    exit: () => setMode(false),
    syncEnabled() {
      toggle.disabled = !options.scene() || !options.writable();
      if (toggle.disabled) setMode(false);
    },
  };
}
