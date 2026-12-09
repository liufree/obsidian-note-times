/**
 * Note Times（笔记时间）
 *
 * 在 Obsidian 状态栏显示当前笔记的创建时间与编辑时间，
 * 并提供命令：
 *   1. 将创建/编辑时间写入笔记 Frontmatter（created / modified）
 *   2. 复制当前笔记的创建/编辑时间到剪贴板
 *
 * 时间来源优先级：
 *   1. 笔记 Frontmatter 中的 created / modified 字段（可配置字段名）
 *   2. 文件系统 stat（ctime = 创建时间，mtime = 编辑时间）
 */

const {
	Plugin,
	PluginSettingTab,
	Setting,
	Notice,
	ItemView,
	MarkdownView,
	moment,
} = require("obsidian");

const DEFAULT_SETTINGS = {
	showInStatusBar: true,
	statusBarTemplate: "创建 {{created}} · 编辑 {{modified}}",
	dateFormat: "YYYY-MM-DD HH:mm",
	useFrontmatter: true,
	frontmatterCreatedKey: "created",
	frontmatterModifiedKey: "modified",
	autoOpenPanel: true,
	// 笔记内展示方式：off（关闭）/ above（属性上方新栏）/ inside（注入属性面板）
	inlineDisplay: "above",
	// 注入属性面板时，是否额外显示一行 mtime（文件系统修改时间），默认关闭
	showMtimeRow: false,
};

/** 右侧边栏「笔记时间」面板的视图类型 */
const VIEW_TYPE_NOTE_TIMES = "note-times-panel";

/**
 * 解析日期值：支持 Date、数字时间戳（秒/毫秒）、字符串时间戳、
 * 符合 dateFormat 的字符串、以及任意可被 Date 解析的字符串。
 * 解析失败返回 null。
 */
function parseDate(value, dateFormat) {
	if (value == null || value === "") return null;
	if (value instanceof Date) return isNaN(value.getTime()) ? null : value;

	if (typeof value === "number") {
		const t = value > 100000000000 ? value : value * 1000;
		return new Date(t);
	}

	const str = String(value).trim();
	if (!str) return null;

	// 纯数字时间戳字符串（10 位秒 / 13 位毫秒）
	if (/^\d{10,13}$/.test(str)) {
		const t = Number(str);
		return new Date(t > 100000000000 ? t : t * 1000);
	}

	// 先按配置的日期格式解析
	const byFormat = moment(str, dateFormat);
	if (byFormat.isValid()) return byFormat.toDate();

	// 再尝试自动识别
	const auto = moment(str);
	if (auto.isValid()) return auto.toDate();

	const fallback = new Date(str);
	return isNaN(fallback.getTime()) ? null : fallback;
}

class NoteTimesPlugin extends Plugin {
	async onload() {
		await this.loadSettings();

		// 右侧边栏「笔记时间」面板（只读展示，不修改笔记内容）
		this.registerView(
			VIEW_TYPE_NOTE_TIMES,
			(leaf) => new NoteTimesView(leaf, this)
		);

		// 侧边栏图标 + 命令：打开面板
		this.addRibbonIcon("clock", "打开笔记时间面板", () => this.activateView());
		this.addCommand({
			id: "open-note-times-panel",
			name: "打开笔记时间面板",
			callback: () => this.activateView(),
		});

		// 状态栏元素（点击可复制时间信息）
		this.statusBarEl = this.addStatusBarItem();
		this.statusBarEl.addClass("note-times-statusbar");
		this.statusBarEl.addEventListener("click", () => this.copyTimes());

		// 活动笔记切换 / 文件内容变化时刷新状态栏
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () => {
				this.updateStatusBar();
				this.safeSyncInline();
			})
		);
		this.registerEvent(
			this.app.workspace.on("file-open", () => {
				this.updateStatusBar();
				this.safeSyncInline();
			})
		);
		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (file === this.app.workspace.getActiveFile()) {
					this.updateStatusBar();
					this.safeSyncInline();
				}
			})
		);
		this.registerEvent(
			this.app.metadataCache.on("changed", (file) => {
				if (file === this.app.workspace.getActiveFile()) {
					this.updateStatusBar();
					this.safeSyncInline();
				}
			})
		);

		// 兜底同步：处理阅读/编辑模式切换等场景（幂等，状态正确时零 DOM 变更）
		this.inlineTimer = this.registerInterval(
			window.setInterval(() => this.safeSyncInline(), 2000)
		);

		// 命令：写入 Frontmatter
		this.addCommand({
			id: "write-times-to-frontmatter",
			name: "将创建/编辑时间写入 Frontmatter",
			callback: () => this.writeTimesToFrontmatter(),
		});

		// 命令：复制时间信息
		this.addCommand({
			id: "copy-note-times",
			name: "复制当前笔记的创建/编辑时间",
			callback: () => this.copyTimes(),
		});

		this.addSettingTab(new NoteTimesSettingTab(this.app, this));
		this.updateStatusBar();

		// 启动后自动打开面板（可在设置中关闭）
		this.app.workspace.onLayoutReady(() => {
			if (this.settings.autoOpenPanel) this.activateView();
		});
	}

	onunload() {
		if (this.statusBarEl) this.statusBarEl.remove();
		document
			.querySelectorAll("[data-note-times]")
			.forEach((el) => el.remove());
		this.app.workspace.detachLeavesOfType(VIEW_TYPE_NOTE_TIMES);
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	async saveSettings() {
		await this.saveData(this.settings);
		this.updateStatusBar();
		this.refreshPanel();
		this.safeSyncInline();
	}

	/** 带容错地刷新笔记内展示 */
	safeSyncInline() {
		try {
			this.syncInlineDisplay();
		} catch (e) {
			console.warn("[Note Times] 笔记内展示刷新失败", e);
		}
	}

	/**
	 * 在当前笔记内展示创建/编辑时间（实验性，基于 Obsidian 属性面板 DOM）：
	 * - above：在属性面板上方插入一个「笔记时间」栏
	 * - inside：直接向属性面板内注入两行只读属性
	 * - 仅阅读模式注入（编辑/实时预览与编辑器 DOM 冲突，不做注入）
	 * - 幂等实现：状态已正确时不做任何 DOM 变更，避免无限重渲染 / 页面卡死
	 * - 只做 DOM 展示，绝不写入/修改笔记文件
	 */
	syncInlineDisplay() {
		const mode = this.settings.inlineDisplay;
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const activeContentEl = view && view.contentEl;

		// 视图切换：清理旧视图里残留的注入节点
		if (this.lastInlineRoot && this.lastInlineRoot !== activeContentEl) {
			this.removeInjected(this.lastInlineRoot);
			this.lastInlineRoot = null;
		}

		if (mode === "off" || !view || !view.file) {
			if (activeContentEl) this.removeInjected(activeContentEl);
			this.lastInlineRoot = null;
			return;
		}

		const file = view.file;
		const contentEl = view.contentEl;
		const isReading = view.getMode && view.getMode() === "preview";
		// 明确限定到「当前可见模式」的容器：
		// 阅读 → .markdown-preview-view 内的 .markdown-preview-sizer；
		// 编辑/实时预览 → .markdown-source-view 内的 .cm-sizer（行宽容器）。
		// 先在 contentEl 找；找不到再退到 containerEl（不同版本 DOM 结构不同）。
		const modeSel = isReading
			? ".markdown-preview-view"
			: ".markdown-source-view";
		let modeRoot = contentEl && contentEl.querySelector(modeSel);
		if (
			!modeRoot &&
			view.containerEl &&
			view.containerEl !== contentEl
		) {
			modeRoot = view.containerEl.querySelector(modeSel);
		}
		const widthRoot = isReading
			? (modeRoot &&
					modeRoot.querySelector(".markdown-preview-sizer")) ||
			  modeRoot
			: (modeRoot && modeRoot.querySelector(".cm-sizer")) || modeRoot;
		// 在整个可见模式容器内查找属性块（不局限于 .cm-sizer / .markdown-preview-sizer），
		// 避免因版本差异导致属性块不在行宽容器内而走错回退、位置不一致。
		const propsEl =
			modeRoot && modeRoot.querySelector(".metadata-container");
		const times = this.getTimes(file);
		const createdStr = this.formatTime(times.created);
		const modifiedStr = this.formatTime(times.modified);

		// 诊断：模式切换时输出实际注入位置，便于排查行宽适配/两视图一致性问题
		const diagMode = isReading ? "reading" : "edit";
		if (this._diagMode !== diagMode) {
			this._diagMode = diagMode;
			console.log("[Note Times] 诊断", {
				mode: diagMode,
				contentEl: contentEl && contentEl.className,
				containerEl: view.containerEl && view.containerEl.className,
				modeRoot: modeRoot && modeRoot.className,
				widthRoot: widthRoot && widthRoot.className,
				readable:
					modeRoot && modeRoot.hasClass
						? modeRoot.hasClass("is-readable-line-width")
						: undefined,
				hasProps: !!propsEl,
			});
		}

		/** 尝试把时间栏放在属性块上方；返回是否已放置 */
		const placeBarAboveProps = () => {
			// 阅读模式：属性块在预览视图顶部（标题下方）；
			// 实时预览：属性块在 .cm-sizer 中（Obsidian 自己的容器，位于标题之后、
			// .cm-content 之前）——在它之前插入时间栏即为「标题下方、属性上方」，
			// 且不会进入 CodeMirror 管理的行渲染 DOM，安全。
			if (propsEl) {
				this.syncInlineBar(contentEl, propsEl, createdStr, modifiedStr);
				return true;
			}
			return false;
		};

		if (mode === "above") {
			if (!placeBarAboveProps()) {
				// 无属性块：放到笔记视图顶部
				// 阅读 → markdown-preview-view；编辑 → markdown-source-view
				if (widthRoot) {
					this.syncInlineBar(
						contentEl,
						null,
						createdStr,
						modifiedStr,
						widthRoot
					);
				}
			}
			this.lastInlineRoot = contentEl;
			return;
		}

		// inside：阅读模式注入到属性面板内；编辑（实时预览）模式退化为属性上方栏
		if (!isReading) {
			if (placeBarAboveProps()) this.lastInlineRoot = contentEl;
			return;
		}
		const list = propsEl && propsEl.querySelector(".metadata-properties");
		if (!list) {
			if (placeBarAboveProps()) this.lastInlineRoot = contentEl;
			return;
		}

		const mtimeStr = file.stat
			? this.formatTime(new Date(file.stat.mtime))
			: "—";
		this.syncInlineRows(list, createdStr, modifiedStr, mtimeStr);
		this.lastInlineRoot = contentEl;
	}

	/** 清理指定容器内的注入元素 */
	removeInjected(root) {
		if (!root) return;
		root
			.querySelectorAll("[data-note-times]")
			.forEach((el) => el.remove());
	}

	/** 幂等同步顶部「笔记时间」栏 */
	syncInlineBar(contentEl, propsEl, createdStr, modifiedStr, fallbackRoot) {
		const target = propsEl || fallbackRoot;
		const existing = Array.from(
			contentEl.querySelectorAll("[data-note-times]")
		).find((el) => el.dataset.noteTimes === "bar");

		// 已存在、位置正确、内容未变 → 不做任何 DOM 操作
		if (existing && target) {
			const correctPos = propsEl
				? existing.nextElementSibling === propsEl
				: existing === target.firstElementChild;
			if (
				correctPos &&
				existing.dataset.created === createdStr &&
				existing.dataset.modified === modifiedStr
			) {
				return;
			}
		}

		if (existing) existing.remove();
		if (!target) return;

		const el = target.createDiv({ cls: "note-times-inline" });
		el.dataset.noteTimes = "bar";
		el.dataset.created = createdStr;
		el.dataset.modified = modifiedStr;
		el.createSpan({
			cls: "note-times-inline-item",
			text: `创建 ${createdStr}`,
		});
		el.createSpan({
			cls: "note-times-inline-item",
			text: `编辑 ${modifiedStr}`,
		});
		el.setAttr(
			"title",
			`创建时间：${createdStr}\n编辑时间：${modifiedStr}`
		);

		if (propsEl) {
			propsEl.before(el);
		} else if (target) {
			target.prepend(el);
		}
	}

	/** 幂等同步属性面板内的只读属性行 */
	syncInlineRows(list, createdStr, modifiedStr, mtimeStr) {
		const rows = Array.from(
			list.querySelectorAll("[data-note-times]")
		).filter((el) => el.dataset.noteTimes === "row");
		const expected = [
			["创建时间", createdStr],
			["编辑时间", modifiedStr],
		];
		if (this.settings.showMtimeRow) {
			expected.push(["mtime", mtimeStr]);
		}
		const current = rows.map((r) => [
			r.querySelector(".note-times-inline-row-key")
				? r.querySelector(".note-times-inline-row-key").text
				: null,
			r.querySelector(".note-times-inline-row-value")
				? r.querySelector(".note-times-inline-row-value").text
				: null,
		]);

		const same =
			rows.length === expected.length &&
			current.every(
				(pair, i) =>
					pair[0] === expected[i][0] && pair[1] === expected[i][1]
			);

		if (same) return;

		rows.forEach((r) => r.remove());
		expected.forEach(([key, value]) => {
			const row = list.createDiv({ cls: "note-times-inline-row" });
			row.dataset.noteTimes = "row";
			row.dataset.propertyKey = key;
			row.createDiv({ cls: "note-times-inline-row-key", text: key });
			row.createDiv({ cls: "note-times-inline-row-value", text: value });
		});
	}

	/** 刷新已打开的时间面板 */
	refreshPanel() {
		this.app.workspace
			.getLeavesOfType(VIEW_TYPE_NOTE_TIMES)
			.forEach((leaf) => {
				if (leaf.view && leaf.view.update) leaf.view.update();
			});
	}
	/** 在右侧边栏打开（或聚焦）「笔记时间」面板 */
	async activateView() {
		const { workspace } = this.app;
		const existing = workspace.getLeavesOfType(VIEW_TYPE_NOTE_TIMES)[0];
		if (existing) {
			workspace.revealLeaf(existing);
			return;
		}

		let leaf;
		if (workspace.getRightLeaf) {
			leaf = workspace.getRightLeaf(false);
		}
		if (!leaf) {
			leaf = workspace.getLeaf(true);
		}
		await leaf.setViewState({ type: VIEW_TYPE_NOTE_TIMES, active: true });
		workspace.revealLeaf(leaf);
	}

	getActiveFile() {
		return this.app.workspace.getActiveFile();
	}

	/**
	 * 获取笔记的创建时间与编辑时间。
	 * 优先读取 Frontmatter，其次回退到文件系统 stat。
	 */
	getTimes(file) {
		const times = { created: null, modified: null, source: "stat" };
		if (!file) return times;

		if (this.settings.useFrontmatter) {
			const cache = this.app.metadataCache.getFileCache(file);
			const fm = cache && cache.frontmatter;
			if (fm) {
				const created = parseDate(
					fm[this.settings.frontmatterCreatedKey],
					this.settings.dateFormat
				);
				const modified = parseDate(
					fm[this.settings.frontmatterModifiedKey],
					this.settings.dateFormat
				);
				if (created) times.created = created;
				if (modified) times.modified = modified;
				if (created || modified) times.source = "frontmatter";
			}
		}

		// 缺失的部分用文件系统时间补齐（ctime=创建时间，mtime=编辑时间）
		const stat = file.stat;
		if (stat) {
			if (!times.created) times.created = new Date(stat.ctime);
			if (!times.modified) times.modified = new Date(stat.mtime);
		}

		return times;
	}

	formatTime(date) {
		if (!date) return "—";
		return moment(date).format(this.settings.dateFormat);
	}

	buildStatusText(file) {
		if (!file) return "未打开笔记";
		const { created, modified } = this.getTimes(file);
		return this.settings.statusBarTemplate
			.replace("{{created}}", this.formatTime(created))
			.replace("{{modified}}", this.formatTime(modified));
	}

	updateStatusBar() {
		if (!this.statusBarEl) return;
		const file = this.getActiveFile();
		if (!this.settings.showInStatusBar) {
			this.statusBarEl.style.display = "none";
			return;
		}
		this.statusBarEl.style.display = "";
		const text = this.buildStatusText(file);
		this.statusBarEl.setText(text);
		this.statusBarEl.setAttr(
			"title",
			file ? "点击复制当前笔记的创建/编辑时间" : ""
		);
	}

	/** 将创建/编辑时间写入当前笔记的 Frontmatter */
	async writeTimesToFrontmatter() {
		const file = this.getActiveFile();
		if (!file) {
			new Notice("未打开任何笔记");
			return;
		}

		const times = this.getTimes(file);
		const createdStr = this.formatTime(times.created);
		const modifiedStr = this.formatTime(times.modified || new Date());

		const cache = this.app.metadataCache.getFileCache(file);
		const hasFrontmatter = !!(cache && cache.frontmatter);

		if (!hasFrontmatter) {
			// 没有 Frontmatter：在文件头部手动添加
			const content = await this.app.vault.read(file);
			const frontmatter =
				`---\n` +
				`${this.settings.frontmatterCreatedKey}: ${createdStr}\n` +
				`${this.settings.frontmatterModifiedKey}: ${modifiedStr}\n` +
				`---\n\n`;
			await this.app.vault.modify(file, frontmatter + content);
		} else {
			// 已有 Frontmatter：保留其余字段，仅更新这两个键
			await this.app.fileManager.processFrontMatter(file, (fm) => {
				fm[this.settings.frontmatterCreatedKey] = createdStr;
				fm[this.settings.frontmatterModifiedKey] = modifiedStr;
			});
		}

		new Notice(
			`已写入 Frontmatter：创建 ${createdStr} · 编辑 ${modifiedStr}`
		);
		this.updateStatusBar();
	}

	/** 复制当前笔记的创建/编辑时间到剪贴板 */
	async copyTimes() {
		const file = this.getActiveFile();
		if (!file) {
			new Notice("未打开任何笔记");
			return;
		}
		const { created, modified } = this.getTimes(file);
		const text =
			`笔记：${file.basename}\n` +
			`创建时间：${this.formatTime(created)}\n` +
			`编辑时间：${this.formatTime(modified)}`;
		await navigator.clipboard.writeText(text);
		new Notice("笔记时间已复制到剪贴板");
	}
}

/**
 * 编辑视图顶部时间栏的 CodeMirror 装饰组件（只读展示，不写文件）。
 */
/**
 * 右侧边栏「笔记时间」面板：
 * 以类似属性面板的键值对样式展示当前笔记的创建/编辑时间，
 * 只读展示，不写入、不修改笔记内容。
 */
class NoteTimesView extends ItemView {
	constructor(leaf, plugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType() {
		return VIEW_TYPE_NOTE_TIMES;
	}

	getDisplayText() {
		return "笔记时间";
	}

	getIcon() {
		return "clock";
	}

	async onOpen() {
		this.contentEl.addClass("note-times-panel");
		this.update();

		// 活动笔记切换 / 文件变化 / Frontmatter 变化时刷新
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () => this.update())
		);
		this.registerEvent(
			this.app.workspace.on("file-open", () => this.update())
		);
		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (file === this.app.workspace.getActiveFile()) this.update();
			})
		);
		this.registerEvent(
			this.app.metadataCache.on("changed", (file) => {
				if (file === this.app.workspace.getActiveFile()) this.update();
			})
		);
	}

	async onClose() {
		this.contentEl.empty();
	}

	/** 重新渲染面板内容 */
	update() {
		const { contentEl } = this;
		contentEl.empty();

		contentEl.createEl("div", {
			cls: "note-times-panel-title",
			text: "笔记时间",
		});

		const file = this.plugin.getActiveFile();
		if (!file) {
			contentEl.createEl("div", {
				cls: "note-times-empty",
				text: "未打开笔记",
			});
			return;
		}

		const times = this.plugin.getTimes(file);
		this.addRow(
			"创建时间",
			this.plugin.formatTime(times.created),
			"clock"
		);
		this.addRow(
			"编辑时间",
			this.plugin.formatTime(times.modified),
			"pencil"
		);
		this.addRow(
			"时间来源",
			times.source === "frontmatter" ? "Frontmatter" : "文件系统",
			"database"
		);
		this.addRow("文件名", file.basename, "file");
		this.addRow("路径", file.path, "folder");
	}

	addRow(key, value, icon) {
		const row = this.contentEl.createDiv({ cls: "note-times-row" });
		const keyEl = row.createDiv({ cls: "note-times-key" });
		if (icon) {
			keyEl.createSpan({ cls: `note-times-icon`, text: "" });
		}
		keyEl.createSpan({ text: key });
		const valueEl = row.createDiv({
			cls: "note-times-value",
			text: value,
		});
		valueEl.setAttr("title", value);
	}
}

class NoteTimesSettingTab extends PluginSettingTab {
	constructor(app, plugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display() {
		const { containerEl } = this;
		containerEl.empty();

		containerEl.createEl("h2", { text: "笔记时间（Note Times）设置" });

		new Setting(containerEl)
			.setName("状态栏显示")
			.setDesc("在底部状态栏显示当前笔记的创建时间与编辑时间")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.showInStatusBar)
					.onChange(async (value) => {
						this.plugin.settings.showInStatusBar = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("启动时自动打开笔记时间面板")
			.setDesc(
				"Obsidian 启动后在右侧边栏自动打开「笔记时间」面板（只读展示，不修改笔记内容）"
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.autoOpenPanel)
					.onChange(async (value) => {
						this.plugin.settings.autoOpenPanel = value;
						await this.plugin.saveSettings();
						if (value) {
							this.plugin.activateView();
						} else {
							this.plugin.app.workspace.detachLeavesOfType(
								VIEW_TYPE_NOTE_TIMES
							);
						}
					})
			);

		new Setting(containerEl)
			.setName("在笔记内展示时间")
			.setDesc(
				"阅读与编辑视图（实时预览/源码）均把时间栏显示在标题下方、属性上方；「注入属性面板」仅在阅读模式把时间作为只读行插入属性面板。均为只读展示、不修改笔记文件；依赖 Obsidian 内部 DOM，升级可能失效"
			)
			.addDropdown((dropdown) =>
				dropdown
					.addOption("off", "关闭")
					.addOption("above", "属性上方新栏（推荐）")
					.addOption("inside", "注入属性面板（实验性）")
					.setValue(this.plugin.settings.inlineDisplay)
					.onChange(async (value) => {
						this.plugin.settings.inlineDisplay = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("属性面板显示 mtime 行")
			.setDesc(
				"使用「注入属性面板」模式时，在属性面板中额外显示一行 mtime（文件系统修改时间，不依赖 frontmatter 字段）"
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.showMtimeRow)
					.onChange(async (value) => {
						this.plugin.settings.showMtimeRow = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("状态栏模板")
			.setDesc(
				"使用 {{created}} 与 {{modified}} 占位符，例如：创建 {{created}} · 编辑 {{modified}}"
			)
			.addText((text) =>
				text
					.setPlaceholder("创建 {{created}} · 编辑 {{modified}}")
					.setValue(this.plugin.settings.statusBarTemplate)
					.onChange(async (value) => {
						this.plugin.settings.statusBarTemplate =
							value || DEFAULT_SETTINGS.statusBarTemplate;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("日期格式")
			.setDesc("使用 Moment.js 日期格式，例如 YYYY-MM-DD HH:mm")
			.addText((text) =>
				text
					.setPlaceholder("YYYY-MM-DD HH:mm")
					.setValue(this.plugin.settings.dateFormat)
					.onChange(async (value) => {
						this.plugin.settings.dateFormat =
							value || DEFAULT_SETTINGS.dateFormat;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("优先使用 Frontmatter")
			.setDesc(
				"若笔记 Frontmatter 含 created / modified 字段则优先使用，否则回退到文件系统时间"
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.useFrontmatter)
					.onChange(async (value) => {
						this.plugin.settings.useFrontmatter = value;
						await this.plugin.saveSettings();
					})
			);
	}
}

module.exports = NoteTimesPlugin;
