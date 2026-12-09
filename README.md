# Note Times

English | [中文](#中文)

## English

A read-only Obsidian plugin that shows the creation and modification times of the active note in the status bar, in the note view, and in a right sidebar panel. It can also write those times to note frontmatter.

### Features

- **Status bar display**
  - Shows the active note's creation and modification times.
  - Click the status bar item to copy both times.
  - Template supports `{{created}}` and `{{modified}}` placeholders.

- **Inline note display**
  - Show a time bar above the properties panel.
  - Optionally inject read-only rows directly into the properties panel.
  - Works in both reading and editing/live-preview views.

- **Right sidebar panel**
  - Open the "Note Times" panel from the ribbon icon or command palette.
  - Shows creation time, modification time, time source, file name, and path.
  - Can open automatically when Obsidian starts.

- **Frontmatter support**
  - Prefer `created` and `modified` frontmatter fields when available.
  - Fall back to the file system's `ctime` and `mtime`.
  - Frontmatter key names are configurable.
  - One command writes the current creation/modification times to frontmatter.

### Commands

| Command | Description |
| --- | --- |
| **Open Note Times panel** | Opens or focuses the right sidebar panel. |
| **Write creation/modification time to frontmatter** | Writes the current times to the active note's frontmatter. |
| **Copy active note creation/modification time** | Copies the active note's time information to the clipboard. |

### Settings

| Setting | Description |
| --- | --- |
| **Show in status bar** | Enable or disable the status bar item. |
| **Status bar template** | Customize the status bar text with `{{created}}` and `{{modified}}`. |
| **Date format** | Uses [Moment.js](https://momentjs.com/docs/#/displaying/format/) format tokens, for example `YYYY-MM-DD HH:mm`. |
| **Prefer frontmatter** | Use frontmatter times when available; otherwise use file-system times. |
| **Show time inside note** | Choose `Off`, `Bar above properties`, or `Inject properties panel`. |
| **Show mtime row in properties panel** | Adds the file-system modification time when using injected panel mode. |
| **Automatically open panel at startup** | Opens the sidebar panel after Obsidian starts. |

### Installation

#### Manual installation

1. Download `main.js`, `manifest.json`, and `styles.css`.
2. Create a folder named `obsidian-note-times` inside your vault's `.obsidian/plugins/` directory.
3. Copy the downloaded files into that folder.
4. In Obsidian, go to **Settings → Community plugins** and enable **Note Times**.

### Notes

- The inline and sidebar displays are read-only. They do not modify note content.
- The "Inject properties panel" mode relies on Obsidian's internal properties DOM, so future Obsidian updates may require plugin adjustments.
- If a note has no frontmatter time fields, the plugin uses file-system timestamps.

### License

See [LICENSE](./LICENSE).

## 中文

一个只读展示型 Obsidian 插件，用于在状态栏、笔记视图和右侧边栏面板中显示当前笔记的创建时间与修改时间，也支持将这些时间一键写入笔记 Frontmatter。

### 功能

- **状态栏显示**
  - 显示当前笔记的创建时间和修改时间。
  - 点击状态栏项可复制两个时间。
  - 模板支持 `{{created}}` 和 `{{modified}}` 占位符。

- **笔记内展示**
  - 在属性面板上方显示时间栏。
  - 可选择将只读时间行直接注入属性面板。
  - 支持阅读视图和编辑/实时预览视图。

- **右侧边栏面板**
  - 通过侧边栏图标或命令面板打开“Note Times”面板。
  - 显示创建时间、修改时间、时间来源、文件名和路径。
  - 可设置 Obsidian 启动时自动打开。

- **Frontmatter 支持**
  - 优先读取 `created` 和 `modified` Frontmatter 字段。
  - 没有对应字段时回退到文件系统的 `ctime` 和 `mtime`。
  - Frontmatter 字段名可配置。
  - 提供一键命令，把当前创建/修改时间写入 Frontmatter。

### 命令

| 命令 | 说明 |
| --- | --- |
| **Open Note Times panel** | 打开或聚焦右侧边栏面板。 |
| **Write creation/modification time to frontmatter** | 把当前时间写入活动笔记的 Frontmatter。 |
| **Copy active note creation/modification time** | 把活动笔记的时间信息复制到剪贴板。 |

### 设置

| 设置项 | 说明 |
| --- | --- |
| **Show in status bar** | 启用或禁用状态栏项。 |
| **Status bar template** | 自定义状态栏文本，支持 `{{created}}` 和 `{{modified}}`。 |
| **Date format** | 使用 [Moment.js](https://momentjs.com/docs/#/displaying/format/) 格式，例如 `YYYY-MM-DD HH:mm`。 |
| **Prefer frontmatter** | 优先使用 Frontmatter 时间；否则使用文件系统时间。 |
| **Show time inside note** | 可选 `Off`、`Bar above properties` 或 `Inject properties panel`。 |
| **Show mtime row in properties panel** | 在注入属性面板模式下，额外显示文件系统修改时间。 |
| **Automatically open panel at startup** | Obsidian 启动后自动打开侧边栏面板。 |

### 安装

#### 手动安装

1. 下载 `main.js`、`manifest.json` 和 `styles.css`。
2. 在仓库的 `.obsidian/plugins/` 目录中创建名为 `obsidian-note-times` 的文件夹。
3. 把下载的文件复制到该文件夹中。
4. 在 Obsidian 中进入 **Settings → Community plugins**，启用 **Note Times**。

### 说明

- 笔记内展示和侧边栏展示均为只读，不会修改笔记内容。
- “注入属性面板”模式依赖 Obsidian 内部的属性面板 DOM，Obsidian 未来更新后可能需要插件适配。
- 如果笔记没有 Frontmatter 时间字段，插件会使用文件系统时间戳。

### 许可证

See [LICENSE](./LICENSE).
