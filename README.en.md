# PageScape · 页境

**Let pages unfold. Let knowledge connect.**

[中文说明](README.md) · [Download](https://github.com/dusknobo/PageScape/releases/latest) · [Changelog](https://github.com/dusknobo/PageScape/blob/main/CHANGELOG.md)

PageScape is a SiYuan plugin for live child-document previews and editable, document-backed canvases. Use a canvas inside a note or open it in a dedicated tab. Multiple notes can embed the same canvas.

![PageScape interface with demonstration content](docs/images/overview.png)

## Features

- **Live child cards:** preview direct child documents inside the parent note, with configurable columns, height and images.
- **Shared inline Canvas:** insert an existing canvas or create one at the cursor; all references share the same source layout.
- **Document, text and media cards:** Markdown notes, document fragments, images, PDFs, audio, video and web links.
- **Drawing and reading** – Draw with pen pressure and save each PDF card’s highlights, notes, page and zoom with the board.
- **Layout tools:** multi-selection, copy/paste, undo/redo, colors, alignment, distribution, grid and connection-based tree layouts.
- **Groups and connections:** collapsible groups, background images, labeled edges, directional arrows, reconnection and endpoint navigation.
- **Follow children:** automatically add new child documents without moving existing cards. Removed children are marked; manually removed cards stay excluded.
- **Navigation:** search card titles, text and loaded previews, use a minimap and jump to groups.
- **Reverse references:** find canvases that reference a document and notes that embed a canvas, then jump to the result.
- **Templates:** built-in study, paper-reading and module templates; save custom templates as native SiYuan canvas documents.
- **Document-backed storage:** automatic saving, save-copy, conflict protection, JSON Canvas import/export and PNG export.

## Freehand drawing

Click **手写** on an inline or standalone canvas. Choose a color and a width from 1 to 20 px, then draw with a mouse, stylus or finger. **橡皮** erases entire strokes. Undo and redo work for both tools. Drag with Space held to pan, or use Ctrl and the mouse wheel to zoom. Click **完成** or press Esc to return to the cards.

**压感** enables pen pressure by default. Use the slider to set the maximum width. The button shows current pressure as you draw and peak pressure when you lift the pen. Click it to return to fixed width. This preference is saved locally. Mouse, finger and pen input without usable pressure retain a fixed width.

Board strokes save automatically and appear in the minimap, thumbnail and PNG export. They stay in place when cards move or PDF pages change. Handwriting recognition is unavailable.

### Handwriting on PDF pages (development build)

Hover over a local PDF card and click the **pencil** at the top right. Use the upper toolbar to draw, erase, pan, adjust color and width or toggle pen pressure. Turn pages or zoom with the lower controls. Click **✓** or press **Esc** to return to text selection.

Strokes follow the page when you zoom or pan and reappear when you return to that page. Each card keeps its own marks in the board document. The PDF stays unchanged. PNG exports include the current page’s ink and highlights. JSON Canvas exports retain annotations for all pages.

## Media and tags

- **Read PDFs inside cards** – Each card saves its page and zoom in the board document. SiYuan sync carries them to other devices running a compatible version of PageScape. Drag to select text and press Ctrl+C to copy. Hover for page, zoom and fit controls, or use Ctrl and the mouse wheel to zoom just the PDF. Drag empty page space to pan a zoomed page. Drag the header to move the card. To open the current page in a separate reader, use the top-right icon or the header menu. Scans without a text layer cannot be selected.
- **Reuse images** – Choose “选择思源已有图片” under More tools to find existing images by filename and reference up to 20 at once without uploading them again.
- **Titles and tags** – Right-click a note or attachment to customize, hide or restore its title. Hidden custom titles remain searchable. Type labels and custom tags appear below the title. These changes stay on the canvas and leave source notes and attachments unchanged.
- **Web previews** – Visible web cards automatically visit their URLs, including links imported from `.canvas` files. The local desktop app uses an isolated temporary session. Browsers use a sandboxed iframe subject to embedding rules. Site login and verification requirements still apply. Right-click a header to reload the page or open it externally.

Check web links before sharing a PNG. The image includes the full URL, which may contain private query parameters, along with the title and tags.

## Install or update

Requires SiYuan **3.8.3** or later. Search for **PageScape** under Settings → Marketplace → Plugins. Users of 0.7.0 and 0.8.0 can update directly. For manual upgrades, save your boards and disable the plugin before replacing its files.

**Use a version that supports PDF handwriting on every device that edits a shared board.** Older releases may discard ink and annotations when saving. Select PDF text and click the speech bubble at the top right to highlight it or add a comment. With no selection, use the same button to write a page note or browse annotations.

### Manual installation

1. Download `package.zip` from the [latest release](https://github.com/dusknobo/PageScape/releases/latest).
2. Extract it into `<workspace>/data/plugins/PageScape/` (case-sensitive).
3. Check that `plugin.json` and `index.js` are directly inside that folder, then enable **PageScape** in SiYuan.

The package ID is **`PageScape`** from 0.7.0 onward. This repository is the single source for development, marketplace submission and releases.

### Upgrading from 0.6.x

Save and close legacy editors, disable `siyuan-child-cards`, and install the new plugin. Run **Migrate Legacy Plugin ID** in the command palette or Canvas menu. Review the counts before choosing **Migrate**.

Original blocks are backed up under `data/storage/petal/PageScape/plugin-id-backups/` before any block update. Migration preserves block IDs, content, layouts and references while changing the plugin namespace. Legacy storage is copied, with the original directory retained. Conflicting target files stop migration; import receipts prevent a repeated run from overwriting later new-plugin changes. Only open, unencrypted notebooks are scanned; reopen other notebooks and run migration again when needed.

## Quick start

| Entry | Action |
| --- | --- |
| `/cards` or `/childcards` | Insert live child-document preview cards |
| `/embedcanvas` or `/inlinecanvas` | Insert or reference an editable canvas at the cursor |
| `/newcanvas` | Create a new canvas document and dedicated tab |
| `/canvas` | Open an existing canvas |

Use the compact toolbar for common actions. **More tools** expands following, layout, attachment, settings and export controls. Current canvas tool labels are primarily Chinese; English slash commands and command-palette entries are available.

Double-click a text card to edit it. In a dedicated Canvas tab, document cards can open a native editor that edits the original document. In an inline canvas, double-clicking a document card opens its source document.

## Storage and scope

- Each canvas is owned by a native SiYuan document. Embed blocks store a reference to that document, rather than another copy of the scene.
- Deleting a reference or removing a card does not delete the source document.
- Canvas documents use SiYuan's configured document history and synchronization. PageScape does not configure a server or enable synchronization itself.
- Search covers card metadata, text notes and loaded document previews, rather than the full text of every referenced document.
- Reverse-reference results cover readable canvases in open notebooks and are separate from SiYuan's native backlink statistics.
- JSON Canvas exchange preserves layout and SiYuan-specific metadata; it does not convert a SiYuan workspace into an Obsidian vault.
- Mobile currently shows summaries. Live collaborative editing is not included.

See the [detailed Chinese manual](https://github.com/dusknobo/PageScape/blob/main/docs/USAGE.zh-CN.md) for editing, templates, migration and recovery behavior.

## Development

Node.js 22 or newer:

```sh
npm ci
npm run typecheck
npm test
npm run build
npm run verify:package
```

`dist/` contains installable files; `package.zip` is the release archive. Tests, caches, notes, credentials and local runtime state are excluded from the package. See [CONTRIBUTING.md](https://github.com/dusknobo/PageScape/blob/main/CONTRIBUTING.md) for isolated editor tests.

## License

[MIT](https://github.com/dusknobo/PageScape/blob/main/LICENSE).
