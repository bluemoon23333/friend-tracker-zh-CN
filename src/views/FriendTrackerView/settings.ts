import {
	App,
	setIcon,
	PluginSettingTab,
	Setting,
	AbstractInputSuggest,
	TFolder,
	normalizePath,
} from "obsidian";
import type FriendTracker from "@/main";
import type {
	SortConfig,
	InteractionMode,
	MentionSearchScope,
} from "@/types";
import {
	ContactPageView,
	VIEW_TYPE_CONTACT_PAGE,
} from "@/views/ContactPageView";
import { FriendTrackerView, VIEW_TYPE_FRIEND_TRACKER } from "./index";
import { columns } from "./TableView";

class FolderSuggest extends AbstractInputSuggest<string> {
	inputEl: HTMLInputElement;

	constructor(app: App, inputEl: HTMLInputElement) {
		super(app, inputEl);
		this.inputEl = inputEl;
	}

	getSuggestions(inputStr: string): string[] {
		const folders = this.app.vault
			.getAllLoadedFiles()
			.filter((f) => f instanceof TFolder)
			.map((f) => f.path);
		return folders.filter((f) =>
			f.toLowerCase().includes(inputStr.toLowerCase())
		);
	}

	renderSuggestion(value: string, el: HTMLElement): void {
		el.setText(value);
	}

	selectSuggestion(value: string): void {
		this.inputEl.value = value;
		this.inputEl.trigger("input");
		this.close();
	}
}

export class FriendTrackerSettingTab extends PluginSettingTab {
	private rulesChanged = false;

	constructor(app: App, private plugin: FriendTracker) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName("联系人文件夹")
			.setDesc("用于存放联系人文件的文件夹")
			.addText((text) => {
				new FolderSuggest(this.app, text.inputEl);
				text.inputEl.addEventListener("change", () => this.refreshTrackerViews());
				return text
					.setPlaceholder("输入文件夹名称")
					.setValue(this.plugin.settings.contactsFolder)
					.onChange(async (value) => {
						this.plugin.settings.contactsFolder =
							normalizePath(value);
						await this.plugin.saveSettings();
					});
			});

		new Setting(containerEl)
			.setName("联系人排序")
			.setDesc("与好友列表同步，重启后保留上次的排序字段和方向。")
			.addDropdown((dropdown) => {
				columns.forEach(({ key, label }) => {
					dropdown.addOption(key, label);
				});
				return dropdown
					.setValue(this.plugin.settings.defaultSortColumn)
					.onChange((value) =>
						this.plugin.setContactSort({ column: value as SortConfig["column"] })
					);
			})
			.addDropdown((dropdown) => {
				dropdown
					.addOption("asc", "升序")
					.addOption("desc", "降序")
					.setValue(this.plugin.settings.defaultSortDirection)
					.onChange((value) =>
						this.plugin.setContactSort({ direction: value as SortConfig["direction"] })
					);
			});

		this.renderRelationships(containerEl);

		new Setting(containerEl)
			.setName("默认标签页")
			.setDesc("选择联系人页面默认打开的标签页")
			.addDropdown((dropdown) => {
				dropdown
					.addOption("notes", "笔记")
					.addOption("interactions", "互动记录")
					.addOption("markdown", "Markdown")
					.setValue(this.plugin.settings.defaultActiveTab)
					.onChange(
						async (
							value: "notes" | "interactions" | "markdown"
						) => {
							this.plugin.settings.defaultActiveTab = value;
							await this.plugin.saveSettings();
						}
					);
			});
		new Setting(containerEl)
			.setName("互动记录模式")
			.setDesc("提及记录会从笔记中查找姓名和别名，并更新主列表的最近互动。")
			.addDropdown((dropdown) => {
				dropdown
					.addOption("manual", "手动记录（默认）")
					.addOption("mentions", "提及记录")
					.setValue(this.plugin.settings.interactionMode)
					.onChange(async (value) => {
						this.plugin.settings.interactionMode =
							value as InteractionMode;
						await this.plugin.saveSettings();
						this.refreshContactViews();
						this.display();
					});
			});

		if (this.plugin.settings.interactionMode !== "mentions") return;

		new Setting(containerEl)
			.setName("提及搜索范围")
			.setDesc("「提及记录」模式的搜索范围：搜索整个库，或只搜索指定文件夹")
			.addDropdown((dropdown) => {
				dropdown
					.addOption("vault", "整个库")
					.addOption("folder", "指定文件夹")
					.setValue(this.plugin.settings.mentionsSearchScope)
					.onChange(async (value) => {
						this.plugin.settings.mentionsSearchScope =
							value as MentionSearchScope;
						await this.plugin.saveSettings();
						this.refreshContactViews();
						this.display();
					});
			});

		if (this.plugin.settings.mentionsSearchScope === "folder") {
			new Setting(containerEl)
				.setName("提及搜索文件夹")
				.setDesc("只搜索该文件夹及其子文件夹中提到该联系人的内容")
				.addText((text) => {
					new FolderSuggest(this.app, text.inputEl);
					text.inputEl.addEventListener("blur", () => {
						this.refreshContactViews();
					});
					return text
						.setPlaceholder("如：日记")
						.setValue(this.plugin.settings.mentionsFolder)
						.onChange(async (value) => {
							this.plugin.settings.mentionsFolder =
								normalizePath(value);
							await this.plugin.saveSettings();
						});
				});
		}

		new Setting(containerEl)
			.setName("排除子标题")
			.setDesc("每行一条。填写「# 今日时间记录」只匹配一级标题，填写「今日时间记录」匹配任意层级的同名标题。标题和下级章节一起排除，到下一个同级或更高级标题为止。")
			.addTextArea((text) => {
				text.inputEl.rows = 4;
				text.inputEl.addClass("friend-tracker-heading-rules");
				text.setPlaceholder("# 今日时间记录\n工作日志")
					.setValue(this.plugin.settings.mentionsExcludedHeadings.join("\n"))
					.onChange((value) => {
						const entries = value.split("\n").map(line => line.trim()).filter(Boolean);
						this.plugin.settings.mentionsExcludedHeadings = [...new Set(entries)];
						this.rulesChanged = true;
					});
				// 离开输入框时再刷新，避免每次键入都扫描整个库。
				text.inputEl.addEventListener("change", () => this.applyHeadingRules());
			});
	}

	// 不在网格内嵌套 Setting，避免主题为每个输入框额外绘制设置行背景。
	private renderRelationships(container: HTMLElement) {
		const section = container.createDiv({ cls: "friend-tracker-relationships" });
		const header = section.createDiv({ cls: "friend-tracker-relationship-header" });
		header.createEl("h3", { text: "关系类型" });
		const add = header.createEl("button", {
			cls: "friend-tracker-relationship-add",
			attr: { type: "button" },
		});
		setIcon(add, "plus");
		add.createSpan({ text: "添加关系类型" });
		const grid = section.createDiv({ cls: "friend-tracker-relationship-types" });
		const settings = this.plugin.settings;

		const createField = (type = "") => {
			const item = grid.createDiv({ cls: "friend-tracker-relationship" });
			const input = item.createEl("input", {
				type: "text",
				value: type,
				placeholder: "输入关系类型",
				attr: { "aria-label": "关系类型名称" },
			});
			const remove = item.createEl("button", {
				cls: "friend-tracker-relationship-remove",
				attr: { type: "button" },
			});
			const updateButton = () => {
				remove.setAttr("aria-label", type ? "删除关系类型「" + type + "」" : "取消添加");
				setIcon(remove, type ? "trash" : "x");
			};
			updateButton();

			input.addEventListener("keydown", (event) => {
				if (event.isComposing) return;
				if (event.key !== "Enter" && event.key !== "Escape") return;
				event.preventDefault();
				event.stopPropagation();
				if (event.key === "Escape") input.value = type;
				input.blur();
			});
			input.addEventListener("blur", () => {
				if (!item.parentElement) return;
				const value = input.value.trim().toLowerCase();
				const types = settings.relationshipTypes;
				if (!value || types.some(t => t.toLowerCase() === value)) {
					if (type) input.value = type;
					else item.remove();
					return;
				}
				settings.relationshipTypes = type
					? types.map(t => t === type ? value : t)
					: [...types, value];
				input.value = type = value;
				updateButton();
				void this.plugin.saveSettings();
			});
			// 避免在点击取消或删除时先触发失焦保存。
			remove.addEventListener("mousedown", event => event.preventDefault());
			remove.addEventListener("click", () => {
				input.value = type;
				item.remove();
				if (!type) return;
				settings.relationshipTypes = settings.relationshipTypes.filter(t => t !== type);
				void this.plugin.saveSettings();
			});
			return input;
		};

		settings.relationshipTypes.forEach(type => createField(type));
		add.addEventListener("click", () => createField().focus());
	}

	hide() {
		this.applyHeadingRules();
	}

	private applyHeadingRules() {
		if (!this.rulesChanged) return;
		this.rulesChanged = false;
		void this.plugin.saveSettings();
		this.refreshContactViews();
	}

	private refreshTrackerViews() {
		for (const { view } of this.app.workspace.getLeavesOfType(VIEW_TYPE_FRIEND_TRACKER)) {
			if (view instanceof FriendTrackerView) void view.refresh();
		}
	}

	private refreshContactViews() {
		this.refreshTrackerViews();
		this.app.workspace
			.getLeavesOfType(VIEW_TYPE_CONTACT_PAGE)
			.forEach((leaf) => {
				const view = leaf.view;
				if (view instanceof ContactPageView) {
					view.refreshInteractions();
				}
			});
	}
}
