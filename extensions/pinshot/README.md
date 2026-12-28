# 贴图截图（PinShot）· ZTools 插件

截图 + 贴图二合一的 ZTools 插件。默认是普通截图：框选后复制到剪贴板并留档；想做贴图，切到「截图并贴图」，框选后**双击选区**（或回车、点「完成」）截图就直接钉在屏幕最上层，位置和你框选的位置一模一样。贴图窗口可以拖动、缩放、调透明度，也能复制、另存、OCR、一键关闭。

插件复用 ZTools 宿主自带的截图遮罩和贴图窗口，所以体积很小（只有几十 KB 源码），不额外打包截图引擎。

## 功能

| 命令 | 说明 |
| --- | --- |
| 截图（复制 / 保存） | 默认项：框选后复制到剪贴板，同时存一份到 ZTools 截图目录，不贴图 |
| 截图并贴图 | 框选区域 → 可标注 / 马赛克 / OCR → **双击选区**（回车 / 「完成」同效）贴到屏幕 |
| 剪贴板贴图 | 把剪贴板里的图片直接钉在屏幕上（Ctrl+C 复制图片后使用） |
| 关闭所有贴图 | 一次性清掉屏幕上所有贴图窗口 |
| 贴图面板 | 打开可视化面板，鼠标点选上面四个操作（默认选中「截图」） |

说明：宿主截图遮罩里，「双击选区」和主按钮走的是同一个提交动作，所以这一条命令的按钮是「完成」（点击也贴图），没有独立的「复制」按钮；要复制请用「截图（复制 / 保存）」，或在贴好的图上点「复制图片」。这是宿主限制，不是插件少写代码。

贴图窗口的交互（宿主提供）：

- 拖动：按住左键拖动
- 缩放：滚轮
- 透明度：`Ctrl` + 滚轮
- 关闭：双击，或按 `Esc`
- 右键菜单：复制、另存为、OCR、关闭当前 / 关闭全部
- 鼠标悬停可调出编辑工具条，继续标注后同步回贴图

## 安装

前置条件：ZTools 版本 ≥ `1.3.2.0`（声明式插件架构）。从 ZTools 插件市场安装即可（搜索「贴图截图」/ `pinshot`）。

本地调试时也可以手动安装：

1. 关闭 ZTools；
2. 把整个 `pinshot` 文件夹复制到：
   `%APPDATA%\ZTools\DataV2\Plugins\pinshot`
3. 启动 ZTools，在插件列表里就能看到「贴图截图」。

## 使用

1. 呼出 ZTools（默认双击 `Alt`），输入 `截图` / `截图贴图` / `snipaste`；
2. 面板默认选中「截图（复制 / 保存）」，回车就是框选截图并复制；
3. 要贴图：`Ctrl+Enter`（或选中「截图并贴图」回车），框选后双击选区即可贴到屏幕。
4. 只想把刚复制的图贴出来：`剪贴板贴图`。

想更顺手，可以给「截图贴图」绑定一个全局快捷键（在 ZTools 的插件功能 / 快捷键设置里选择该命令），用起来就和 Snipaste 的 `F1` 一样。

## 权限

插件在 `plugin.json` 里声明了两个权限，均为功能所需：

- `screen`：框选截图、贴图（必需）
- `clipboard`：复制截图、读取剪贴板图片

截图文件由宿主写进自己的截图目录，插件本身不直接读写磁盘，所以没有申请 `fs`。
如果截图时提示「缺少屏幕权限」，到 ZTools 的插件详情里允许「屏幕」权限后重试。

## 实现要点

- 截图：`Screen.captureRegion()`（宿主遮罩，带选区 / 标注 / 贴图按钮 / OCR）。`copyToClipboard: false` 让主按钮变成「完成」，双击选区 / 回车 / 按钮都返回 `action: 'confirm'`；`saveToFile: false` 不自动落盘，`returnDataUrl: true` 拿回图片数据用于贴图。
- 动作分流：`action === 'confirm'` → 用 `dataUrl` + `rect` 贴图；`action === 'pin'` → 宿主已贴，插件不重复贴；`ocr` / `save-as` → 只提示，不贴图。
- 贴图：`Screen.pinImage({ dataUrl, rect })`，带上 `rect` 后贴图会盖在原来的选区位置。
- 用户在遮罩里点「贴图」时，宿主已经完成贴图（返回 `pinned: true` / `action: 'pin'`），插件不会重复贴。
- 剪贴板大图会以缓存文件形式返回，此时改用 `Screen.pinImage({ path })`。
- 失败如实上报：宿主回 `copied: false`（写剪贴板失败）时提示「已保存到 …，但复制到剪贴板失败」，不再谎报「已复制」；OCR 失败（`ocrError`）与 OCR 后复制失败同样按错误处理；`ok: false` / `success: false` 的回包一律当失败，不会被当成「用户取消」。
- `no-view` 命令失败时直接 `throw`，由宿主在启动条 / 全局快捷键上统一提示失败；面板里调用时 `catch` 后用 Toast 展示具体原因。
- 宿主能力只用官方 SDK（`Screen.*` / `Clipboard.readImage`），`minAppVersion` 已保证可用，不再自带 IPC 兜底。

## 目录结构

```
pinshot/
├─ plugin.json          # 插件清单：命令、权限、关键词
├─ package.json         # 仅声明 type: module，无运行时依赖
├─ tsconfig.json        # ES2022 + NodeNext，outDir 指到 dist/
├─ icon.svg
├─ src/
│  ├─ index.ts          # 界面 + 命令 + 宿主能力适配
│  ├─ pinshot.ts        # 纯逻辑（可单测，不依赖宿主）
│  └─ i18n.ts           # 中英文案（createTranslator）
├─ tests/pinshot.test.mjs
└─ README.md
```

`dist/` 是编译产物，不提交；本地调试时用仓库脚本从 `src/` 生成。

## 开发与测试

在 ZTools 扩展大仓（`ZToolsTeam/ZTools-extensions`）里开发时：

```bash
node scripts/build-declarative.mjs pinshot          # tsc 编译 src → dist
node scripts/scan-plugin-security.mjs extensions/pinshot
node --test extensions/pinshot/tests/*.test.mjs
```

脱离大仓、只想跑逻辑单测时，直接 `node --test tests/pinshot.test.mjs`（依赖 `dist` 已编译）。

## 卸载

删除 `%APPDATA%\ZTools\DataV2\Plugins\pinshot` 文件夹并重启 ZTools。

## 已知限制

- 截图遮罩里「双击选区」和主按钮是同一个提交动作，所以这条命令的主按钮是「完成」而不是「复制」，也没有只复制不贴图的按钮；要只复制请用「截图（复制 / 保存）」。
- 贴图需要把截图以 base64 回传给插件，超大选区（例如 4K 全屏照片）会稍慢；日常框选没有感知。
- 贴图位置依赖宿主返回的 `rect`，多显示器 / 不同缩放比例下由宿主负责换算。
- 插件不保存贴图历史，截图文件由 ZTools 的截图目录统一管理。
