import type { CanvasNode, NodeSide, Point } from './types';
import type { canvasVisibility } from './scene-features';
import { nearestSide } from './view-geometry';

export type ConnectionTarget = { node: CanvasNode; side: NodeSide };
type Visibility = ReturnType<typeof canvasVisibility>;

/** Adjacent cards can have overlapping ports. Match the nearest circle on
 * both press and release rather than whichever card was appended last. */
export function closestPort(stage: HTMLElement, event: PointerEvent): HTMLElement | undefined {
  let best: HTMLElement | undefined;
  let distance = Infinity;
  for (const element of stage.ownerDocument.elementsFromPoint(event.clientX, event.clientY)) {
    if (!element.matches('.scv-node > .scv-node-port') || element.closest('.scv-stage') !== stage) continue;
    const box = element.getBoundingClientRect();
    const gap = Math.hypot(event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2);
    if (gap < distance) { best = element as HTMLElement; distance = gap; }
  }
  return best;
}

/** Pointer capture sends events to the stage, even when the cursor is over a card.
 * Only a real drop on the stage background can create a note. */
export function connectionTarget(
  stage: HTMLElement, event: PointerEvent, visible: Visibility, at: Point, zoom: number,
): ConnectionTarget | 'empty' | undefined {
  const hit = stage.ownerDocument.elementFromPoint(event.clientX, event.clientY);
  if (!hit || hit.closest('.scv-stage') !== stage || hit.closest('.scv-minimap,.scv-zoom-tools')) return;
  const port = hit.closest('.scv-node-port') ? closestPort(stage, event) : undefined;
  const id = (port || hit).closest<HTMLElement>('.scv-node')?.dataset.scvNodeId;
  const direct = id && visible.representative.get(id);
  if (direct && direct.id === id) {
    const side = port?.dataset.side as NodeSide | undefined;
    return { node: direct, side: side || nearestSide(direct, at) };
  }

  // Measure distance to the whole rectangle in screen pixels, including when
  // SVG handles obscure a card or a group lets pointer events pass through.
  let best: CanvasNode | undefined;
  let distance = 12 / zoom;
  let group: CanvasNode | undefined;
  for (const item of visible.nodes) {
    const dx = Math.max(item.x - at.x, at.x - item.x - item.width, 0);
    const dy = Math.max(item.y - at.y, at.y - item.y - item.height, 0);
    const gap = Math.hypot(dx, dy);
    if (gap > distance) continue;
    if (item.kind === 'group' && !item.collapsed) {
      // Prefer a nearby member over its containing group.
      if (!group || item.width * item.height <= group.width * group.height) group = item;
    } else {
      best = item;
      distance = gap;
    }
  }
  const node = best || group;
  if (node) return { node, side: nearestSide(node, at) };
  return hit === stage ? 'empty' : undefined;
}
