/**
 * Note Times
 *
 * Shows the creation and modification times of the active note in the
 * Obsidian status bar and provides commands to:
 *   1. Write creation/modification times to note frontmatter
 *      (created / modified by default)
 *   2. Copy the active note's creation/modification times to the clipboard
 *
 * Time source priority:
 *   1. created / modified fields in note frontmatter (key names configurable)
 *   2. File system stat (ctime = creation time, mtime = modification time)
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
	statusBarTemplate: "Created {{created}} · Modified {{modified}}",
	dateFormat: "YYYY-MM-DD HH:mm",
	useFrontmatter: true,
	frontmatterCreatedKey: "created",
	frontmatterModifiedKey: "modified",
	autoOpenPanel: true,
	// Inline display mode: off, above (bar above properties), or inside
	// (inject read-only rows into the properties panel).
	inlineDisplay: "above",
	// When using "inside" mode, also show the file-system mtime row. Default off.
	showMtimeRow: false,
};

/** View type for the "Note Times" side panel. */
const VIEW_TYPE_NOTE_TIMES = "note-times-panel";

/**
 * Parse a date value. Supports Date objects, numeric timestamps (seconds or
 * milliseconds), timestamp strings, strings matching dateFormat, and strings
 * that the native Date parser can understand. Returns null when parsing fails.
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

	// Numeric timestamp string: 10 digits = seconds, 13 digits = milliseconds.
	if (/^\d{10,13}$/.test(str)) {
		const t = Number(str);
		return new Date(t > 100000000000 ? t : t * 1000);
	}

	// Parse using the configured date format first.
	const byFormat = moment(str, dateFormat);
	if (byFormat.isValid()) return byFormat.toDate();

	// Fall back to automatic date parsing.
	const auto = moment(str);
	if (auto.isValid()) return auto.toDate();

	const fallback = new Date(str);
	return isNaN(fallback.getTime()) ? null : fallback;
}

class NoteTimesPlugin extends Plugin {
	async onload() {
		await this.loadSettings();

		// Read-only "Note Times" side panel; never modifies note content.
		this.registerView(
			VIEW_TYPE_NOTE_TIMES,
			(leaf) => new NoteTimesView(leaf, this)
		);

		// Ribbon icon and command: open the side panel.
		this.addRibbonIcon("clock", "Open Note Times panel", () =>
			this.activateView()
		);
		this.addCommand({
			id: "open-note-times-panel",
			name: "Open Note Times panel",
			callback: () => this.activateView(),
		});

		// Status bar element; clicking copies the current time information.
		this.statusBarEl = this.addStatusBarItem();
		this.statusBarEl.addClass("note-times-statusbar");
		this.statusBarEl.addEventListener("click", () => this.copyTimes());

		// Refresh the status bar when the active note or file content changes.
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

		// Fallback synchronization for reading/editing mode switches. This is
		// idempotent and performs zero DOM changes when state is already correct.
		this.inlineTimer = this.registerInterval(
			window.setInterval(() => this.safeSyncInline(), 2000)
		);

		// Command: write times to frontmatter.
		this.addCommand({
			id: "write-times-to-frontmatter",
			name: "Write creation/modification time to frontmatter",
			callback: () => this.writeTimesToFrontmatter(),
		});

		// Command: copy time information.
		this.addCommand({
			id: "copy-note-times",
			name: "Copy active note creation/modification time",
			callback: () => this.copyTimes(),
		});

		this.addSettingTab(new NoteTimesSettingTab(this.app, this));
		this.updateStatusBar();

		// Automatically open the panel after startup (can be disabled in settings).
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

	/** Safely refresh inline display, ignoring unexpected DOM failures. */
	safeSyncInline() {
		try {
			this.syncInlineDisplay();
		} catch (e) {
			console.warn("[Note Times] Failed to refresh inline display", e);
		}
	}

	/**
	 * Show creation/modification times inside the active note (experimental,
	 * based on the Obsidian properties panel DOM):
	 * - above: insert a "Note Times" bar above the properties panel
	 * - inside: inject two read-only rows directly into the properties panel
	 * - Only inject in reading mode to avoid conflicts with editor DOM
	 * - Idempotent: make zero DOM changes when state is already correct to
	 *   prevent infinite re-renders or page freezes
	 * - Render DOM display only; never write or modify the note file
	 */
	syncInlineDisplay() {
		const mode = this.settings.inlineDisplay;
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const activeContentEl = view && view.contentEl;

		// On view switches, clean injected nodes left in the previous view.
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
		// Limit the search to the currently visible mode container:
		// reading -> .markdown-preview-sizer inside .markdown-preview-view
		// editing/live preview -> .cm-sizer inside .markdown-source-view
		// Search contentEl first, then containerEl because Obsidian versions
		// may use slightly different DOM structures.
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
		// Search the whole visible mode container for the properties block
		// (not only the width container), so version differences do not send
		// us to the wrong fallback or produce inconsistent placement.
		const propsEl =
			modeRoot && modeRoot.querySelector(".metadata-container");
		const times = this.getTimes(file);
		const createdStr = this.formatTime(times.created);
		const modifiedStr = this.formatTime(times.modified);

		// Diagnostic output when the mode changes, useful for troubleshooting
		// line-width adaptation and consistency across both views.
		const diagMode = isReading ? "reading" : "edit";
		if (this._diagMode !== diagMode) {
			this._diagMode = diagMode;
			console.log("[Note Times] Inline diagnostics", {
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

		/** Try placing the time bar above the properties block. */
		const placeBarAboveProps = () => {
			// Reading mode: properties are near the top of the preview view.
			// Live preview: properties live in Obsidian's .cm-sizer, after the
			// title and before .cm-content. Inserting before it places the bar
			// below the title and above properties, without touching CodeMirror
			// managed line-rendering DOM.
			if (propsEl) {
				this.syncInlineBar(contentEl, propsEl, createdStr, modifiedStr);
				return true;
			}
			return false;
		};

		if (mode === "above") {
			if (!placeBarAboveProps()) {
				// No properties block: put the bar at the top of the note view.
				// Reading -> markdown-preview-view; editing -> markdown-source-view.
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

		// inside: inject into properties in reading mode; in editing/live
		// preview mode, gracefully fall back to a bar above properties.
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

	/** Remove injected elements from the given container. */
	removeInjected(root) {
		if (!root) return;
		root
			.querySelectorAll("[data-note-times]")
			.forEach((el) => el.remove());
	}

	/** Idempotently synchronize the top "Note Times" bar. */
	syncInlineBar(contentEl, propsEl, createdStr, modifiedStr, fallbackRoot) {
		const target = propsEl || fallbackRoot;
		const existing = Array.from(
			contentEl.querySelectorAll("[data-note-times]")
		).find((el) => el.dataset.noteTimes === "bar");

		// If it already exists, is correctly positioned, and has unchanged
		// content, perform no DOM operations.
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
			text: `Created ${createdStr}`,
		});
		el.createSpan({
			cls: "note-times-inline-item",
			text: `Modified ${modifiedStr}`,
		});
		el.setAttr(
			"title",
			`Created: ${createdStr}\nModified: ${modifiedStr}`
		);

		if (propsEl) {
			propsEl.before(el);
		} else if (target) {
			target.prepend(el);
		}
	}

	/** Idempotently synchronize read-only rows in the properties panel. */
	syncInlineRows(list, createdStr, modifiedStr, mtimeStr) {
		const rows = Array.from(
			list.querySelectorAll("[data-note-times]")
		).filter((el) => el.dataset.noteTimes === "row");
		const expected = [
			["Created", createdStr],
			["Modified", modifiedStr],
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

	/** Refresh all currently open time panels. */
	refreshPanel() {
		this.app.workspace
			.getLeavesOfType(VIEW_TYPE_NOTE_TIMES)
			.forEach((leaf) => {
				if (leaf.view && leaf.view.update) leaf.view.update();
			});
	}
	/** Open or focus the "Note Times" panel in the right sidebar. */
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
	 * Get the note's creation and modification times. Prefer frontmatter
	 * values, then fall back to file-system stat values.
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

		// Fill missing values from file-system stat
		// (ctime = creation time, mtime = modification time).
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
		if (!file) return "No note open";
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
			file ? "Click to copy this note's creation/modification time" : ""
		);
	}

	/** Write creation/modification time to the active note's frontmatter. */
	async writeTimesToFrontmatter() {
		const file = this.getActiveFile();
		if (!file) {
			new Notice("No note is open");
			return;
		}

		const times = this.getTimes(file);
		const createdStr = this.formatTime(times.created);
		const modifiedStr = this.formatTime(times.modified || new Date());

		const cache = this.app.metadataCache.getFileCache(file);
		const hasFrontmatter = !!(cache && cache.frontmatter);

		if (!hasFrontmatter) {
			// No frontmatter: add it manually at the top of the file.
			const content = await this.app.vault.read(file);
			const frontmatter =
				`---\n` +
				`${this.settings.frontmatterCreatedKey}: ${createdStr}\n` +
				`${this.settings.frontmatterModifiedKey}: ${modifiedStr}\n` +
				`---\n\n`;
			await this.app.vault.modify(file, frontmatter + content);
		} else {
			// Existing frontmatter: preserve other fields and update these keys only.
			await this.app.fileManager.processFrontMatter(file, (fm) => {
				fm[this.settings.frontmatterCreatedKey] = createdStr;
				fm[this.settings.frontmatterModifiedKey] = modifiedStr;
			});
		}

		new Notice(
			`Frontmatter written: Created ${createdStr} · Modified ${modifiedStr}`
		);
		this.updateStatusBar();
	}

	/** Copy the active note's creation/modification time to the clipboard. */
	async copyTimes() {
		const file = this.getActiveFile();
		if (!file) {
			new Notice("No note is open");
			return;
		}
		const { created, modified } = this.getTimes(file);
		const text =
			`Note: ${file.basename}\n` +
			`Created: ${this.formatTime(created)}\n` +
			`Modified: ${this.formatTime(modified)}`;
		await navigator.clipboard.writeText(text);
		new Notice("Note times copied to clipboard");
	}
}

/**
	 * Decorative component for the top time bar in the editing view
	 * (read-only display, never writes to the file).
 */
/**
	 * The "Note Times" right sidebar panel displays the active note's
	 * creation/modification times as key/value rows, similar to the Obsidian
	 * properties panel. It is read-only and never modifies note content.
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
		return "Note Times";
	}

	getIcon() {
		return "clock";
	}

	async onOpen() {
		this.contentEl.addClass("note-times-panel");
		this.update();

		// Refresh on active note, file, or frontmatter changes.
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

	/** Re-render panel content. */
	update() {
		const { contentEl } = this;
		contentEl.empty();

		contentEl.createEl("div", {
			cls: "note-times-panel-title",
			text: "Note Times",
		});

		const file = this.plugin.getActiveFile();
		if (!file) {
			contentEl.createEl("div", {
				cls: "note-times-empty",
				text: "No note open",
			});
			return;
		}

		const times = this.plugin.getTimes(file);
		this.addRow(
			"Created",
			this.plugin.formatTime(times.created),
			"clock"
		);
		this.addRow(
			"Modified",
			this.plugin.formatTime(times.modified),
			"pencil"
		);
		this.addRow(
			"Time source",
			times.source === "frontmatter" ? "Frontmatter" : "File system",
			"database"
		);
		this.addRow("File name", file.basename, "file");
		this.addRow("Path", file.path, "folder");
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

		containerEl.createEl("h2", { text: "Note Times Settings" });

		new Setting(containerEl)
			.setName("Show in status bar")
			.setDesc(
				"Show the active note's creation and modification times in the bottom status bar"
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.showInStatusBar)
					.onChange(async (value) => {
						this.plugin.settings.showInStatusBar = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Automatically open panel at startup")
			.setDesc(
				"Automatically open the read-only Note Times panel in the right sidebar after Obsidian starts. It never modifies note content."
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
			.setName("Show time inside note")
			.setDesc(
				"Show a time bar below the title and above properties in both reading and editing views (live preview/source). 'Inject properties panel' inserts read-only rows into the properties panel only in reading mode. Both modes are read-only and never modify the note file. They rely on internal Obsidian DOM and may stop working after upgrades."
			)
			.addDropdown((dropdown) =>
				dropdown
					.addOption("off", "Off")
					.addOption("above", "Bar above properties (recommended)")
					.addOption("inside", "Inject properties panel (experimental)")
					.setValue(this.plugin.settings.inlineDisplay)
					.onChange(async (value) => {
						this.plugin.settings.inlineDisplay = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Show mtime row in properties panel")
			.setDesc(
				"With 'Inject properties panel' mode, additionally show an mtime row (file-system modification time, independent of frontmatter fields)."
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
			.setName("Status bar template")
			.setDesc(
				"Use {{created}} and {{modified}} placeholders, for example: Created {{created}} · Modified {{modified}}"
			)
			.addText((text) =>
				text
					.setPlaceholder("Created {{created}} · Modified {{modified}}")
					.setValue(this.plugin.settings.statusBarTemplate)
					.onChange(async (value) => {
						this.plugin.settings.statusBarTemplate =
							value || DEFAULT_SETTINGS.statusBarTemplate;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Date format")
			.setDesc("Use a Moment.js date format, for example YYYY-MM-DD HH:mm")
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
			.setName("Prefer frontmatter")
			.setDesc(
				"Prefer created / modified frontmatter fields when present; otherwise fall back to file-system times."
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
