## 画布手写与 PDF 阅读

- **手写与压感**　在正文或独立画布点「手写」，用鼠标、手指或触控笔画图。支持压感、固定笔宽、整笔擦除和撤销重做。笔迹固定在画布上，翻动 PDF 或移动卡片时留在原位。
- **卡片内阅读**　拖选 PDF 文字后按 Ctrl+C 复制。用底部按钮翻页或缩放，也可按住 Ctrl 滚动缩放。拖标题移动卡片，点击右上角的打开图标在思源阅读器中打开当前页。选字、拖动和手写不会触发跳转。没有文字层的扫描件无法直接选字。
- **跨设备续读**　同一个 PDF 可以放在多张卡片里，各自保存页码和缩放比例。等画布显示「已保存」后，通过思源同步画布文档和附件，在另一台设备上打开即可继续阅读。只读画布不会写入进度。
- **导出**　PNG 保留笔迹和 PDF 当前页。JSON Canvas 使用 PageScape 扩展保留笔迹、压感和阅读进度。

## 安装与更新

需要思源 3.8.3 或更高版本，画布编辑主要支持桌面端和桌面浏览器。从 0.7.0 或 0.8.0 可直接升级。**请将所有设备上的 PageScape 更新至 v0.9.4 或更高版本后再编辑共享画布**，旧版无法显示笔迹，保存时可能丢失阅读进度。

在思源「设置 → 集市 → 插件」搜索 **PageScape**。等待集市索引更新期间，也可下载本页的 **package.zip**，使用 **SHA256SUMS** 校验。手动更新前请保存画布并禁用插件，将安装包解压至工作空间的 `data/plugins/PageScape/`，确认该目录直接包含 `plugin.json` 后启用插件。

[中文使用说明](https://github.com/dusknobo/PageScape/blob/v0.9.4/docs/USAGE.zh-CN.md) · [从 0.6.x 升级](https://github.com/dusknobo/PageScape/blob/v0.9.4/README.md#从-06x-升级)

## English

Draw on inline or standalone canvases with pressure-sensitive pens, a mouse or touch. Ink stays on the board when you move a card or turn a PDF page. Select and copy PDF text, zoom and turn pages inside cards. Drag the header to move a card or use the top-right button to open the current page in SiYuan’s reader.

Each card saves its page and zoom in the canvas document. Sync the document and attachments with SiYuan to resume on another device. **Update all devices to v0.9.4 or later before editing shared boards.** Older versions cannot display ink and may discard reading progress.

Requires SiYuan 3.8.3 or later. Update from the marketplace or download **package.zip**. See the [English guide](https://github.com/dusknobo/PageScape/blob/v0.9.4/README.en.md) for installation instructions.
