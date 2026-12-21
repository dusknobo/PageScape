## 画布里的 PDF、图片和网页

- **PDF** 可在卡片内翻页。悬停显示箭头，聚焦后也可用方向键或 Page Up、Page Down。点击预览直接打开当前页。导出 PNG 会保留当前页。
- **图片** 可从「更多工具 → 选择思源已有图片」直接引用。按文件名搜索，单次最多选 20 张，无需再次上传。
- **网页** 在卡片进入视野后自动加载。本地桌面版使用独立临时会话，浏览器版仍受网站嵌入限制。右键标题可以重载或在外部打开。
- **标题与标签** 可通过右键菜单设置。便签和附件支持自定义、隐藏或恢复标题。类型和自定义标签显示在标题下方，隐藏标题后仍可按自定义标题搜索。

导入的网页链接也会自动访问。导出 PNG 会显示完整网址，请在分享前检查链接中的私密参数。网站登录和验证码等限制仍然生效。

## 安装与更新

需要思源 3.8.3 或更高版本。在思源「设置 → 集市 → 插件」搜索 **PageScape**。从 0.7.0 可直接更新，已有画布无需迁移。集市索引刷新前，可下载本页的 **package.zip** 并用 **SHA256SUMS** 校验。

手动升级前请保存画布并禁用插件，将安装包解压至工作空间的 `data/plugins/PageScape/`，确认 `plugin.json` 位于该目录下，再启用插件。仍在使用 0.6.x 的用户请先阅读[旧版迁移说明](https://github.com/dusknobo/PageScape/blob/v0.8.0/README.md#从-06x-升级)。

感谢 [Issue #1](https://github.com/dusknobo/PageScape/issues/1) 的反馈。更多操作见[使用说明](https://github.com/dusknobo/PageScape/blob/v0.8.0/docs/USAGE.zh-CN.md)。

## English

Version 0.8.0 adds in-card PDF navigation, references to existing SiYuan images, automatic web previews, customizable note and attachment titles, and searchable tags. Visible web cards contact their sites automatically, including imported links. Browser embedding restrictions still apply. PNG exports include full web addresses.

Update PageScape in the SiYuan marketplace or download **package.zip**. Version 0.7.0 users can upgrade directly. See the [English guide](https://github.com/dusknobo/PageScape/blob/v0.8.0/README.en.md) for manual installation and migration.
