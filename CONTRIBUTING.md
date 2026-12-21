# 开发与贡献

## 项目结构

```text
src/                 插件入口与正文子页卡片
src/canvas/          画布视图、模型、保存、引用、模板和导航
i18n/                命令名称
scripts/             构建、校验、安装、迁移及示例生成
tests/               数据模型与隔离编辑器测试
docs/                使用说明、演示图片及发布说明
```

Node.js 22+：

```sh
npm ci
npm run typecheck
npm test
npm run build
npm run verify:package
```

单元测试可在 Windows、Linux 和 macOS 运行，不访问个人笔记。CI 在 Node.js 22 和 24 上执行类型检查、单元测试与打包校验。

## 编辑器集成测试

编辑器集成测试默认在 Windows 使用 Microsoft Edge 和端口 `6807` 对应的项目目录 `.test-workspace`。每个测试会先核对工作空间路径，拒绝写入其他目录。媒体卡片测试还支持用 `SIYUAN_TEST_CHROMIUM` 指定本机 Chrome 可执行文件。

1. 创建 `.test-workspace`、`.test-home` 和 `.qa` 目录。
2. 使用思源内核 `serve` 启动该工作空间，端口 `6807`，测试授权码为 `child-cards-isolated-test`；`--home-dir` 使用 `.test-home`，`--wd` 指向思源安装的 `resources` 目录。
3. 构建后运行相应测试。

```sh
npm run build
npm run test:canvas-documents
npm run test:canvas-safety
npm run test:canvas-inline
npm run test:canvas-features
npm run test:canvas-parity
npm run test:plugin-id
npm run test:canvas-images
npm run test:canvas-titles
npm run test:canvas-tags
npm run test:canvas-pdf
npm run test:canvas-pdf-preview-integration
```

PDF 翻页集成测试需要先运行 `test:canvas-pdf` 安装测试插件。下面的组件测试无需启动工作空间。PDF 测试读取思源自带的 PDF.js，原生网页测试使用独立的 Electron 测试目录。

```sh
npm run test:canvas-navigation
npm run test:canvas-dialog-theme
npm run test:canvas-connection
npm run test:canvas-pdf-preview
npm run test:canvas-pdf-storage
npm run test:canvas-ink
npm run test:canvas-pressure
npm run test:canvas-ink-storage
npm run test:canvas-web-preview
npm run test:canvas-native-webview
```

`test:canvas-safety` 使用 `test:canvas-documents` 生成的隔离测试夹具。测试截图和记录放在 `.qa/`，不提交到仓库。

## 修改与发布

- 0.7.0 起内部 ID 为 `PageScape`；保留旧版数据格式标识和迁移逻辑，改名时必须验证原块备份、已有布局及引用。
- 保存和导入失败应保留原内容；不要用空场景修复损坏的持久化数据。
- 自定义块中不嵌套 Protyle；文档原文编辑保留在独立 Canvas 中。
- 新增持久化字段时同步维护模型校验、JSON Canvas 交换和必要测试。
- 发布时更新 `plugin.json`、`package.json`、锁文件和更新记录，并创建与版本一致的 `vX.Y.Z` 标签。

### 唯一发布仓库

源码、集市提交和版本发布统一使用 `dusknobo/PageScape`；`plugin.json.name` 为 `PageScape`，`plugin.json.url` 指向本仓库。旧版 `siyuan-child-cards` 数据通过显式迁移入口升级；读取与写入笔记或工作空间文件均使用思源 API。

发布时将经过验证的 `main` 和对应版本标签推送到主仓库：

```sh
git push origin main
git push origin vX.Y.Z
```

发布工作流重新检查并生成 `package.zip`。集市从本仓库的 Latest Release 读取安装包；发布完成后核对下载和 `SHA256SUMS`。

## 界面示例

```sh
npm run docs:screenshot
```

该命令使用真实画布视图组件与专门编写的演示内容生成 `docs/images/overview.png` 和集市用的 `preview.png`，需要本机 Microsoft Edge。它不会连接思源内核或读取用户笔记。
