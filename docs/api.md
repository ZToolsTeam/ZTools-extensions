[English](en/api.md) | **简体中文**

# API 参考

插件只依赖一个包：`@ztools/declarative-ui`。它提供界面组件、Hook 和常用系统能力（提示、剪贴板、存储等）。本文按用途介绍每一项能做什么、有哪些要注意的地方；**准确的类型签名以 [`packages/declarative-ui/dist/`](../packages/declarative-ui/dist/index.d.ts) 里的 `.d.ts` 为准**，编辑器里悬停也能看到。

界面该怎么搭（选哪种布局、动作怎么排）见 [界面规范](ui-guidelines.md)，本文只讲 API 本身。

- [写法](#写法)
- [可用模块](#可用模块)
- [组件](#组件)
- [Hook](#hook)
- [国际化（i18n）](#国际化i18n)
- [系统能力](#系统能力)
- [客户端宿主 API（window.ztools）](#客户端宿主-apiwindowztools)
- [权限](#权限)
- [测试用的 API](#测试用的-api)

## 写法

```tsx
import React, { Detail, ActionPanel, Action, useState } from "@ztools/declarative-ui";

export default function Command() {
  const [count, setCount] = useState(0);
  return (
    <Detail
      markdown={`点击次数：${count}`}
      actions={
        <ActionPanel>
          <Action title="加一" onAction={() => setCount((n) => n + 1)} />
        </ActionPanel>
      }
    />
  );
}
```

- `plugin.json` 的 `entry`（通常是 `dist/index.js`）指向的模块，**默认导出的函数就是插件入口**。
- JSX 编译成 `React.createElement`，所以用了 JSX 的文件要引入 `React`（同样来自 `@ztools/declarative-ui`，不是 npm 上的 react 包）。
- 组件也可以不用 JSX，直接当函数调用：`List.Item({ title: "…" })`、`List({ … }, ...children)`，仓库里不少 `.ts` 插件就是这样写的。
- 有多个命令的插件，在清单里写 `features`（见 [发布规则 · 清单字段](publishing.md#清单字段)），入口模块里按 `code` 导出同名函数（也认 camelCase、PascalCase 和 `<名字>Command` 写法）；找不到时使用默认导出。

## 可用模块

插件运行在客户端界面里，加载时只认下面这些模块，其他一律拒绝（报 `UNAUTHORIZED_MODULE_ACCESS`）。构建时每个文件单独编译、不做打包，所以**第三方 npm 包无论装没装都用不了**，需要的逻辑请自己实现或放进插件源码。

| 引入 | 得到什么 |
| --- | --- |
| `@ztools/declarative-ui` | 全部组件、Hook 和系统能力 |
| `./文件名.js` | 插件自己的其他源文件 |
| `crypto` / `node:crypto` | 精简版：`createHash` / `createHmac`（md5、sha1、sha256）、`randomBytes`（最多 65536 字节）、`randomUUID`；加解密接口不可用。也可以直接用浏览器的 `globalThis.crypto`（WebCrypto） |
| `path` / `node:path` | 精简版：`join`、`resolve`、`dirname`、`basename`、`extname`（只做字符串拼接，统一用 `/`） |

`fs` 等 Node 模块不在其中，引入同样会被拒绝（声明了 `fs` 权限也一样）。读写文件请用 [宿主 API](#客户端宿主-apiwindowztools) 的 `ztools.fs`。

相对路径的规则：

- 只能用 `./` 开头，不能用 `../`。
- 路径一律相对入口文件所在的目录（`dist/`）解析，而不是相对当前文件。所以**源文件都放在 `src/` 同一层**，用 `./logic.js` 这样的路径互相引入；后缀写 `.js`。

## 组件

### List

搜索框 + 列表，三种标准布局都基于它。

| 属性 | 说明 |
| --- | --- |
| `searchText` / `onSearchTextChange` | 搜索框内容。**客户端不会替你过滤列表**，要支持搜索就在 `onSearchTextChange` 里自己过滤 |
| `searchBarPlaceholder` | 搜索框占位文字 |
| `searchBarAccessory` | 搜索框右侧的控件，放一个 `List.Dropdown` 做筛选、排序或数据源切换 |
| `isLoading` | 显示加载状态 |
| `navigationTitle` | 页面标题 |
| `isShowingDetail` | 是否显示右侧预览栏，内容取自选中项的 `detail` |
| `sectionLayout` | 分组排列模式：默认 `"list"`（纵向分组列表）；`"cards"` 将每个 `List.Section` 渲染为自适应多列独立卡片（仅布局一全宽模式生效，适合多数据源榜单并行浏览） |
| `sectionCardVisibleItems` | 卡片模式下每张卡片默认可见条数（默认 `10`，范围 `4~20`），超出部分可在卡片内独立滚动查看 |
| `selectedItemId` / `onSelectionChange` | 控制或监听当前选中项（按 `List.Item` 的 `id`） |
| `onSectionReorder` | 当用户拖拽带有 `id` 且 `reorderable` 的 `List.Section` 调整顺序时调用：`(fromId, toId, position: "before" \| "after") => void` |
| `filterBar` | 搜索框下方的单行状态条：`{ summaryText, actions }`，`actions` 每项 `{ id, title, icon?, onAction }`，最多放 2 个全局动作 |
| `subList` | 布局二、三的右栏明细：`{ title?, subtitle?, emptyText?, checkable?, checked?, onCheckChange?, items }`，`items` 是 `List.Item` 数组 |
| `workbenchPanel` | 布局三的左栏参数：`{ title?, subtitle?, fields, previewCard? }`，`fields` 每项 `{ id, label, type: "select" \| "toggle" \| "text" \| "info", value, options?, onChange? }` |
| `fileInput` / `onFileInput` | 接收拖入或 `⌘/Ctrl+V` 粘贴的文件（`Detail` 与 `Form` 同样支持），详见下方「文件拖入与粘贴输入」 |
| `actions` | 没有选中项（例如列表为空），或选中项没有自己的 `actions` 时，底部使用的动作 |

`metricGrid`、`distributionBar`、`segmentedControl`、`header` 等属性在类型里也有，其中 `metricGrid`、`distributionBar` 按规范不能用，原因见 [界面规范 · 属性约定](ui-guidelines.md#属性约定)。

**`List.Item`**

| 属性 | 说明 |
| --- | --- |
| `id` | 行的唯一标识，选中、测试都靠它 |
| `title` / `subtitle` | 标题和副标题 |
| `icon` | 图标，用 `Icon.*` |
| `accessories` | 行右侧的信息，数组，每项可以是 `{ text }`、`{ tag }`、`{ progress: 0~1 }`、`{ icon }`、`{ date }`，可带 `tooltip`。`text` / `tag` / `progress` 也可写成 `{ value, color }`，颜色只用于高危告警 |
| `keywords` | 额外的搜索关键字（供你自己的过滤逻辑使用） |
| `actions` | 选中这一行时的动作，放一个 `ActionPanel` |
| `detail` | 右侧预览内容，配合 `isShowingDetail` 使用，通常是一个 `Detail` |
| `checkable` / `checked` / `onCheckChange` | 可勾选行，`checked` 可以是 `"indeterminate"` |
| `onSelect` | 被点击或在左侧导航里被选中时调用（布局二用来切换右侧明细） |

**`List.Section`**：分组，属性 `id`、`title`、`subtitle`，可带 `checkable` / `checked` / `onCheckChange` 做分组全选；支持 `collapsible` / `collapsed` / `onCollapseChange` 实现分组折叠收起，`reorderable` + `onMoveUp` / `onMoveDown` / `canMoveUp` / `canMoveDown`（配合 `List.onSectionReorder`）支持拖拽与按钮调整分组顺序，`headerActions` 在分组标题右侧放置最多 2 个轻量动作按钮，`keepWhenEmpty` 在分组暂无条目时保留标题栏。

**`List.EmptyView`**：列表没有条目时显示的空状态（居中的图标、标题和说明，不可选中）。属性 `title`（必填）、`description`、`icon`。放在 `List` 的子元素里，顶层或 `List.Section` 里都可以；列表有条目时不显示，加载中（`isLoading`）先显示加载状态。不要用一条 `List.Item` 冒充空状态：那样它会被当成数据选中、可执行。空列表时按回车和 ⌘K 会使用 `List` 的 `actions`，所以「空列表时回车新建」只需要把新建动作放在 `List` 级。空的 `List.Section` 仍会显示分组标题，不需要时请不要输出这个分组。

```ts
List({ actions: ActionPanel({}, [Action({ title: "新建待办", onAction: create })]) }, [
  ...todos.map((todo) => List.Item({ id: todo.id, title: todo.title })),
  ...(todos.length === 0
    ? [List.EmptyView({ title: "还没有待办", description: "在上方输入内容后按回车即可添加", icon: Icon.CheckCircle })]
    : [])
])
```

**`List.Dropdown`**：属性 `value` / `defaultValue`、`onChange(value)`、`tooltip`，子元素是 `List.Dropdown.Item`（`title`、`value`、`icon`）和 `List.Dropdown.Section`。

### Detail

一篇 Markdown，可选右侧属性栏。属性：`markdown`、`navigationTitle`、`isLoading`、`actions`、`metadata`。

`markdown` 支持标题、列表、表格、引用、代码块、链接与图片。语言写 `math` 的代码块（```` ```math ````）显示为排版后的数学公式（LaTeX 语法，客户端 1.1.8.11 起）；公式写错无法排版时按源码原样显示。公式里不能使用链接、图片等外部资源命令。

`metadata` 放一个 `Detail.Metadata`，子元素可以是：

| 组件 | 属性 |
| --- | --- |
| `Detail.Metadata.Label` | `title`、`text`、`icon` |
| `Detail.Metadata.Link` | `title`、`target`（链接地址）、`text` |
| `Detail.Metadata.TagList` | `title`，子元素 `Detail.Metadata.TagList.Item`（`text`、`icon`、`color`） |
| `Detail.Metadata.Separator` | 分隔线 |

### Form

表单页，属性 `navigationTitle`、`isLoading`、`actions`。字段：

| 组件 | 主要属性 |
| --- | --- |
| `Form.TextField` / `Form.PasswordField` | `id`、`title`、`placeholder`、`value` / `defaultValue`、`onChange`、`error`、`info`、`autoFocus`；`Form.TextField` 还支持 `action: { label, icon?, disabled?, loading?, onAction }` 在输入框右侧并排显示辅助按钮（如「选择文件夹」） |
| `Form.TextArea` | `id`、`title`、`placeholder`、`value` / `defaultValue`、`onChange`、`error`、`info` |
| `Form.Checkbox` | `id`、`title`、`label`、`value` / `defaultValue`、`onChange` |
| `Form.Dropdown` | `id`、`title`、`value` / `defaultValue`、`onChange`、`error`、`info`，子元素 `Form.Dropdown.Item`（`title`、`value`、`icon`）、`Form.Dropdown.Section` |
| `Form.Description` | `title`、`text`，一段说明文字；客户端 1.1.8.11 起可用 `markdown` 显示内容预览（提供时优先于 `text`），支持与 `Detail` 相同的安全 Markdown、图片与 `math` 公式块 |
| `Form.Separator` | 分隔线 |

提交用 `Action.SubmitForm`：`onSubmit(values)` 收到的 `values` 以字段 `id` 为键。表单里 `⌘/Ctrl+Enter` 执行第一个动作。

保存成功后调用 `useNavigation()` 的 `pop()` 关闭表单；要让表单留在原地，就弹一条成功提示（`Toast.Style.Success`）。从其他页面推入的表单，用户打了字还没保存就要离开时，客户端会先问一次是否放弃（直接退出客户端除外），插件不需要自己实现。插件自己调用 `pop()` 不会问。

### 文件拖入与粘贴输入

`List`、`Detail`、`Form` 均支持通过 `fileInput` 与 `onFileInput` 统一接收用户拖入或按 `⌘/Ctrl+V` 粘贴的文件：

```tsx
<List
  fileInput={{
    extensions: [".png", ".jpg", ".webp"],
    allowMultiple: true,
    allowImage: true,
    allowDirectories: false,
  }}
  onFileInput={({ files, source, targetFieldId }) => {
    // files: Array<{ path, name, size, isDirectory }>
  }}
>
```

| 配置项 (`fileInput`) | 说明 |
| --- | --- |
| `extensions` | 允许的文件扩展名数组（不区分大小写，如 `[".pdf"]` 或 `["pdf"]`）；不传表示不限扩展名 |
| `allowMultiple` | 是否允许一次接收多个文件（默认 `true`；设为 `false` 时只取第 1 个匹配项） |
| `allowDirectories` | 是否允许接收文件夹（默认 `false`） |
| `allowImage` | 是否允许将剪贴板中的直接截图/位图落地为临时 PNG 文件后作为文件输入（默认 `false`） |
| `onTextPaste` | 双模插件（既接文件又接文本，如二维码、JSON、哈希）可选的纯文本粘贴回调 `(text: string) => void`，仅在焦点不在非空输入控件时触发 |

回调参数 `FileInputPayload`：

- `files`：通过过滤且已获得客户端读取授权的文件列表，每项含 `{ path, name, size?, isDirectory? }`。
- `directories`：`files` 中由客户端确认是文件夹的路径，只在 `allowDirectories: true` 且确实拖入或粘贴了文件夹时提供。请以它判断哪些是文件夹，不要按名称有没有后缀来猜（文件夹名可以带点，如 `2026.11_票据`）。客户端会为拖入的文件夹签发递归读取授权，插件可以用 `ztools.fs` 列出其中的文件；需要按扩展名导入文件夹内的文件时，建议不传 `extensions`，在插件里统一过滤，这样旧版客户端也不会把带点的文件夹名拦下。
- `source`：来源，`"drop"`（拖入）或 `"paste"`（`⌘/Ctrl+V` 粘贴）。
- `targetFieldId`：当用户在 `Form` 的某个字段或 `workbenchPanel.fields` 的某个字段上拖入/粘贴时，为该字段的 `id`，可用于区分「源文件」与「对比文件 / 密钥文件」等槽位。

注意：当焦点在非空搜索框或表单文本输入框内且剪贴板里是纯文本时，`⌘/Ctrl+V` 保持正常的文本粘贴，不会误触文件导入。

### ActionPanel 与 Action

`ActionPanel` 装一组动作，可以用 `ActionPanel.Section`（`title`）分组、`ActionPanel.Submenu`（`title`、`icon`）做子菜单（子菜单在动作面板中作为分组展示，本身不支持绑定 `shortcut`）。第 1 个直达动作是 `Enter` 主动作，第 2 个默认是 `⌘/Ctrl+Enter` 次动作，其余在 `⌘/Ctrl+K` 动作面板里；若某动作显式声明了 `Ctrl/⌘+Enter`（`{ modifiers: ["ctrl"], key: "return" }`），则底栏与面板统一将该快捷键归属给显式声明者，不再自动占给第 2 顺位。

每个动作都可以带 `title`、`icon` 和 `shortcut`（`{ modifiers: ["ctrl" | "opt" | "alt" | "shift"], key }` 或 `"space"` 等单键名）。推荐统一用 `"ctrl"` 表示主修饰键（macOS 自动对应 `⌘`，Windows 对应 `Ctrl`），同一插件内请勿混用 `"cmd"` 与 `"ctrl"`。注意避让宿主保留热键（`Ctrl/⌘+,`、`Ctrl/⌘+U`、`Ctrl/⌘+Shift+P`、`Ctrl/⌘+K`、`Esc`），以免被客户端屏蔽。

| 动作 | 客户端做什么 |
| --- | --- |
| `Action` | 调用 `onAction`。`onAction` 抛错时客户端显示「操作失败」和错误信息，不需要自己再包一层提示；`style: Action.Style.Destructive` 标记危险操作 |
| `Action.CopyToClipboard` | 把 `content` 写入剪贴板并提示「已复制到剪贴板」，然后调用 `onCopy` |
| `Action.Paste` | 复制 `content` 并向原输入位置发送粘贴请求。macOS 需要辅助功能权限，目标变化时停止。返回只说明按键已发送，不保证目标应用已接收；需要出队的插件应保留可恢复记录，结果未确认时不要自动重试 |
| `Action.OpenInBrowser` | 用系统默认浏览器打开 `url` |
| `Action.ShowInFinder` | 在文件管理器（访达 / 资源管理器）中显示 `path` |
| `Action.OpenWith` / `Action.Open` | 用系统默认程序打开 `path` |
| `Action.Push` | 打开 `target` 指定的下一级视图，`Esc` 返回 |
| `Action.SubmitForm` | 收集表单值，调用 `onSubmit(values)` |

### 图标与颜色

- `Icon`：一组单色线性图标（`Icon.Text`、`Icon.Folder`、`Icon.Trash`、`Icon.Gear`……），完整列表见 [`constants/icons.d.ts`](../packages/declarative-ui/dist/constants/icons.d.ts)。
- `Color`：`Color.Red` 等颜色常量。按规范只在高危告警时使用 `Color.Red`。

## Hook

| Hook | 用途 |
| --- | --- |
| `useState`、`useEffect`、`useMemo`、`useCallback`、`useRef` | 与 React 同名 Hook 的用法一致。`useEffect` 返回的清理函数会在视图卸载时执行，定时器、监听器要在这里清理 |
| `useNavigation()` | 返回 `{ push(view), pop() }`，在代码里打开下一级视图或返回 |
| `usePromise(fn, args?, options?)` | 执行异步函数，返回 `{ data, error, isLoading, revalidate, mutate }` |
| `useCachedPromise(fn, args?, options?)` | 同上，结果放在本插件的内存缓存里，重新进入时先显示上次的数据 |
| `useFetch(url, options?)` | 发 HTTP 请求并解析结果（需要 `network` 权限，见下方「网络请求」） |
| `useCachedState(key, initialValue, options?)` | 带内存缓存的状态，缓存同样只属于本插件；`options.cache` 可指定自己创建的 `Cache` |
| `usePopoutState(key, initialValue)` | 和 `useState` 一样，但用户把插件「弹出到独立窗口」时状态会带过去 |
| `useLocale()` | 返回当前客户端生效语言标识（如 `"zh-CN"` / `"en-US"`），语言切换时自动触发组件重绘 |

## 国际化（i18n）

`@ztools/declarative-ui` 内置完整的运行时国际化 API，配合 `plugin.json` 的多语言元数据，插件可以在切换客户端语言时自动完成热切换。

### SDK 国际化 API

| API | 签名与用途 |
| --- | --- |
| `useLocale()` | `() => string`。在组件内订阅当前运行时语言（当前支持 `"zh-CN"` / `"en-US"`），客户端切换语言时自动触发组件重绘，卸载时自动清理监听 |
| `createTranslator(messages, options?)` | `(messages, { defaultLocale? }) => (key, params?) => string`。创建带 `{var}` 占位符插值的翻译函数；查表回退顺序为「当前语言 → `"en-US"` → `options.defaultLocale` → 键名本身」 |
| `getLocale()` | `() => string`。同步读取当前运行时生效语言标识，适合组件外部的纯函数、动作回调或错误格式化逻辑 |
| `onLocaleChange(listener)` | `(listener: (locale: string) => void) => () => void`。在组件外部订阅语言变更事件，返回幂等的取消订阅函数 |

推荐使用方式：在 `src/i18n.ts` 中集中维护双语词典，在组件入口调用 `useLocale()` 并用 `t(...)` 渲染文案：

```ts
// src/i18n.ts
import { createTranslator } from "@ztools/declarative-ui";

export const t = createTranslator(
  {
    "zh-CN": {
      searchPlaceholder: "搜索条目（共 {count} 项）",
      copyAction: "复制内容"
    },
    "en-US": {
      searchPlaceholder: "Search items ({count} total)",
      copyAction: "Copy Content"
    }
  },
  { defaultLocale: "zh-CN" }
);
```

```tsx
// src/index.tsx
import React, { List, ActionPanel, Action, useLocale } from "@ztools/declarative-ui";
import { t } from "./i18n.js";

export default function Command() {
  useLocale();
  return (
    <List searchBarPlaceholder={t("searchPlaceholder", { count: 3 })}>
      <List.Item
        id="demo"
        title="Example"
        actions={
          <ActionPanel>
            <Action.CopyToClipboard title={t("copyAction")} content="Example" />
          </ActionPanel>
        }
      />
    </List>
  );
}
```

编写词典时请注意：`zh-CN` 与 `en-US` 的键集合必须 100% 一致，不允许空字符串译文，且同名键中的 `{var}` 占位符集合必须完全一致。

### `plugin.json` 多语言元数据

在 `plugin.json` 中通过以下字段向客户端搜索与插件市场提供多语言元数据：

| 字段 | 说明 |
| --- | --- |
| `defaultLocale` | 清单顶层 `name` / `description` / `features` 所使用的默认语言标签（BCP-47，如 `"zh-CN"` 或 `"en-US"`） |
| `categoryId` | 标准英文分类 slug（单分类写字符串如 `"productivity"`，双分类写 2 项数组如 `["files", "productivity"]`），与 `category` 对应：`productivity` / `system` / `files` / `media` / `developer` / `network` / `security` |
| `i18n` | 按 BCP-47 语言标签（如 `"en-US"`）映射的对象，支持 `name`、`description`、`keywords`、`revokedReason`、`features`、`screenshots` |

```json
{
  "defaultLocale": "zh-CN",
  "category": ["文件管理", "办公效率"],
  "categoryId": ["files", "productivity"],
  "i18n": {
    "en-US": {
      "name": "Quick Notes",
      "description": "Capture and search short text snippets",
      "keywords": ["notes", "snippets"],
      "features": {
        "open-notes": {
          "explain": "Open Quick Notes",
          "cmds": ["notes", "memo"]
        }
      },
      "screenshots": [
        { "file": "screenshots/en-US/01.png", "title": "Main View" }
      ]
    }
  }
}
```

注意事项：

- `i18n.<locale>.features` 的每个键名必须真实存在于顶层 `features[].code` 中；若顶层未声明 `features`，则不能填写 `i18n.<locale>.features`。
- **截图路径字段区别**：顶层 `screenshots` 每项使用 `path`（如 `{ "path": "screenshots/01.png" }`），而 `i18n.<locale>.screenshots` 每项使用 `file`（如 `{ "file": "screenshots/en-US/01.png" }`）；两者均要求为 `screenshots/` 目录下的 PNG 相对路径。

## 系统能力

### 定时防休眠

`window.ztools.sys.managePowerSession({ action, mode?, durationMinutes? })` 在 Windows 和 macOS 上管理当前窗口、当前插件的防休眠请求。`action` 为 `status`、`start`、`stop` 或 `toggle`；`mode` 为 `display`（保持屏幕常亮）或 `system`（允许息屏、保持系统运行）；`durationMinutes` 为 0~10080 的整数，0 表示手动停止。

返回实际 `active`、`mode`、`startedAtMs`、`expiresAtMs` 和 `remainingMs`。倒计时由主进程负责，离开插件页面仍继续，关闭所属窗口或退出客户端会释放。停止只释放当前插件的请求，其他应用或插件仍可能保持系统唤醒。该接口不阻止手动锁屏和合盖休眠；调用失败应显示错误，不能当成已关闭或已开启。


| API | 说明 |
| --- | --- |
| `showToast(style, title, message?)` 或 `showToast({ style, title, message })` | 轻提示。`style` 用 `Toast.Style.Success` / `Failure` / `Animated`。返回的句柄可以改 `title`、`message`、`style` 或 `hide()` |
| `showHUD(title)` | 简短的成功提示。客户端里显示为一条成功样式的轻提示（与 `showToast` 的 `Success` 相同），约 1.5 秒后自动消失 |
| `confirmAlert({ title, message?, primaryAction?, dismissAction? })` | 客户端内的确认框，返回用户是否点了确认。危险操作把 `primaryAction.style` 设为 `"destructive"` |
| `Clipboard.copy(content)` / `paste(content)` / `readText()` / `readFiles()` / `readImage()` / `clear()` | 剪贴板。`copy` 失败（内容为空、超过 8 MiB、剪贴板被占用）会抛错，失败时不要提示「已复制」；`readFiles()` 返回剪贴板中的文件路径数组 `string[]`，`readImage()` 返回图片 Data URL 或 `null` |
| `Screen.pickColor(options?)` / `selectRegion(options?)` / `captureRegion(options?)` / `pinImage(options)` / `closePinnedImages(pinId?)` | 跨平台屏幕交互能力（需要 `screen` 权限）：全屏放大镜取色、交互式区域框选、交互式区域截图（支持选区微调、标注工具栏、工具栏贴图与 OCR、直接复制与落盘）以及屏幕置顶贴图管理；用户取消时返回 `null`，失败时原样抛错 |
| `LocalStorage.getItem` / `setItem` / `removeItem` / `allItems` / `clear` | 插件私有的持久存储，按插件 ID 隔离，重启不丢。key 为 1–200 个字符，单个值不超过 4 MiB，值按 JSON 保存 |
| `SecureStorage` | 用系统钥匙串加密保存密钥、令牌等机密，值不超过 64 KiB。加密不可用时 `setItem` 直接报错，不会退回明文；先用 `status()` 检查是否可用。它防的是磁盘和其他程序读到明文，不能防同一客户端里的其他插件 |
| `Cache` | 内存缓存（`get` / `set` / `has` / `remove` / `clear` / `subscribe`），客户端重启后清空。按插件 ID 隔离，其他插件读不到；`new Cache({ namespace })` 的 `namespace` 只用来在本插件内部再分组 |
| `open(target)` | 用系统默认浏览器打开链接 |
| `terminateProcess(pid, options?)` | 结束本机进程，需要 `process` 权限。`options`：`mode`（`graceful` / `force`）、`tree`、`timeoutMs`、`expectedName`（与当前进程名不一致时拒绝，防止 PID 被复用后误杀） |
| `ZToolsHostError` / `isZToolsHostError(err)` | 客户端能力调用失败时抛出的错误类型，`err.code` 是错误码（如 `PROCESS_PROTECTED`、`PLUGIN_PERMISSION_REQUIRED`），按错误码给用户具体提示 |
| `getHostTransport()` | 带本插件身份的底层宿主调用通道，`call(method, params)` 返回宿主的原始响应。一般用不到，优先用上面封装好的 API |

### 多窗口并发存储

`LocalStorage` 和 `SecureStorage` 都提供下面两个方法，作用范围仍是当前插件。用于同一插件的多个窗口可能同时修改一个值的场景，避免「读取后直接 `setItem`」覆盖另一个窗口的修改。

| 方法 | 语义 |
| --- | --- |
| `compareAndSet(key, expected, value): Promise<boolean>` | 仅当当前值与 `expected` 的 JSON 序列化文本一致时，原子写入 `value` 并返回 `true`；不一致返回 `false`，不写入。`expected === undefined` 表示该 key 不存在，与已保存的 JSON `null` 不同 |
| `updateItem(key, update): Promise<T>` | 读取当前值，调用 `update(current)` 生成新值，再尝试原子保存；冲突时重新读取并重新调用回调，最多尝试 8 次。成功返回保存后的值；连续冲突抛 `STORAGE_CONFLICT`。回调结果的 JSON 没有变化时不写入 |

`update` 必须是同步、可重复执行的纯数据转换函数，不能发请求、复制内容、弹提示或修改回调以外的状态。可以修改传入的对象或数组后将其返回，这种修改也会保存；不能只修改而不返回值。需要执行的外部动作放在 `await updateItem(...)` 成功之后。例如：

```ts
await LocalStorage.updateItem('launch-count', current =>
  typeof current === 'number' ? current + 1 : 1
)
```

新值必须可用 JSON 序列化，key 与值大小限制和 `setItem` 一致。`SecureStorage` 的 key 为 1–128 个字符，以字母或数字开头，其余只允许字母、数字、`.`、`_`、`:`、`-`。宿主不支持原子存储、取消、加密或写入失败都会报错；不能将这些错误当作并发冲突，也不能回退为普通 `getItem` + `setItem`。

### 屏幕区域框选与截图（Screen）

`@ztools/declarative-ui` 导出 `Screen` 对象，供截图、OCR、录屏、设计取色等多类插件直接复用宿主的跨平台全屏框选与区域截图界面（视图命令与 `no-view` 无界面命令通用）。使用前需在 `plugin.json` 的 `permissions` 中声明 `"screen"`；若开启 `copyToClipboard: true`，建议同时声明 `"clipboard"`。

#### `Screen.captureRegion(options?)`

唤起宿主跨平台交互式区域截图（支持选区边界微调、内置标注工具栏、直接写入剪贴板与落盘保存）。用户取消时返回 `null`，宿主失败时原样抛错（不会返回伪造数据）。

**参数 `CaptureRegionOptions`**（全部可选）：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `restoreWindow` | `boolean` | 截图结束后是否恢复发起调用的客户端窗口（视图模式通常传 `true`，`no-view` 全局热键通常传 `false`） |
| `showToolbar` | `boolean` | 框选后是否显示悬浮标注与动作工具栏 |
| `autoFinishOnSelect` | `boolean` | 框选释放鼠标后是否立即完成截图（不进入工具栏二次编辑） |
| `allowResize` | `boolean` | 是否允许拖拽选区锚点二次调整边界 |
| `allowAnnotate` | `boolean` | 是否允许使用工具栏中的标注工具 |
| `allowPin` | `boolean` | 是否在工具栏显示「贴图到屏幕」按钮，允许将选区内容置顶悬浮展示 |
| `allowOcr` | `boolean` | 是否在工具栏显示「识别文字（OCR）」按钮，允许直接识别选区内文字 |
| `tools` | `AnnotationToolId[]` | 限定开放的标注工具子集，合法值：`"rect"`、`"ellipse"`、`"arrow"`、`"line"`、`"brush"`、`"highlighter"`、`"mosaic"`、`"text"`、`"step"`、`"eraser"` |
| `copyToClipboard` | `boolean` | 完成后是否由宿主直接将截图写入系统剪贴板 |
| `saveToFile` | `boolean` | 完成后是否落盘为本地图片文件 |
| `returnDataUrl` | `boolean` | 完成后是否额外返回图片 `dataUrl` |

**返回值 `Promise<CaptureRegionResult | null>`**：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `path` | `string \| undefined` | 落盘的截图文件路径（`saveToFile: true` 时返回） |
| `savedAsPath` | `string \| undefined` | 用户在工具栏点击「另存为」后保存的目标路径 |
| `fileSize` | `number \| undefined` | 落盘图片文件的字节大小 |
| `rect` | `{ x, y, width, height }` | 选区在屏幕上的 DIP 坐标与尺寸 |
| `width` / `height` | `number` | 最终导出图片的像素宽度与高度 |
| `displayId` / `scaleFactor` | `number \| undefined` | 所在显示器标识与缩放倍率 |
| `copied` | `boolean \| undefined` | 宿主是否已成功写入系统剪贴板 |
| `clipboardError` | `string \| undefined` | 请求复制但写入剪贴板失败时的错误说明 |
| `annotated` | `boolean \| undefined` | 本次截图是否包含用户绘制的标注 |
| `dataUrl` | `string \| undefined` | 图片 Data URL（`returnDataUrl: true` 时返回） |
| `action` | `"confirm" \| "copy" \| "save-as" \| "pin" \| "ocr" \| undefined` | 用户在工具栏触发的结束动作类型 |
| `pinned` | `boolean \| undefined` | 当 `action` 为 `"pin"` 时，是否已成功创建置顶贴图悬浮窗 |
| `pinId` | `string \| undefined` | 当 `pinned` 为 `true` 时，宿主分配的贴图窗口唯一标识 |
| `ocrText` | `string \| undefined` | 当 `action` 为 `"ocr"` 时，识别得到的文本内容 |
| `ocrEmpty` | `boolean \| undefined` | 当 `action` 为 `"ocr"` 时，选区内未识别到任何文字则为 `true` |
| `ocrError` | `string \| undefined` | 当 `action` 为 `"ocr"` 且识别失败时的错误原因 |

#### `Screen.pinImage(options)`

将本地图片文件或图片 Data URL 作为置顶悬浮窗贴图到屏幕上（需要 `screen` 权限；传入本地 `path` 时该路径必须已具备读取授权）。失败时原样抛错（不会伪造成功）。

**参数 `PinImageOptions`**：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `path` | `string \| undefined` | 本地图片文件绝对路径（与 `dataUrl` 二选一必填，不可同时提供） |
| `dataUrl` | `string \| undefined` | 图片 Data URL（以 `data:image/` 开头，与 `path` 二选一必填） |
| `rect` | `{ x, y, width, height } \| undefined` | 可选，初始悬浮窗在屏幕上的 DIP 位置与尺寸 |
| `opacity` | `number \| undefined` | 可选，初始不透明度，取值范围为 `(0, 1]` |

**返回值 `Promise<PinImageResult>`**：`{ pinId: string, width: number, height: number }`。

#### `Screen.closePinnedImages(pinId?)`

关闭已打开的屏幕贴图悬浮窗（需要 `screen` 权限）。传入 `pinId` 时仅关闭对应贴图，不传则关闭全部贴图；返回实际关闭的贴图数量（`Promise<number>`），宿主失败时原样抛错。

#### `Screen.selectRegion(options?)`

仅进行屏幕区域框选而不导出图片，适合录屏、局部监控或坐标测量类插件。用户取消时返回 `null`。

- 参数：`{ restoreWindow?: boolean, autoFinishOnSelect?: boolean }`
- 返回：`Promise<{ rect: { x, y, width, height }, displayId?: number, scaleFactor: number } | null>`

#### 多插件复用示例

```ts
import { Screen, showHUD, showToast, Toast } from "@ztools/declarative-ui";

// 1. 视图命令或标注截图插件：开启标注、贴图与 OCR 工具栏
const shot = await Screen.captureRegion({
  restoreWindow: true,
  showToolbar: true,
  allowResize: true,
  allowAnnotate: true,
  allowPin: true,
  allowOcr: true,
  tools: ["rect", "arrow", "mosaic", "text", "eraser"],
  copyToClipboard: true,
  saveToFile: true
});

if (!shot) {
  await showHUD("已取消区域截图");
} else if (shot.action === "pin" && shot.pinned) {
  await showHUD("已贴图到屏幕");
} else if (shot.action === "ocr") {
  if (shot.ocrError) {
    await showToast(Toast.Style.Failure, "文字识别失败", shot.ocrError);
  } else if (shot.ocrEmpty) {
    await showToast(Toast.Style.Failure, "未在选区内识别到文字");
  } else {
    await showHUD(`已识别并复制 ${shot.ocrText?.length ?? 0} 字`);
  }
} else if (shot.copied === false) {
  await showToast(Toast.Style.Failure, "复制到剪贴板失败", shot.clipboardError);
} else {
  await showHUD(`已截取 ${shot.width} x ${shot.height}`);
}

// 2. 将已有图片或二维码贴图到屏幕置顶参考，并在需要时关闭
const pinned = await Screen.pinImage({
  path: "/path/to/reference.png",
  opacity: 0.95
});
const closedCount = await Screen.closePinnedImages(pinned.pinId);

// 3. OCR / 轻量采集插件（no-view 命令）：关闭工具栏、松手即返 Data URL
const ocrCrop = await Screen.captureRegion({
  restoreWindow: false,
  showToolbar: false,
  autoFinishOnSelect: true,
  saveToFile: false,
  returnDataUrl: true
});

// 4. 录屏或测距插件：仅获取屏幕区域坐标
const region = await Screen.selectRegion({ restoreWindow: false, autoFinishOnSelect: true });
```

### 网络请求

`fetch`、`useFetch` 在客户端界面环境中发起请求，受浏览器跨域规则限制。用到网络必须在 `plugin.json` 声明 `network` 权限，并在插件 README 里写清楚请求哪些域名、做什么用。扫描器能发现直接调用的 `fetch`、`XMLHttpRequest`、`WebSocket`、`EventSource`，发现不了 `useFetch` 这类间接调用，但规则一样：用了就要声明。

## 客户端宿主 API（window.ztools）

SDK 没有封装的系统能力（读写文件、系统对话框、截图、系统信息等），可以调用客户端提供的全局对象 `window.ztools`。完整的方法和类型见客户端仓库的 [`packages/api/types/index.d.ts`](https://github.com/ZToolsTeam/ZTools/blob/main/packages/api/types/index.d.ts)。插件常用的命名空间：

| 命名空间 | 用途 |
| --- | --- |
| `ztools.fs` | 读写、复制、移动、删除文件，列目录 |
| `ztools.win` | 打开文件 / 保存文件 / 选择文件夹对话框 |
| `ztools.shell` | 打开文件或链接、在文件管理器中显示、移到回收站 |
| `ztools.sys` | 平台判断、系统路径、硬件与资源占用信息、系统通知 |
| `ztools.clipboard` | 剪贴板的文本、图片和文件 |
| `ztools.screen` / `ztools.screenshot` | 截屏、显示器信息 |
| `ztools.process` | 进程与端口列表 |
| `ztools.network` | 由客户端发起的 HTTP 请求、下载 |
| `ztools.db` | 键值与文档存储（新插件优先用 SDK 的 `LocalStorage`） |
| `ztools.ocr`、`ztools.image`、`ztools.zip` | 文字识别、图片处理、压缩包 |

使用时注意：

- **只在真实客户端里存在**。在 Node 测试里没有 `window.ztools`，代码要先判断是否存在，不存在时如实报错或在测试里用替身，不能返回假数据。
- **不是每个方法在每个平台都可用**，按 `targets` 声明的平台逐一实测。
- 调用要与声明的权限对应（例如读写文件对应 `fs`，执行命令对应 `shell` 或 `child_process`），审核时会逐项核对。
- 类型里未列在上表的命名空间（更新、统计、账号、特权操作等）供客户端自身使用，插件不要调用。

### 文件与目录选择对话框

`ztools.win.showOpenDialog`、`ztools.win.showSaveDialog`、`ztools.win.showSelectFolderDialog`（或通过 `getHostTransport().call('window_show_open_dialog' | 'window_show_save_dialog' | 'window_show_select_folder_dialog', params)` 调用）用于由用户显式选择本地文件或目录并授予访问权限：

- **`filters` 格式**：支持两种等价写法（总字节上限 4096）：
  - Electron 标准数组（推荐）：`[{ name: 'Images', extensions: ['png', 'jpg', 'webp'] }]`（最多 32 组、每组最多 64 个扩展名，允许带或不带 `.` / `*.` 前缀，通配符写 `'*'`）；
  - 管道分隔字符串（兼容旧插件）：`'Images|*.png;*.jpg;*.webp|All Files|*.*'`。
- **`properties`（仅打开对话框）**：必须是字符串数组，合法值包括 `'openFile'`、`'openDirectory'`、`'multiSelections'`、`'showHiddenFiles'`、`'createDirectory'`、`'promptToCreate'`、`'noResolveAliases'`、`'treatPackageAsDirectory'`、`'dontAddToRecent'`；不要传顶层 `multiSelections: true` 或 `openDirectory: true`。选择单个目录优先使用 `showSelectFolderDialog`。
- **返回值结构**：
  - 用户取消：`{ canceled: true }`；
  - 单选文件：`{ canceled: false, filePath, fileUrl? }`；
  - 多选文件：`{ canceled: false, filePaths: Array<{ path, fileUrl? }> }`（解析 `filePaths` 时请兼容 `{ path }` 对象项与字符串项）；
  - 保存文件：`{ canceled: false, filePath, fileUrl? }`；
  - 选择目录：`{ canceled: false, folderPath }`。

### 挂载卷、剪贴板历史与安全改名

下面的方法通过 `getHostTransport().call(method, params)` 调用。表中结果指成功响应的 `data`；调用失败必须显示错误，不能吞掉错误再返回空数组或成功提示。

| 方法与参数 | 成功结果与边界 |
| --- | --- |
| `system_list_volumes`，`{}` | Windows / macOS 返回 `{ volumes, partial, errors }`。`volumes` 为系统枚举到的已挂载磁盘卷；`partial: true` 表示部分卷读取失败，`errors: string[]` 给出原因，此时不能把列表或容量汇总展示成完整结果。整体枚举失败会报错 |
| `clipboard_history_restore`，`{ id, paste? }` | `id` 必须来自宿主 `clipboard_history_query` 返回的历史条目（1–64 个字符），不能使用插件自建历史 ID 或传入文件路径、文本、图片内容。按原始文本 / 图片 / 文件类型恢复剪贴板；`paste: true` 还会隐藏窗口并向目标应用粘贴，默认仅恢复。成功返回 `{ success: true }`；条目失效、原文件不可访问或粘贴失败都会报错 |
| `filesystem_move_file_no_replace`，`{ sourcePath, destPath }` | 路径参数版本仅适用于 SDK Contract 1。要求源和目标都有写授权，由原生文件组件原子拒绝覆盖已存在目标，成功返回 `{ success: true }`。缺少原生组件明确报错，不会降级为可能覆盖文件的移动。当前不支持仅修改文件名大小写；完全相同的源、目标路径为空操作 |
| `filesystem_get_directory_contents`，`{ path }` | SDK Contract 1 的路径参数版本返回 `{ success: true, files, writeAuthorized }`。列目录成功只表示有读授权；`writeAuthorized` 表示当前目录是否另有写授权。为 `false` 时应先让用户通过目录选择授权再改名，不能由「可读取」推断「可修改」。即使为 `true`，具体写操作仍可能因系统权限或目录变化失败 |
| `image_ocr`，`{ action, lang?, path?, restoreWindow? }` | 用系统自带的文字识别在本机识别图片文字，不联网。`lang` 为 `zh-Hans-CN`（默认，中英混排）、`en-US`、`ja-JP` 或 `ko-KR`。`action` 取值：`recognizeImage` 识别 `path` 指向的图片（必须是用户经文件对话框等方式授权过的文件，不超过 16 MB）；`recognizeClipboard` 识别剪贴板里的图片（需要 `clipboard` 权限）；`captureRegion` 先收起发起调用的窗口，让用户框选屏幕区域后识别（需要 `screen` 权限，`restoreWindow: false` 时识别后不再显示窗口）。成功返回 `{ ok: true, text, lines }`；没有识别到文字返回 `{ ok: false, empty: true, error }`，用户取消框选返回 `{ ok: false, canceled: true, error }`，其余失败返回 `{ ok: false, error }`。框选要等用户操作，调用时把超时设到 3 分钟左右。macOS 与 Windows 都支持这三种动作；Windows 需要已安装所选语言的 OCR 语言包 |
| `formula_ocr`，`{ action, path?, restoreWindow?, includePreview? }` | 在本机把图片里的数学公式识别成 LaTeX（客户端 1.1.8.11 起，macOS 与 Windows），图片不上传。识别模型约 114 MB，不随客户端安装，第一次使用前要下载：`action` 为 `modelStatus` 查询状态，返回 `{ state, totalBytes, receivedBytes?, error? }`，`state` 为 `missing`、`downloading`、`ready` 或 `failed`；`downloadModel` 开始下载（在客户端里进行，关掉插件也不中断，重复调用返回当前进度）；`cancelDownload` 取消。识别动作与 `image_ocr` 相同：`recognizeImage`（`path`）、`recognizeClipboard`、`captureRegion`（`restoreWindow`），权限要求也相同。识别动作可选 `includePreview: true`，返回用于会话内核对的 `previewDataUrl`（保持原始比例和颜色的 PNG data URL，最长边 1600 像素，PNG 不超过 384 KiB，预览不可用时省略）；默认不返回原图。成功返回 `{ ok: true, latex, score, lowConfidence, previewDataUrl? }`，`score` 是词元分数，不是公式正确率；高分结果同样需要核对。`lowConfidence` 为 `true` 时请提示用户核对；模型没下载返回 `{ ok: false, modelMissing: true, error }`；没有识别到公式返回 `{ ok: false, empty: true, error }`，取消框选返回 `{ ok: false, canceled: true, error }`。一次识别一个公式（可以是多行），夹在公式里的中文识别不准 |

每个卷的字段：

| 字段 | 类型与含义 |
| --- | --- |
| `path` | `string`，真实挂载路径，可能是盘符根目录或目录挂载点 |
| `label` | `string`，卷名称 |
| `fileSystem` | `string`，文件系统名称；未知时为空字符串 |
| `totalBytes` / `usedBytes` / `availableBytes` | `number`，总容量、已用容量、当前可用容量，单位为字节；系统保留空间可能使已用与可用之和小于总容量 |
| `capacityGroup` | `string`，共享容量标识；例如同一 APFS 容器的多个卷共享容量。汇总时每组只计一次，不要把同组卷逐个累加 |

SDK Contract 2 的文件方法使用授权引用，不能向上面的路径参数版本传原始路径；安全移动使用该通道的 `filesystem_move_file`，指定 `replace: false`。恢复剪贴板后若粘贴失败，剪贴板内容可能已经恢复，应区分这两个步骤的结果。

## 权限

`plugin.json` 的 `permissions` 列出插件用到的能力。它首先是给审核人员和用户看的申报清单：**用到什么就声明什么，用不到的不要声明**。

| 权限 | 用途 | 高危 |
| --- | --- | --- |
| `network` | 发起网络请求 | 是 |
| `clipboard` | 读写剪贴板、粘贴到前台应用 | |
| `dialog` | 系统文件选择、保存对话框 | |
| `notification` | 系统通知 | |
| `shell` | 打开文件或链接、在文件管理器中显示、执行命令 | 是 |
| `fs` | 读写本机文件 | 是 |
| `child_process` | 启动外部程序或命令 | 是 |
| `database` | 使用客户端提供的数据存储 | |
| `sqlite` | 读取 SQLite 数据库文件 | |
| `system` | 读取系统信息、电源与系统设置相关操作 | 是 |
| `screen` | 截屏、读取显示器信息 | |
| `tray` | 系统托盘相关能力 | |
| `crypto` | 引入 `crypto` 模块 | |
| `audio` | 录音或音频处理 | |
| `video` | 录屏、摄像头或视频处理 | |
| `process` | 结束本机进程（`terminateProcess`） | 是 |

这些权限目前在哪里被检查：

- **扫描器（提交时）**：用了 `fetch` / `XMLHttpRequest` / `WebSocket` / `EventSource` 却没声明 `network`，用了 `exec` / `spawn` 等进程执行方法却没声明 `child_process`，引入 Node 模块却没声明对应权限（`fs`、`child_process`、`network`、`crypto`、`system`），都会报错。声明了高危权限的插件会被标记为「需要重点人工审核」，PR 里要逐项说明用途。声明权限只是让扫描通过：运行时仍然只能引入上面[可用模块](#可用模块)表里的模块，执行命令、读写文件请用宿主提供的接口。
- **客户端（运行时）**：`process` 权限由客户端强制检查，没声明时 `terminateProcess` 报 `PLUGIN_PERMISSION_REQUIRED`；只有声明了 `fs` 的插件，才能把客户端文件搜索或目录扫描返回的文件移到回收站。
- **审核人员**：其余权限由人工对照代码核对。插件和客户端界面运行在同一个 JavaScript 环境里，运行时没有完整的权限隔离，所以审核时会严格看权限是否必要、用法是否和说明一致。

## 测试用的 API

在 Node 里测试插件时会用到：

| API | 说明 |
| --- | --- |
| `renderDeclarativeRoot(Command)` | 渲染插件，返回 `{ getLatest(), forceRender(), unmount() }`，`getLatest()` 得到视图描述对象（`type`、`props`、`children`） |
| `setDeclarativeBridge(bridge)` | 替换客户端能力的实现（提示、剪贴板、存储、导航等），用来模拟成功或失败 |
| [`extensions/shared/test-harness.mjs`](../extensions/shared/test-harness.mjs) | 基于上面两个 API 的现成模拟客户端：`createHost()`、`mount(Command)`、`tick()`，支持搜索、执行动作、模拟文件粘贴与拖入（`api.pasteFiles(files, options)`、`api.dropFiles(files, options)`、`api.pasteText(text)`）、注入存储和宿主方法故障，用法见 [开发入门 · 检查与测试](getting-started.md#6-检查与测试) |
