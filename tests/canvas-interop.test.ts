import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScene, normalizeScene, validateCanvasFile, validateCanvasUrl } from '../src/canvas/model';
import { canvasDocumentContent, parseCanvasDocument } from '../src/canvas/document-format';
import { hitsInk, inkBounds, inkPath, inkStrokes, setInkStrokes, MAX_INK_POINTS, MAX_INK_STROKE_POINTS, MAX_INK_STROKES } from '../src/canvas/ink';
import { appendTemplate } from '../src/canvas/scene-features';
import { exportJsonCanvas, importJsonCanvas, JSON_CANVAS_EXTENSION as EXT } from '../src/canvas/json-canvas';
import type { CanvasScene, PdfAnnotation, PdfInkStroke } from '../src/canvas/types';
import { PDF_INK_UNITS, normalizePdfInk } from '../src/canvas/pdf-ink';
import { MAX_PDF_ANNOTATIONS, MAX_PDF_NOTE, MAX_PDF_QUOTE, MAX_PDF_RECTS, normalizePdfAnnotations } from '../src/canvas/pdf-annotations';
import { safeCanvasUrl } from '../src/canvas/view-content';
import { normalizeCardTags, parseCardTags } from '../src/canvas/card-tags';

const DOC = '20261017120000-abcdefg';
const geometry = { x: 10, y: -20, width: 300, height: 200 };
const textNode = (id = 'UpperCASE-ID') => ({ id, type: 'text', ...geometry, text: '**Markdown**' });

function richScene(): CanvasScene {
  const scene = createScene('互通画布');
  scene.viewport = { x: 41, y: -23, zoom: 1.25 };
  scene.settings = { snapToGrid: true, snapToObjects: false, readOnly: false };
  scene.nodes = [
    { id: 'Group A', kind: 'group', title: '分组', x: 0, y: 0, width: 900, height: 700, color: 'yellow', background: 'assets/background.png', backgroundStyle: 'ratio' },
    { id: 'DOC-A', kind: 'doc', docId: DOC, title: '原始文档', ...geometry, color: 'blue', subpath: '#^20261017120100-bcdefgh', groupId: 'Group A' },
    { id: 'text-A', kind: 'text', text: '保留便签', ...geometry, color: '#12AbEF' },
    { id: 'File A', kind: 'file', file: 'assets/chart.png', name: '图表', mediaType: 'image', subpath: '#section', ...geometry, color: 'red' },
    { id: 'Link A', kind: 'link', url: 'https://example.com/path?q=1#part', title: '网页', ...geometry, color: 'cyan' },
  ];
  scene.edges = [
    { id: 'Edge A', from: 'DOC-A', to: 'File A', label: '双箭头', color: 'purple', fromSide: 'top', toSide: 'left', fromEnd: 'arrow', toEnd: 'arrow' },
    { id: 'Edge B', from: 'text-A', to: 'Link A', label: '', color: 'neutral', fromSide: 'right', toSide: 'bottom', fromEnd: 'none', toEnd: 'none' },
  ];
  return scene;
}

test('JSON Canvas round-trip preserves native docs, all node kinds, settings, colors, subpaths and edge direction', () => {
  const original = richScene();
  const exported = exportJsonCanvas(original);
  assert.equal(exported.nodes[1].type, 'file');
  assert.equal(exported.nodes[1].file, `siyuan://blocks/${DOC}`);
  assert.equal(exported.nodes[1].color, '#5489CC');
  const { scene, warnings } = importJsonCanvas(JSON.stringify(exported), { id: original.id });
  assert.deepEqual(scene.nodes, original.nodes);
  assert.deepEqual(scene.edges, original.edges);
  assert.deepEqual(scene.settings, original.settings);
  assert.deepEqual(scene.viewport, original.viewport);
  assert.equal(scene.title, original.title);
  assert.deepEqual(warnings, []);
});

test('each local PDF card retains its progress and explicit reset across SiYuan documents and JSON Canvas', () => {
  const scene = createScene('PDF 阅读进度');
  const file = { ...geometry, kind: 'file', color: 'neutral', file: 'assets/book.pdf' } as const;
  scene.nodes = [
    { ...file, id: 'start', mediaType: 'pdf', pdfProgress: { page: 1, scale: 1 } },
    { ...file, id: 'chapter', pdfProgress: { page: 32, scale: 1.25 } },
    { ...file, id: 'appendix', mediaType: 'file', file: '/assets/book.PDF?v=3#page=4', pdfProgress: { page: 100, scale: 6 } },
    { ...file, id: 'unread' },
  ];
  const reopened = parseCanvasDocument(canvasDocumentContent(scene)).scene;
  assert.deepEqual(reopened.nodes, scene.nodes);
  const exported = exportJsonCanvas(reopened);
  assert.deepEqual((exported.nodes[1][EXT] as Record<string, unknown>).pdfProgress, { page: 32, scale: 1.25 });
  assert.equal(Object.hasOwn(exported.nodes[3][EXT] as object, 'pdfProgress'), false);
  assert.deepEqual(importJsonCanvas(JSON.stringify(exported)).scene.nodes, scene.nodes);
});

test('invalid PDF progress and progress on unrelated resources are ignored without discarding the card', () => {
  const scene = createScene('PDF 兼容性');
  const node = { ...geometry, id: 'card', kind: 'file', file: 'assets/book.pdf', color: 'neutral' };
  for (const pdfProgress of [null, false, '2', [], {}, { page: 1 }, { page: 1, scale: '1' },
    { page: 0, scale: 1 }, { page: 2.5, scale: 1 }, { page: 2 ** 53, scale: 1 },
    { page: '1', scale: 1 }, { page: 2, scale: NaN }, { page: 2, scale: 3.75 }]) {
    assert.deepEqual(normalizeScene({ ...scene, nodes: [{ ...node, pdfProgress }] }).nodes, [node]);
    const { scene: imported } = importJsonCanvas({ nodes: [{ ...geometry, id: node.id, type: 'file', file: node.file, [EXT]: { pdfProgress } }] });
    assert.deepEqual(imported.nodes, [node]);
  }
  const pdfProgress = { page: 9, scale: 2 };
  for (const source of [{ file: 'assets/photo.jpg' }, { file: 'assets/photo.jpg?name=.pdf' }, { mediaType: 'image' },
    { file: 'https://example.org/book.pdf', mediaType: 'pdf' }, { unresolved: true }]) {
    const card = { ...node, ...source };
    assert.deepEqual(normalizeScene({ ...scene, nodes: [{ ...card, pdfProgress }] }).nodes, [card]);
  }
});

const highlight: PdfAnnotation = {
  id: 'mark-1', page: 2, color: 'green', quote: '第一行\n第二行', note: '',
  rects: [{ x: 0, y: .1, width: 1, height: .02 }, { x: .1, y: .15, width: .35, height: .02 }],
};
const pageNote: PdfAnnotation = {
  id: 'page-1', page: 4, color: 'pink', quote: '', note: '  评语\n;;;\n<strong>保留原文</strong>  ', rects: [],
};

test('highlights and page notes round-trip per PDF card in SiYuan documents and JSON Canvas', () => {
  const scene = createScene('PDF 批注');
  const file = { ...geometry, kind: 'file', color: 'neutral', file: 'assets/book.pdf' } as const;
  scene.nodes = [
    { ...file, id: 'first', pdfProgress: { page: 5, scale: 1.5 }, pdfAnnotations: [highlight, pageNote] },
    { ...file, id: 'second', mediaType: 'pdf', pdfAnnotations: [{ ...highlight, color: 'blue', note: '同一个文件，另一张卡片' }] },
    { ...file, id: 'third', file: '/assets/book.PDF?v=3#page=4', mediaType: 'file', pdfAnnotations: [{ ...pageNote, color: 'yellow' }] },
    { ...file, id: 'plain' },
  ];
  const reopened = parseCanvasDocument(canvasDocumentContent(scene)).scene;
  assert.deepEqual(reopened.nodes, scene.nodes);
  const exported = exportJsonCanvas(reopened);
  assert.deepEqual((exported.nodes[0][EXT] as Record<string, unknown>).pdfAnnotations, [highlight, pageNote]);
  assert.equal(Object.hasOwn(exported.nodes[3][EXT] as object, 'pdfAnnotations'), false);
  assert.deepEqual(importJsonCanvas(JSON.stringify(exported)).scene.nodes, scene.nodes);
  const copy = normalizePdfAnnotations([highlight])!;
  assert.notEqual(copy[0], highlight);
  assert.notEqual(copy[0].rects[0], highlight.rects[0]);
  assert.equal(normalizePdfAnnotations([]), undefined);
});

test('invalid PDF annotations fail without truncating notes, accepting unsafe positions or overwriting a card', () => {
  const scene = createScene('PDF 校验');
  const card = { ...geometry, id: 'pdf', kind: 'file', color: 'neutral', file: 'assets/book.pdf' } as const;
  const check = (pdfAnnotations: unknown) => normalizeScene({ ...scene, nodes: [{ ...card, pdfAnnotations }] });
  const rect = highlight.rects[0];
  for (const invalid of [
    null, false, {}, [null], [highlight, highlight], [{ ...highlight, extra: 'unknown' }],
    ...['', '../unsafe', 1].map(id => [{ ...highlight, id }]),
    ...[NaN, Infinity, 0, -1, 1.5, 2 ** 53, '2'].map(page => [{ ...highlight, page }]),
    ...[{ x: NaN }, { x: -.1 }, { y: Infinity }, { y: 1 }, { width: 0 }, { height: -1 }, { width: 1.1 },
      { x: .5 }, { height: 1 }, { width: '1' }].map(change => [{ ...highlight, rects: [{ ...rect, ...change }] }]),
    [{ ...highlight, rects: [{}] }], [{ ...highlight, rects: [null] }], [{ ...highlight, color: 'red' }], [{ ...highlight, rects: [] }],
    [{ ...highlight, quote: ' ' }], [{ ...pageNote, note: '  ' }], [{ ...pageNote, quote: 'no location' }],
    [{ ...highlight, note: '文'.repeat(MAX_PDF_NOTE + 1) }], [{ ...highlight, quote: 'x'.repeat(MAX_PDF_QUOTE + 1) }],
    [{ ...highlight, rects: Array(MAX_PDF_RECTS + 1).fill(rect) }],
    Array.from({ length: MAX_PDF_ANNOTATIONS + 1 }, (_, id) => ({ ...highlight, id: String(id) })),
  ]) assert.throws(() => check(invalid), /PDF 批注|PDF 卡片/);
  const full = { ...highlight, rects: Array(MAX_PDF_RECTS).fill(rect), quote: 'x'.repeat(MAX_PDF_QUOTE), note: '文'.repeat(MAX_PDF_NOTE) };
  assert.deepEqual(normalizePdfAnnotations([full]), [full]);
  const many = Array.from({ length: MAX_PDF_ANNOTATIONS }, (_, id) => ({ ...pageNote, id: String(id) }));
  assert.deepEqual(normalizePdfAnnotations(many), many);
  assert.throws(() => check(many.map(mark => ({ ...mark, note: full.note }))), /文字总量/);
  const broken = { ...geometry, type: 'file', id: card.id, file: card.file, [EXT]: { pdfAnnotations: [highlight, highlight] } };
  assert.throws(() => importJsonCanvas({ nodes: [broken] }), /批注 ID/);
  for (const source of [{ file: 'assets/image.png' }, { file: 'https://example.org/book.pdf' }, { mediaType: 'image' }, { unresolved: true }]) {
    assert.throws(() => normalizeScene({ ...scene, nodes: [{ ...card, ...source, pdfAnnotations: [pageNote] }] }), /本地 PDF/);
  }
});

test('PDF ink keeps page coordinates, order and pressure independently of other cards, highlights and board ink', () => {
  const scene = createScene('PDF 手写批注');
  const card = { ...geometry, kind: 'file', color: 'neutral', file: 'assets/book.pdf' } as const;
  const dot: PdfInkStroke = { page: 1, color: '#ff7700', width: 1, points: [0, 0] };
  const pen: PdfInkStroke = { page: 3, color: '#AbCd12', width: 32, points: [20.5, 8, 252, 491.2, PDF_INK_UNITS, 0], pressure: [0, 127, 255] };
  const strokes = [dot, pen, { ...dot, page: 3 }, { ...pen, page: 1 }];
  scene.nodes = [
    { ...card, id: 'a', pdfProgress: { page: 3, scale: 2 }, pdfAnnotations: [pageNote, highlight], pdfInk: strokes },
    { ...card, id: 'b', mediaType: 'pdf', pdfInk: [dot] },
    { ...card, id: 'c', mediaType: 'file', file: '/assets/book.PDF?q=1#page=4', pdfInk: [pen] },
    { ...card, id: 'd' },
  ];
  const boardStroke = { color: '#00AA00', width: 3, points: [-2100, 4321], pressure: [160] };
  setInkStrokes(scene, [boardStroke]);
  const reopened = parseCanvasDocument(canvasDocumentContent(scene)).scene;
  assert.deepEqual(reopened.nodes, scene.nodes);
  const output = exportJsonCanvas(reopened);
  assert.deepEqual((output.nodes[0][EXT] as Record<string, unknown>).pdfInk, strokes);
  assert.equal(Object.hasOwn(output.nodes[3][EXT] as object, 'pdfInk'), false);
  const imported = importJsonCanvas(JSON.stringify(output)).scene;
  assert.deepEqual(imported.nodes, scene.nodes);
  assert.deepEqual(inkStrokes(imported), [boardStroke]);
  const copy = normalizePdfInk(strokes)!;
  assert.notEqual(copy[1].points, pen.points);
  assert.notEqual(copy[1].pressure, pen.pressure);
  assert.equal(normalizePdfInk([]), undefined);
});

test('PDF ink rejects malformed data, unrelated resources and oversized drawings without losing existing strokes', () => {
  const scene = createScene('PDF 手写校验');
  const card = { ...geometry, id: 'pdf', kind: 'file', file: 'assets/book.pdf', color: 'neutral' } as const;
  const stroke = { page: 1, color: '#001122', width: 2, points: [11, 22], pressure: [133] };
  const check = (pdfInk: unknown) => normalizeScene({ ...scene, nodes: [{ ...card, pdfInk }] });
  for (const invalid of [
    null, false, {}, [null], [1], [{ ...stroke, extra: 'unknown' }], [{ ...stroke, color: 'url(#id)' }],
    ...[0, -1, 1.5, 2 ** 53, NaN, '2', undefined].map(page => [{ ...stroke, page }]),
    ...[0, -1, 33, NaN, '1'].map(width => [{ ...stroke, width }]),
    ...[[], [1], [-.01, 0], [0, PDF_INK_UNITS + .01], [NaN, 0], [0, Infinity]].map(points => [{ ...stroke, points }]),
    ...[null, [], [1, 2], [-1], [1.5], [256], ['0']].map(pressure => [{ ...stroke, pressure }]),
  ]) assert.throws(() => check(invalid), /手写/);
  const pdfInk = [stroke];
  for (const source of [{ file: 'assets/image.png' }, { file: 'https://example.org/book.pdf' }, { mediaType: 'image' }, { unresolved: true }, { kind: 'text', text: 'a' }]) {
    assert.throws(() => normalizeScene({ ...scene, nodes: [{ ...card, ...source, pdfInk }] }), /本地 PDF/);
  }
  const foreign = { ...geometry, type: 'file', id: 'x', [EXT]: { pdfInk } };
  for (const file of ['../book.pdf', 'https://example.org/book.pdf', 'assets/book.png', 'siyuan://blocks/' + DOC]) {
    assert.throws(() => importJsonCanvas({ nodes: [{ ...foreign, file }] }), /本地 PDF/);
  }
  assert.throws(() => importJsonCanvas({ nodes: [{ ...foreign, file: card.file, [EXT]: { pdfInk: [{ ...stroke, page: 0 }] } }] }), /手写页码/);
  const full = { ...stroke, points: Array(MAX_INK_STROKE_POINTS * 2).fill(501.125), pressure: Array(MAX_INK_STROKE_POINTS).fill(240) };
  assert.deepEqual(normalizePdfInk([full]), [full]);
  assert.throws(() => check([{ ...full, points: [...full.points, 1, 2] }]), /单条手写笔画/);
  assert.throws(() => check(Array(MAX_INK_STROKES + 1).fill(stroke)), /手写笔画/);
  const count = Math.floor(MAX_INK_POINTS / MAX_INK_STROKE_POINTS);
  const pages = Array.from({ length: count }, (_, i) => ({ ...full, page: i + 1 }));
  assert.throws(() => check([...pages, { ...full, page: count + 1 }]), /手写点总数/);
  assert.doesNotThrow(() => check(pages));
  assert.throws(() => normalizeScene({ ...scene, nodes: ['a', 'b'].map(id => ({ ...card, id, pdfInk: pages })) }), /文字总量/);
});

test('external relative resources remain unresolved and export their exact reference without reading paths', () => {
  for (const file of ['images/plot.png', '../attachments/plot.png', 'notes/file.md', '../../outside.png']) {
    const { scene, warnings } = importJsonCanvas({ nodes: [{ id: 'resource', type: 'file', ...geometry, file, subpath: '#Heading' }] });
    assert.equal(scene.nodes[0].kind, 'file');
    assert.equal(scene.nodes[0].kind === 'file' && scene.nodes[0].file, file);
    assert.equal(scene.nodes[0].kind === 'file' && scene.nodes[0].unresolved, true);
    assert.match(warnings.join('\n'), /资源需要单独导入/);
    assert.equal(exportJsonCanvas(scene).nodes[0].file, file);
    assert.equal(exportJsonCanvas(scene).nodes[0].subpath, '#Heading');
  }
});

test('external group backgrounds retain exact relative paths and styles without becoming loadable URLs', () => {
  for (const background of ['../images/bg.png', 'images/bg.png', '../../old-vault/background.webp']) {
    for (const backgroundStyle of ['cover', 'ratio', 'repeat']) {
      const source = { nodes: [{ id: 'Group Background', type: 'group', ...geometry, label: '背景分组', background, backgroundStyle }] };
      const { scene, warnings } = importJsonCanvas(source);
      assert.equal(scene.nodes[0].kind, 'group');
      assert.equal(scene.nodes[0].kind === 'group' && scene.nodes[0].background, background);
      assert.equal(safeCanvasUrl(background), undefined, 'external paths must remain data, never automatic src/backgroundImage URLs');
      assert.match(warnings.join('\n'), /外部背景资源需要单独导入/);
      const exported = exportJsonCanvas(scene);
      assert.equal(exported.nodes[0].background, background);
      assert.equal(exported.nodes[0].backgroundStyle, backgroundStyle);
      const imported = importJsonCanvas(exported).scene;
      assert.deepEqual(imported.nodes, scene.nodes);
    }
  }
  assert.equal(safeCanvasUrl('assets/background.png'), '/assets/background.png');
  assert.equal(safeCanvasUrl('https://example.com/background.png'), 'https://example.com/background.png');
  for (const background of ['javascript:alert(1)', '/etc/secret.png', 'C:/private.png', 'assets/%2e%2e/private.png']) {
    assert.throws(() => importJsonCanvas({ nodes: [{ id: 'bad-group', type: 'group', ...geometry, background }] }), undefined, background);
  }
});

test('valid standard fields and foreign fields from other node types do not collide during re-export', () => {
  const source = { nodes: [
    { ...textNode('Text'), file: 'foreign-file-field', label: 'foreign-label' },
    { id: 'File', type: 'file', ...geometry, file: 'assets/plot.png', subpath: '#Section', text: 'foreign-text' },
    { id: 'Web', type: 'link', ...geometry, url: 'https://example.com/', label: 'foreign-label' },
    { id: 'Group', type: 'group', ...geometry, label: 'Standard label', background: '../images/bg.png', backgroundStyle: 'ratio', text: 'foreign-text' },
  ], edges: [{ id: 'Edge', fromNode: 'Text', toNode: 'File', fromSide: 'left', toSide: 'top', fromEnd: 'none', toEnd: 'arrow', color: '#AbCdEf', label: 'Standard edge', foreign: true }] };
  const scene = importJsonCanvas(source).scene;
  const output = exportJsonCanvas(scene);
  assert.equal(output.nodes[0].file, source.nodes[0].file);
  assert.equal(output.nodes[0].label, source.nodes[0].label);
  assert.equal(output.nodes[1].text, source.nodes[1].text);
  assert.equal(output.nodes[2].label, source.nodes[2].label);
  assert.equal(output.nodes[3].text, source.nodes[3].text);
  assert.equal(output.nodes[3].background, '../images/bg.png');
  assert.equal(output.edges[0].foreign, true);
  assert.deepEqual(importJsonCanvas(output).scene.nodes, scene.nodes);
  assert.deepEqual(importJsonCanvas(output).scene.edges, scene.edges);
});

test('unsafe executable schemes, absolute OS paths and encoded asset traversal fail explicitly', () => {
  for (const file of ['javascript:alert(1)', 'data:image/svg+xml,x', 'file:///etc/passwd', '/etc/passwd', 'C:/Users/private.txt', '\\\\server\\file', 'assets/%2e%2e/private', 'assets/%252e%252e/private', 'assets/%5c..%5cprivate']) {
    assert.throws(() => importJsonCanvas({ nodes: [{ id: 'bad', type: 'file', ...geometry, file }] }), undefined, file);
  }
  for (const url of ['javascript:alert(1)', 'data:text/html,x', 'file:///private', 'https://user:secret@example.com/', 'https://example.com/\nnext']) {
    assert.throws(() => importJsonCanvas({ nodes: [{ id: 'bad', type: 'link', ...geometry, url }] }), undefined, url);
  }
  assert.equal(validateCanvasUrl('https://example.com/image.png'), 'https://example.com/image.png');
  assert.equal(validateCanvasFile('/assets/local.png'), '/assets/local.png');
  assert.equal(safeCanvasUrl('assets/my picture.png'), '/assets/my picture.png');
  assert.equal(safeCanvasUrl('assets/my%20picture.png'), '/assets/my%20picture.png');
  assert.equal(safeCanvasUrl('assets/bad\nimage.png'), undefined);
  for (const path of ['%2fetc/passwd', '%6aavascript%3aalert(1)', '%252fetc/passwd']) assert.throws(() => validateCanvasFile(path), /资源目录/);
});

test('manually conflicting interop extras fail export without replacing standard fields', () => {
  const original = richScene();
  const rootConflict = structuredClone(original); rootConflict.jsonCanvas = { nodes: [] };
  assert.throws(() => exportJsonCanvas(rootConflict), /字段冲突/);
  const nodeConflict = structuredClone(original); nodeConflict.nodes[0].jsonCanvas = { color: '1' };
  assert.throws(() => exportJsonCanvas(nodeConflict), /字段冲突/);
  const edgeConflict = structuredClone(original); edgeConflict.edges[0].jsonCanvas = { label: 'replace' };
  assert.throws(() => exportJsonCanvas(edgeConflict), /字段冲突/);
});

test('unknown root, node, edge and namespaced extension data survive round-trip without prototype pollution', () => {
  const input = JSON.parse(`{"nodes":[{"id":"UPPER","type":"text","x":0,"y":0,"width":200,"height":100,"text":"hello","customNode":{"keep":[1,true]},"__proto__":{"polluted":"node"},"${EXT}":{"vendorFuture":{"keep":"node"}}}],"edges":[{"id":"E","fromNode":"UPPER","toNode":"UPPER","customEdge":42,"${EXT}":{"vendorFuture":["edge"]}}],"customRoot":{"keep":true},"__proto__":{"polluted":"root"},"${EXT}":{"vendorFuture":{"keep":"root"}}}`);
  const scene = importJsonCanvas(input).scene;
  const output = exportJsonCanvas(scene);
  assert.deepEqual(output.customRoot, input.customRoot);
  assert.deepEqual(output.nodes[0].customNode, input.nodes[0].customNode);
  assert.equal(output.edges[0].customEdge, 42);
  assert.deepEqual((output[EXT] as Record<string, unknown>).vendorFuture, input[EXT].vendorFuture);
  assert.deepEqual((output.nodes[0][EXT] as Record<string, unknown>).vendorFuture, input.nodes[0][EXT].vendorFuture);
  assert.deepEqual((output.edges[0][EXT] as Record<string, unknown>).vendorFuture, input.edges[0][EXT].vendorFuture);
  assert.equal(Object.hasOwn(output, '__proto__'), true);
  assert.deepEqual(output.__proto__, { polluted: 'root' });
  assert.equal(Object.getPrototypeOf(output), Object.prototype);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal(({} as Record<string, unknown>).keep, undefined);
});

test('extension text and nesting remain inside shared scene budgets', () => {
  let nested: unknown = 'leaf';
  for (let i = 0; i < 40; i++) nested = { nested };
  assert.throws(() => importJsonCanvas({ nodes: [textNode()], extra: nested }), /嵌套过深/);
  assert.throws(() => importJsonCanvas({ nodes: [textNode()], extra: 'x'.repeat(2_000_001) }), /过大|文字总量/);
  assert.throws(() => importJsonCanvas({ nodes: [{ ...textNode('a'), extra: 'x'.repeat(1_100_000) }, { ...textNode('b'), extra: 'y'.repeat(1_100_000) }] }), /文字总量/);
  const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
  assert.throws(() => importJsonCanvas({ nodes: [textNode()], extra: cyclic }), /嵌套过深/);
  assert.throws(() => importJsonCanvas({ nodes: [textNode()], extra: { invalid: Infinity } }), /JSON 数据/);
});

test('uppercase and Unicode node IDs remain exact while duplicate identifiers fail without remapping loss', () => {
  const nodes = [textNode('ABCDEF-123'), textNode('节点 A')];
  const scene = importJsonCanvas({ nodes, edges: [{ id: 'EDGE', fromNode: 'ABCDEF-123', toNode: '节点 A' }] }).scene;
  assert.deepEqual(scene.nodes.map(node => node.id), ['ABCDEF-123', '节点 A']);
  assert.deepEqual(exportJsonCanvas(scene).nodes.map(node => node.id), ['ABCDEF-123', '节点 A']);
  assert.throws(() => importJsonCanvas({ nodes: [nodes[0], nodes[0]] }), /重复/);
  assert.throws(() => importJsonCanvas({ nodes, edges: [{ id: 'e', fromNode: 'ABCDEF-123', toNode: '节点 A' }, { id: 'e', fromNode: '节点 A', toNode: 'ABCDEF-123' }] }), /重复/);
});

test('node ordering is z-order and geometric group inference does not regroup an explicitly ungrouped native node', () => {
  const original = richScene();
  const imported = importJsonCanvas(exportJsonCanvas(original)).scene;
  assert.deepEqual(imported.nodes.map(node => node.id), original.nodes.map(node => node.id));
  assert.equal(imported.nodes[2].groupId, undefined);
  const standard = importJsonCanvas({ nodes: [
    { id: 'group', type: 'group', x: 0, y: 0, width: 1000, height: 1000, label: '标准分组' },
    { ...textNode('child'), x: 30, y: 30 },
  ] }).scene;
  assert.equal(standard.nodes[1].groupId, 'group');
  assert.deepEqual(standard.nodes.map(node => node.id), ['group', 'child']);
});

test('positive fractional sizes export as at least one pixel and all standard geometry becomes integral', () => {
  const scene = createScene('tiny');
  scene.nodes = [{ id: 'tiny', kind: 'text', text: '', x: -1.6, y: 4.4, width: .1, height: .4, color: 'neutral' }];
  const output = exportJsonCanvas(scene);
  assert.deepEqual([output.nodes[0].x, output.nodes[0].y, output.nodes[0].width, output.nodes[0].height], [-2, 4, 1, 1]);
  assert.equal(importJsonCanvas(output).scene.nodes[0].width, 1);
});

test('all six JSON Canvas presets round-trip and absent endpoints retain none/arrow defaults by omission', () => {
  const nodes = ['1', '2', '3', '4', '5', '6'].map((color, i) => ({ ...textNode(`node-${i}`), color }));
  const { scene } = importJsonCanvas({ nodes, edges: [{ id: 'edge', fromNode: 'node-0', toNode: 'node-1' }] });
  assert.deepEqual(scene.nodes.map(node => node.color), ['red', 'orange', 'yellow', 'green', 'cyan', 'purple']);
  assert.deepEqual(exportJsonCanvas(scene).nodes.map(node => node.color), ['1', '2', '3', '4', '5', '6']);
  assert.equal(Object.hasOwn(scene.edges[0], 'fromEnd'), false);
  assert.equal(Object.hasOwn(scene.edges[0], 'toEnd'), false);
  assert.equal(Object.hasOwn(exportJsonCanvas(scene).edges[0], 'fromEnd'), false);
});

test('unsupported node types, malformed files and mismatched SiYuan references never become silent empty imports', () => {
  assert.throws(() => importJsonCanvas('{broken'), /有效 JSON/);
  assert.throws(() => importJsonCanvas({ type: 'excalidraw', elements: [] }), /未识别/);
  assert.throws(() => importJsonCanvas({ nodes: 'not an array' }), /必须是数组/);
  assert.throws(() => importJsonCanvas({ nodes: [{ ...textNode(), type: 'drawing' }] }), /不支持/);
  assert.throws(() => importJsonCanvas({ nodes: [{ ...textNode(), color: '9' }] }), /颜色/);
  assert.throws(() => importJsonCanvas({ nodes: [{ ...textNode(), color: '#fff' }] }), /颜色/);
  assert.throws(() => importJsonCanvas({ nodes: [{ id: 'doc', type: 'file', ...geometry, file: `siyuan://blocks/${DOC}`, [EXT]: { kind: 'doc', docId: '20261017120001-bcdefgh' } }] }), /引用.*不一致/);
  assert.throws(() => importJsonCanvas({ nodes: [{ id: 'doc', type: 'file', ...geometry, file: `siyuan://blocks/${DOC}`, subpath: 'not-a-fragment' }] }), /以 #/);
  const blank = importJsonCanvas({});
  assert.equal(blank.scene.nodes.length, 0);
  assert.match(blank.warnings.join(''), /空画布/);
});

test('model validates extended fields without changing the shape of legacy scenes', () => {
  const old = createScene('legacy');
  old.nodes = [{ id: 'legacy', kind: 'text', text: 'old', ...geometry, color: 'neutral' }];
  old.edges = [{ id: 'orphan', from: 'legacy', to: 'missing', label: '', color: 'neutral' }];
  assert.deepEqual(normalizeScene(old), old);
  const extended = richScene();
  assert.deepEqual(normalizeScene(extended), extended);
  function invalid(value: unknown) { assert.throws(() => normalizeScene(value)); }
  invalid({ ...old, settings: { readOnly: 'true' } });
  invalid({ ...old, nodes: [{ id: 'bad', kind: 'file', file: '../outside', ...geometry, color: 'neutral' }] });
  invalid({ ...old, nodes: [{ id: 'bad', kind: 'file', file: 'javascript:alert(1)', unresolved: true, ...geometry, color: 'neutral' }] });
  invalid({ ...old, edges: [{ ...old.edges[0], fromEnd: 'circle' }] });
  invalid({ ...old, edges: [{ ...old.edges[0], toSide: 'center' }] });
  invalid({ ...old, nodes: [{ id: 'g', kind: 'group', title: 'g', background: 'javascript:alert(1)', ...geometry, color: 'neutral' }] });
});

test('card display titles round-trip without changing resources, note contents or standard fields', () => {
  const original = richScene();
  const note = original.nodes[2];
  const image = original.nodes[3];
  assert.ok(note.kind === 'text' && image.kind === 'file');
  note.displayTitle = '试验记录';
  image.displayTitle = '网格示意';
  image.titleHidden = true;
  const exported = exportJsonCanvas(original);
  assert.equal(exported.nodes[2].text, '保留便签');
  assert.equal(exported.nodes[2].label, undefined);
  assert.equal(exported.nodes[3].file, 'assets/chart.png');
  assert.deepEqual(exported.nodes[3][EXT], { version: 1, kind: 'file', name: '图表', mediaType: 'image', displayTitle: '网格示意', titleHidden: true });
  assert.deepEqual(importJsonCanvas(exported).scene.nodes, original.nodes);
});

test('optional display-title fields normalize to defaults and reject invalid values', () => {
  const source = { ...textNode(), [EXT]: { displayTitle: '  ', titleHidden: false } };
  const normalized = importJsonCanvas({ nodes: [source] }).scene.nodes[0];
  assert.ok(normalized.kind === 'text');
  assert.equal(normalized.displayTitle, undefined);
  assert.equal(normalized.titleHidden, undefined);
  assert.throws(() => importJsonCanvas({ nodes: [{ ...source, [EXT]: { displayTitle: '字'.repeat(301) } }] }), /卡片显示标题/);
  assert.throws(() => importJsonCanvas({ nodes: [{ ...source, [EXT]: { titleHidden: 'false' } }] }), /必须是布尔值/);
});

test('custom card tags survive native and JSON Canvas round trips on every node kind', () => {
  const scene = richScene();
  for (const node of scene.nodes) node.tags = ['CFD', '论文阅读'];
  assert.deepEqual(normalizeScene(scene), scene);
  const exported = exportJsonCanvas(scene);
  for (const node of exported.nodes) assert.deepEqual(node[EXT]?.tags, ['CFD', '论文阅读']);
  assert.deepEqual(importJsonCanvas(exported).scene.nodes, scene.nodes);
  exported.nodes[0][EXT]!.tags = ['changed'];
  assert.deepEqual(scene.nodes[0].tags, ['CFD', '论文阅读']);
});

test('tag editing accepts hashtag prefixes and separators without changing resource data', () => {
  assert.deepEqual(parseCardTags('#CFD, #论文阅读；CFD\n#网格'), ['CFD', '论文阅读', '网格']);
  assert.equal(parseCardTags(' , ; \n'), undefined);
  assert.equal(normalizeCardTags([]), undefined);
  const scene = richScene(); scene.nodes[3].tags = ['#设备', '设备', '图纸'];
  const normalized = normalizeScene(scene);
  assert.deepEqual(normalized.nodes[3].tags, ['设备', '图纸']);
  assert.equal(normalized.nodes[3].kind === 'file' && normalized.nodes[3].file, 'assets/chart.png');
  assert.equal(normalized.nodes[2].kind === 'text' && normalized.nodes[2].text, '保留便签');
});

test('invalid tag data fails explicitly and old scenes do not gain empty tag fields', () => {
  const original = richScene();
  for (const tags of ['CFD', [1], ['#'], ['with space'], ['a'.repeat(41)], Array.from({length: 21}, (_, i) => 'tag' + i)]) {
    assert.throws(() => normalizeScene({...original, nodes: [{...original.nodes[0], tags}]}), /标签/);
  }
  assert.deepEqual(normalizeScene(original), original);
  const imported = importJsonCanvas({nodes: [{...textNode(), [EXT]: {tags: []}}]}).scene.nodes[0];
  assert.equal(Object.hasOwn(imported, 'tags'), false);
});

test('handwriting survives native and JSON Canvas round trips alongside foreign extensions', () => {
  const scene = richScene();
  const extras = { customRoot: { keep: true }, [EXT]: { vendorFuture: ['preserve'] } };
  scene.jsonCanvas = extras;
  const strokes = [
    { color: '#aAbBCc', width: 2.5, points: [-1.5, 0, 12, 1.75, 48, -30] },
    { color: '#010203', width: 32, points: [8, 9] },
  ];
  setInkStrokes(scene, strokes);
  const saved = parseCanvasDocument(canvasDocumentContent(scene)).scene;
  assert.deepEqual(saved, scene);
  const output = exportJsonCanvas(saved);
  assert.deepEqual(output.pagescapeInk, { version: 1, strokes });
  const { scene: imported, warnings } = importJsonCanvas(JSON.stringify(output));
  assert.deepEqual(warnings, []);
  assert.deepEqual(imported.nodes, scene.nodes);
  assert.deepEqual(imported.edges, scene.edges);
  assert.deepEqual(imported.jsonCanvas, scene.jsonCanvas);
  inkStrokes(imported)[0].points[0] = 123;
  assert.deepEqual(inkStrokes(saved), strokes);
  setInkStrokes(imported, []);
  assert.deepEqual(imported.jsonCanvas, extras);
  assert.equal(Object.hasOwn(exportJsonCanvas(imported), 'pagescapeInk'), false);
});

test('an ink-only canvas imports without an empty-board warning and erasing restores the legacy shape', () => {
  const scene = createScene('手写');
  const legacy = structuredClone(scene);
  assert.deepEqual(inkStrokes(scene), []);
  assert.equal(inkBounds([]), undefined);
  setInkStrokes(scene, [{ color: '#ABCDEF', width: 1, points: [10, 20] }]);
  const { scene: imported, warnings } = importJsonCanvas(exportJsonCanvas(scene));
  assert.deepEqual(warnings, []);
  assert.deepEqual(inkStrokes(imported), inkStrokes(scene));
  setInkStrokes(scene, []);
  assert.deepEqual(scene, legacy);
});

test('pressure bytes survive native, JSON Canvas and template round trips without changing v1 strokes', () => {
  const scene = createScene('压感');
  const line = { color: '#12aBcD', width: 2.5, points: [-1.25, 0, 1, 2, 3, 4, 5, 6] };
  const pen = { ...line, pressure: [0, 7, 128, 255] };
  const dot = { color: '#222222', width: 1, points: [1, 1] };
  const strokes = [dot, pen, line, { ...dot, pressure: [0] }];
  scene.jsonCanvas = { vendor: [1, 2] };
  setInkStrokes(scene, strokes);
  assert.deepEqual(scene.jsonCanvas.pagescapeInk, { version: 1, strokes: [dot, line, line, dot] });
  const saved = parseCanvasDocument(canvasDocumentContent(scene)).scene;
  assert.deepEqual(inkStrokes(saved), strokes);
  assert.equal(inkStrokes(saved), inkStrokes(saved));
  assert.notEqual(inkStrokes(saved)[1].pressure, pen.pressure);
  const output = exportJsonCanvas(saved);
  assert.deepEqual(output.pagescapeInk, scene.jsonCanvas.pagescapeInk);
  assert.deepEqual(output.pagescapeInkPressure, scene.jsonCanvas.pagescapeInkPressure);
  assert.deepEqual(inkStrokes(importJsonCanvas(JSON.stringify(output)).scene), strokes);
  const pasted = appendTemplate(createScene('粘贴'), { ...saved, name: saved.title }).scene;
  assert.notDeepEqual(inkStrokes(pasted)[1].points, line.points);
  assert.deepEqual(inkStrokes(normalizeScene(pasted)).map(s => s.pressure), strokes.map(s => s.pressure));
});

test('ink append and eraser preserve identities, snapshots, and unrelated metadata', () => {
  const scene = richScene();
  scene.jsonCanvas = { vendor: 'keep' };
  assert.equal(inkStrokes(scene), inkStrokes(scene));
  const pen = { color: '#000000', width: 3, points: [0, 1, 3, 5], pressure: [35, 150] };
  const mouse = { color: '#bbccff', width: 2, points: [6, 7] };
  setInkStrokes(scene, [pen]);
  const before = { ...scene };
  const next = [...inkStrokes(scene), mouse];
  setInkStrokes(scene, next);
  assert.equal(inkStrokes(scene), next);
  assert.equal(inkStrokes(scene)[0], inkStrokes(before)[0]);
  assert.deepEqual(inkStrokes(normalizeScene(before)), [pen]);
  const after = structuredClone(scene);
  setInkStrokes(scene, [mouse]);
  assert.equal(Object.hasOwn(scene.jsonCanvas, 'pagescapeInkPressure'), false);
  assert.equal(inkStrokes(scene)[0], mouse);
  assert.deepEqual(inkStrokes(after), [pen, mouse]);
  setInkStrokes(scene, []);
  assert.deepEqual(scene.jsonCanvas, { vendor: 'keep' });
});

test('older editors may erase, move or replace ink without misassigning pressure', () => {
  const scene = createScene('旧版编辑');
  const a = { color: '#180c39', width: 4, points: [0, 0, 5, 5] };
  const b = { ...a, points: [10, 5, 30, 7] };
  const pen = { ...b, pressure: [34, 255] };
  setInkStrokes(scene, [{ ...a, pressure: [13, 14] }, pen]);
  const edited = (strokes: typeof a[]) => normalizeScene({ ...scene,
    jsonCanvas: { ...scene.jsonCanvas, pagescapeInk: { version: 1, strokes } } });
  assert.deepEqual(inkStrokes(edited([b])), [pen]);
  const changed = [{ ...a, width: 5 }, { ...a, color: '#000000' }, { ...a, points: [0, 0, 5, 6] }];
  assert.deepEqual(inkStrokes(edited(changed)), changed);
  const erased = normalizeScene({ ...scene, jsonCanvas: { pagescapeInkPressure: scene.jsonCanvas!.pagescapeInkPressure } });
  assert.deepEqual(inkStrokes(erased), []);
  setInkStrokes(erased, [b]);
  assert.deepEqual(inkStrokes(normalizeScene(erased)), [b]);
  assert.equal(Object.hasOwn(erased.jsonCanvas!, 'pagescapeInkPressure'), false);
  setInkStrokes(scene, [b, pen]);
  assert.deepEqual(inkStrokes(edited([b])), [b], 'the surviving identical line is ambiguous');
});

test('malformed and oversized pressure data fail before replacing existing ink', () => {
  const scene = createScene('压感');
  const line = { color: '#abcdef', width: 2, points: [0, 0, 1, 1] };
  setInkStrokes(scene, [line]);
  const before = scene.jsonCanvas;
  for (const pressure of [null, 'value', [], [1], [0, 1, 2], [-1, 0], [0, 256], [0, .5], [NaN, 1], [Infinity, 1], ['1', 1], new Array(2)]) {
    assert.throws(() => setInkStrokes(scene, [{ ...line, pressure: pressure as number[] }]), /手写压感/);
    assert.equal(scene.jsonCanvas, before);
  }
  assert.throws(() => importJsonCanvas({ nodes: [], pagescapeInk: { version: 1, strokes: [{ ...line, pressure: [0, 1] }] } }), /手写笔画/);
  const block = (strokes: unknown) => ({ version: 1, strokes });
  const key = '2-1234abcd1234abcd';
  for (const pagescapeInkPressure of [
    null, { version: 2, strokes: {} }, block([]), block({ bad: ['AAE='] }), block({ [key]: 'AAE=' }),
    block({ [key]: ['%%%?'] }), block({ [key]: ['AA=='] }), block({ [key]: [[]] }),
    block({ [key]: Array(MAX_INK_STROKES + 1).fill('AAE=') }),
    block({ '8193-1234abcd1234abcd': [null] }), block({ '8192-1234abcd1234abcd': Array(13).fill(null) }),
  ]) {
    const jsonCanvas = { ...before, pagescapeInkPressure };
    assert.throws(() => normalizeScene({ ...scene, jsonCanvas }), /手写压感/);
    assert.throws(() => importJsonCanvas({ nodes: [], ...jsonCanvas }), /手写压感/);
    assert.throws(() => setInkStrokes({ jsonCanvas }, []), /手写压感/);
  }
  const full = { ...line, points: Array(MAX_INK_STROKE_POINTS * 2).fill(0), pressure: Array(MAX_INK_STROKE_POINTS).fill(255) };
  setInkStrokes(scene, [full]);
  assert.deepEqual(inkStrokes(normalizeScene(scene)), [full]);
});

test('invalid or newer ink is rejected intact on native load, import and edit', () => {
  const scene = richScene();
  const valid = { color: '#123456', width: 3, points: [0, 1] };
  const invalid = [
    null, { ...valid, color: '#abc' }, { ...valid, color: 'url(#paint)' }, { ...valid, extra: true },
    ...[0, 33, '2', NaN, Infinity].map(width => ({ ...valid, width })),
    ...[null, [], [1], [1, 2, 3], [0, '2'], [0, null], [NaN, 0], [0, Infinity], [0, -10_000_001], new Array(2)]
      .map(points => ({ ...valid, points })),
  ];
  for (const pagescapeInk of [null, [], {}, { version: 2, strokes: [valid] }, { version: 1, strokes: {} },
    ...invalid.map(stroke => ({ version: 1, strokes: [valid, stroke] }))]) {
    scene.jsonCanvas = { pagescapeInk };
    assert.throws(() => normalizeScene(scene), /手写/);
    assert.throws(() => importJsonCanvas({ nodes: [], pagescapeInk }), /手写/);
    assert.throws(() => setInkStrokes(scene, []), /手写/);
    assert.equal(scene.jsonCanvas.pagescapeInk, pagescapeInk);
  }
  delete scene.jsonCanvas;
  setInkStrokes(scene, [valid]);
  assert.throws(() => setInkStrokes(scene, [{ ...valid, width: 0 }]), /手写/);
  assert.deepEqual(inkStrokes(scene), [valid]);
});

test('ink limits count pairs and reject oversized strokes and boards without truncation', () => {
  const scene = createScene('手写');
  const dot = { color: '#000000', width: 1, points: [-10_000_000, 10_000_000] };
  const full = { ...dot, points: Array(MAX_INK_STROKE_POINTS * 2).fill(0) };
  setInkStrokes(scene, [dot, full]);
  assert.deepEqual(inkStrokes(normalizeScene(scene)), [dot, full]);
  const load = (strokes: typeof dot[]) => normalizeScene({ ...scene, jsonCanvas: { pagescapeInk: { version: 1, strokes } } });
  assert.throws(() => load([{ ...full, points: [...full.points, 0, 1] }]), /单条手写/);
  assert.throws(() => load(Array(MAX_INK_STROKES + 1).fill(dot)), /手写笔画超过/);
  assert.throws(() => load(Array(Math.floor(MAX_INK_POINTS / MAX_INK_STROKE_POINTS) + 1).fill(full)), /手写点总数/);
});

test('ink geometry covers round caps, dots, taps and fast eraser sweeps crossing between samples', () => {
  const dot = { color: '#123456', width: 6, points: [-8, 4] };
  const line = { ...dot, width: 2, points: [0, 0, 100, 0] };
  assert.deepEqual(inkBounds([dot]), { x: -11, y: 1, width: 6, height: 6 });
  assert.deepEqual(inkBounds([line, dot]), { x: -11, y: -1, width: 112, height: 8 });
  assert.equal(inkPath(dot), 'M -8 4 L -8 4');
  assert.equal(inkPath(line), 'M 0 0 L 100 0');
  assert.ok(hitsInk(dot, { x: -30, y: 8 }, { x: 30, y: 8 }, 1));
  assert.ok(!hitsInk(dot, { x: -8, y: 8.1 }, { x: -8, y: 8.1 }, 1));
  assert.ok(hitsInk(line, { x: 45, y: -30 }, { x: 55, y: 30 }, 0));
  assert.ok(hitsInk(line, { x: 50, y: 3 }, { x: 50, y: 3 }, 2));
  assert.ok(!hitsInk(line, { x: 10, y: 3.1 }, { x: 80, y: 3.1 }, 2));
  assert.ok(hitsInk(line, { x: 102, y: 0 }, { x: 102, y: 50 }, 1));
  assert.ok(!hitsInk(line, { x: 102, y: 2 }, { x: 110, y: 10 }, 1));
});

test('the eraser follows smoothed curves even when the raw corner is far from the painted path', () => {
  const curve = { color: '#000000', width: 1, points: [0, 0, 100, 0, 100, 100] };
  assert.match(inkPath(curve), /Q 100 0 100 50/);
  const painted = { x: 87.5, y: 12.5 }, corner = { x: 100, y: 0 };
  assert.ok(hitsInk(curve, painted, painted, 1));
  assert.ok(!hitsInk(curve, corner, corner, 1));
});
