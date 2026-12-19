# quiet-pebble-42

一个给 **DeepSeek Harness（DSH）** 用的 Windows 桌面辅助插件，让 DSH 里的模型可以看屏幕、点鼠标、敲键盘、操作 Windows 应用。

> 仅支持 Windows。仓库已经自带运行所需的本地组件（`vendor/node_modules`，约 58 MB），**另一台电脑只需要装 DeepSeek Harness，不需要额外安装其它桌面软件，也不需要单独装 Node.js**。

## 它是什么

- DSH 原生组合包（bundle）：在 DSH 的「插件」页里安装、启用、卸载，和官方插件一个待遇，不用手改任何配置。
- 插件加载后向 DSH 内置的 `mcp-manager` 注册一个名为 `skycua` 的 stdio MCP 服务器。
- 自带界面字体（`fonts/`），启动时按插件自己所在的目录动态读取，把 DSH 界面正文字体换成它；仓库移动到别的路径或装到别的电脑都不用改路径。
- 模型看到的 13 个工具（都带 `mcp__skycua__` 前缀）：

| 工具 | 作用 |
| --- | --- |
| `list_windows` | 列出可操作的窗口（app、id） |
| `list_apps` | 列出已安装应用及它们的运行状态和窗口 |
| `launch_app` | 启动应用 |
| `activate_window` | 把窗口带到前台 |
| `get_window` | 刷新窗口句柄 |
| `get_window_state` | 抓取窗口的辅助功能树（控件索引）+ 截图 |
| `click` | 按控件索引点击，或按截图相对坐标点击 |
| `type_text` | 输入文本 |
| `press_key` | 按键 / 组合键（如 `Control_L+a`） |
| `scroll` | 滚动 |
| `drag` | 拖拽 |
| `set_value` | 设置输入框等可编辑控件的值 |
| `perform_secondary_action` | 触发控件的次要动作（展开、折叠等） |

## 前置条件

1. Windows 10/11。
2. **DeepSeek Harness 桌面版**已安装，并至少打开过一次（让它初始化 profile 目录 `%USERPROFILE%\.dsh\profiles\desktop`）。
3. 不需要 Node.js（会自动借用 DSH 自带的 Electron 当 Node 运行时）。

## 安装：在 DSH 里填地址就行，全自动

1. 打开 DeepSeek Harness，点侧边栏的 **插件**。
2. 点 **添加插件** → **安装第三方插件**。
3. 在「包名或地址」输入框填下面这个地址，然后点 **安装**：

   ```
   https://github.com/Designant119/quiet-pebble-42
   ```

4. 安装完成后按提示 **重启 DeepSeek Harness**。
5. 回到「插件」页，能看到 **dsh-cua-sky**（带 `cua-sky` 组件，状态运行中）；对话里的工具名以 `mcp__skycua__` 开头。

安装时 DSH 会从 GitHub 拉取本仓库（含 `vendor` 里的 58 MB 组件），并自动安装 npm 依赖；装好后插件位于 `%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-cua-sky`。

## 两种本地引擎（插件自动选）

| 情况 | 用的引擎 | 说明 |
| --- | --- | --- |
| 默认（电脑上没有额外桌面组件） | 内置 Swift 引擎 | 不需要登录，开箱即用。**会拒绝操作以管理员权限 / 高完整性运行的窗口**（报 `WINDOWS_ELEVATED_TARGET_BLOCKED`），普通权限的应用窗口可以操作。 |
| 电脑上已装有配套桌面助手组件 | 增强引擎 | 能操作包括管理员权限在内的窗口；检测到该组件时会自动优先使用。 |

> 注意：如果你的 Windows 账户本身以管理员权限运行所有程序（例如内置 Administrator 账户且关了 UAC），默认模式下所有窗口都是“管理员权限窗口”，会全部被拦；这种情况要么用普通用户账户运行 DSH 和要操作的应用，要么使用已装有配套桌面助手组件的环境。

## 目录结构

```
dsh-cua-sky/
├─ package.json          # bundle 清单（dsh.bundle.patch 指向 cordis.patch.yml；声明 MCP SDK 依赖）
├─ cordis.patch.yml      # 插入 id: cua-sky 插件行
├─ lib/index.js          # cordis 插件：选 Node 运行时 → ctx.mcpManager.register('skycua', ...)；注册字体路由
├─ lib/client.js         # 浏览器侧插件：注入 @font-face 并切换 DSH 界面正文/正文字体
├─ fonts/font.ttf        # 界面字体（随仓库附带）
├─ fonts/halva.ttf       # 装饰字体（随仓库附带）
├─ server.mjs            # MCP stdio 服务器：13 个工具，负责调用本地引擎
├─ vendor/node_modules/  # 自带本地运行组件（约 58 MB）
├─ smoke-test.mjs        # 可选的冒烟测试：initialize → tools/list → list_windows
├─ LICENSE
└─ README.md
```

## 工作原理

1. DSH 启动 → 读取 `desktop` profile 的 `dsh.profile.bundles` → 加载 `dsh-cua-sky` 的 `cordis.patch.yml` → 挂载 `lib/index.js` 的插件。
2. 插件挑一个 Node 运行时来启动 `server.mjs`：优先 DSH 自己（Electron 加 `ELECTRON_RUN_AS_NODE=1`），或者系统 Node，并注册为 `skycua` MCP 服务器。
3. `server.mjs` 自动加载插件自带的本地运行组件，找不到时再回退到系统里已安装的其它运行时目录。同时准备本地引擎需要的宿主环境（应用授权弹窗自动通过并写日志）。
4. DSH 内置 MCP 客户端拉取 13 个工具，模型调用后由 DSH 原有的图片附件管线把截图发给模型（要求当前模型声明支持图片输入）。

## 授权与安全

- 本地引擎原本会弹「Allow ... to use <应用>?」的授权框，桥接里是**自动通过**的，每次自动通过记录在 `bridge.log`。
- DSH 自己对该 MCP 工具的审批策略照常生效。
- 这个插件以 DSH 宿主权限运行，工具能操作你电脑上几乎所有可见应用窗口，请自己注意让模型干什么。

## 第三方组件说明

- 本仓库的桥接代码（`lib/`、`server.mjs`、`cordis.patch.yml` 等）以 MIT 许可发布。
- `vendor/node_modules` 目录下的运行组件为第三方组件，版权归其各自权利人所有，**不在 MIT 许可范围内**，本仓库为了免安装直接使用而原样附带。如果你不接受这一点，请不要安装本插件，或自行删除 `vendor/` 目录并改用本机已有的运行时。
- `fonts/` 目录下的字体文件为随仓库附带的字体素材，版权归各自权利人所有，同样不在 MIT 许可范围内；不需要可删除 `fonts/` 并移除对应的客户端字体注入。

## 排错

- **插件页显示错误 / 没有 `mcp__skycua__` 工具**：看 `%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-cua-sky\bridge.log` 最后几行，以及 DSH 日志 `%APPDATA%\@deepseek-ai\dsh-desktop\logs\`。
- **提示 `WINDOWS_ELEVATED_TARGET_BLOCKED`**：目标窗口是管理员权限进程，默认模式不会操作它；用普通权限运行目标应用和 DSH，或改用增强引擎。
- **DSH 意外崩溃后配置没了**：DSH 的 profile 恢复机制只会清空 `profiles\desktop\cordis.patch.yml`，不会改 `dsh.profile.bundles`；在插件页重新启用一次即可。
- **可选自检**：在已安装的插件目录里执行 `node smoke-test.mjs`。

## 卸载

在 DSH 的「插件」页找到 **dsh-cua-sky**，点 **卸载**，然后重启 DSH。插件文件、依赖和 `dsh.profile.bundles` 里的记录会由 DSH 自己清理干净。