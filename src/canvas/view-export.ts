import type { CanvasScene } from './types';
import { inkPath, inkStrokes, pressurePath, type InkStroke } from './ink';
import { canvasContentBounds, canvasVisibility, translateStroke } from './scene-features';

async function dataUrl(url: string, signal: AbortSignal): Promise<string> {
  const parsed = new URL(url, location.href);
  if (!['http:', 'https:', 'data:', 'blob:'].includes(parsed.protocol)) throw new Error('图片地址不支持安全导出');
  const response = await fetch(parsed.href, { signal, mode: 'cors', credentials: parsed.origin === location.origin ? 'same-origin' : 'omit' });
  if (!response.ok) throw new Error(`图片读取失败（HTTP ${response.status}）`);
  const blob = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader(); reader.onerror = () => reject(new Error('无法读取图片字节'));
    reader.onload = () => resolve(String(reader.result)); reader.readAsDataURL(blob);
  });
}

function paintStroke(context: CanvasRenderingContext2D, stroke: InkStroke) {
  context.fillStyle = stroke.color;
  if (stroke.pressure) {
    context.fill(new Path2D(pressurePath(stroke)));
  } else if (stroke.points.length === 2) {
    // Path2D can discard zero-length segments even when the SVG paints round caps.
    context.beginPath();
    context.arc(stroke.points[0], stroke.points[1], stroke.width / 2, 0, 2 * Math.PI);
    context.fill();
  } else {
    context.strokeStyle = stroke.color; context.lineWidth = stroke.width;
    context.stroke(new Path2D(inkPath(stroke)));
  }
}

/** Rasterize the real, styled card DOM; an unreadable image fails visibly instead of disappearing. */
export async function canvasPng(scene: CanvasScene, world: HTMLElement, signal: AbortSignal): Promise<Blob> {
  const strokes = inkStrokes(scene);
  const box = canvasContentBounds(canvasVisibility(scene).nodes, strokes); if (!box) throw new Error('画布为空，没有可导出的内容');
  await document.fonts.ready;
  // Never clone a guest or its partition. Export a static address for each link,
  // including off-screen cards, without navigating or interrupting the live page.
  const links = new Map(scene.nodes.filter(item => item.kind === 'link').map(item => [item.id, item.url]));
  const pdfInk = new Map(scene.nodes.filter(item => item.kind === 'file').map(item => [item.id, item.pdfInk]));
  const originals: Element[] = [], copies: Element[] = [];
  const addresses = new Map<Element, string>();
  function copyTree(source: Element): Element {
    if (source.matches('iframe,webview')) throw new Error('无法导出网页卡片以外的嵌入页面');
    const target = source.cloneNode(false) as Element;
    originals.push(source); copies.push(target);
    if (source.matches('.scv-pdf-preview:not(.scv-pdf-remote)')) {
      const page = source.querySelector<HTMLCanvasElement>('canvas.scv-pdf-page');
      if (!page?.width || !page.height) throw new Error('PDF 页面尚未加载完成');
      const pageImage = document.createElement('img');
      const marks = source.querySelectorAll<HTMLElement>('.scv-pdf-highlight');
      const card = source.closest<HTMLElement>('[data-scv-node-id]');
      const lines = pdfInk.get(card?.dataset.scvNodeId || '')?.filter(stroke => stroke.page === Number(page.dataset.page));
      let bitmap = page;
      if (marks.length || lines?.length) {
        // Compose highlights on a copy, leaving the reader and the original PDF untouched.
        bitmap = document.createElement('canvas');
        bitmap.width = page.width; bitmap.height = page.height;
        const context = bitmap.getContext('2d');
        if (!context) throw new Error('无法导出 PDF 高亮');
        context.drawImage(page, 0, 0);
        context.globalCompositeOperation = 'multiply';
        for (const mark of marks) {
          const style = getComputedStyle(mark);
          context.fillStyle = style.backgroundColor; context.globalAlpha = Number(style.opacity);
          const {left, top, width, height} = mark.style;
          context.fillRect(parseFloat(left) * page.width / 100, parseFloat(top) * page.height / 100,
            parseFloat(width) * page.width / 100, parseFloat(height) * page.height / 100);
        }
        if (lines?.length) {
          const box = source.querySelector<SVGSVGElement>('.scv-pdf-ink-layer')?.viewBox.baseVal;
          if (!box?.width || !box.height) throw new Error('PDF 手写批注尚未加载完成');
          context.globalAlpha = 1; context.globalCompositeOperation = 'source-over';
          context.scale(page.width / box.width, page.height / box.height);
          context.lineCap = context.lineJoin = 'round';
          for (const line of lines) paintStroke(context, line);
        }
      }
      pageImage.src = bitmap.toDataURL('image/png');
      pageImage.style.cssText = 'display:block;width:100%;height:100%;object-fit:contain;min-width:0;min-height:0';
      target.append(pageImage);
    } else if (source.matches('.scv-node-link > .scv-media-preview')) {
      const address = links.get(source.parentElement!.dataset.scvNodeId || '');
      if (!address) throw new Error('网页卡片已变化，请重新导出');
      addresses.set(target, address);
    } else {
      for (const child of source.childNodes) {
        if (child instanceof Element && child.matches('.scv-ink-layer,.scv-ink-draft,.scv-pdf-controls,.scv-pdf-open,.scv-pdf-annotate,.scv-pdf-ink-toggle,.scv-pdf-ink-tools,.scv-pdf-preview ~ .scv-pdf-failure')) continue;
        target.append(child instanceof Element ? copyTree(child) : child.cloneNode(true));
      }
    }
    return target;
  }
  const clone = copyTree(world) as HTMLElement;
  for (let index = 0; index < originals.length; index++) {
    const source = originals[index]; const target = copies[index]; const computed = getComputedStyle(source);
    for (const name of [...source.attributes].map(attribute => attribute.name)) if (/^on/i.test(name) || (name === 'id' && !(source instanceof SVGElement)) || name === 'contenteditable') target.removeAttribute(name);
    const style = (target as HTMLElement | SVGElement).style;
    for (let i = 0; i < computed.length; i++) { const name = computed.item(i); style.setProperty(name, computed.getPropertyValue(name)); }
    for (const name of ['marker-start', 'marker-end']) {
      const marker = source.getAttribute(name)?.match(/#([^)"]+)/)?.[1]; if (marker) { target.setAttribute(name, `url(#${marker})`); style.setProperty(name, `url(#${marker})`); }
    }
    if (source instanceof HTMLTextAreaElement) target.textContent = source.value;
    if (source instanceof HTMLImageElement) {
      if (!source.complete || !source.naturalWidth) { try { await source.decode(); } catch { throw new Error(`图片尚未加载：${source.alt || source.src}`); } }
      (target as HTMLImageElement).src = await dataUrl(source.currentSrc || source.src, signal);
      target.removeAttribute('srcset'); target.removeAttribute('loading');
    }
    const background = computed.backgroundImage;
    if (/url\(/i.test(background)) {
      const urls = [...background.matchAll(/url\(["']?([^"')]+)["']?\)/g)]; let inlined = background;
      for (const match of urls) inlined = inlined.replace(match[0], `url("${await dataUrl(match[1], signal)}")`);
      style.backgroundImage = inlined;
    }
  }
  for (const [target, address] of addresses) {
    target.textContent = address;
    Object.assign((target as HTMLElement).style, { padding: '12px', overflowWrap: 'anywhere', whiteSpace: 'normal' });
  }
  clone.querySelectorAll('.scv-node-port,.scv-node-resize,.scv-editor-close,.scv-edge-handle,.scv-node-tools').forEach(element => element.remove());
  for (const video of clone.querySelectorAll('video')) {
    const original = originals[copies.indexOf(video)] as HTMLVideoElement;
    if (original.readyState < 2) throw new Error('视频尚未载入，无法导出当前画面');
    const image = document.createElement('canvas'); image.width = original.videoWidth; image.height = original.videoHeight;
    image.getContext('2d')!.drawImage(original, 0, 0);
    try { const replacement = document.createElement('img'); replacement.src = image.toDataURL(); replacement.style.cssText = video.style.cssText; video.replaceWith(replacement); }
    catch { throw new Error('视频不允许跨域读取，无法完整导出'); }
  }
  // Keep one origin for cards and ink. Copied logical insets can override left/top on serialization.
  const offsetX = 32 - box.x, offsetY = 32 - box.y;
  clone.style.transform = `translate(${offsetX}px, ${offsetY}px)`;
  clone.style.width = `${box.width}px`; clone.style.height = `${box.height}px`;
  const width = Math.ceil(box.width + 64); const height = Math.ceil(box.height + 64);
  const scale = Math.min(2, 16384 / width, 16384 / height, Math.sqrt(32_000_000 / (width * height)));
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('画布范围无效，无法导出');
  const wrapper = document.createElement('div'); wrapper.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
  wrapper.style.cssText = `position:relative;width:${width}px;height:${height}px;overflow:hidden;background:${getComputedStyle(world.parentElement!).backgroundColor};`;
  wrapper.append(clone);
  const serialized = new XMLSerializer().serializeToString(wrapper);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">${serialized}</foreignObject></svg>`;
  const svgUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  const image = new Image(); image.src = svgUrl;
  try { await image.decode(); } catch { throw new Error('浏览器无法渲染画布快照，未生成缺失内容的图片'); }
  signal.throwIfAborted();
  const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d'); if (!context) throw new Error('浏览器不支持图片导出');
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  // Render the committed strokes on top, independent of any live pen or eraser preview.
  if (strokes.length) {
    context.scale(canvas.width / width, canvas.height / height);
    context.lineCap = context.lineJoin = 'round';
    for (const source of strokes) {
      // Offset before converting to Path2D to keep subpixel precision far from the origin.
      paintStroke(context, translateStroke(source, offsetX, offsetY));
    }
  }
  return new Promise((resolve, reject) => {
    try { canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG 编码失败，未生成图片')), 'image/png'); }
    catch { reject(new Error('有图片不允许跨域读取，无法完整导出；未生成缺失内容的图片')); }
  });
}
