import { Plugin, Notice, TAbstractFile, TFile } from "obsidian";
import { FriendTrackerSettings, DEFAULT_SETTINGS, SortConfig } from "./types";
import {
	FriendTrackerView,
	FRIEND_TRACKER_ICON,
	VIEW_TYPE_FRIEND_TRACKER,
} from "./views/FriendTrackerView";
import {
	ContactPageView,
	VIEW_TYPE_CONTACT_PAGE,
} from "@/views/ContactPageView";
import { FriendTrackerSettingTab } from "./views/FriendTrackerView/settings";
import { ContactOperations } from "@/services/ContactOperations";
import { MentionIndex } from "@/services/MentionIndex";

export default class FriendTracker extends Plugin {
	settings: FriendTrackerSettings;
	settingsReady: Promise<void>;
	private pendingSave = Promise.resolve();
	public contactOperations: ContactOperations;
	public mentionIndex: MentionIndex;

	async onload() {
		this.settingsReady = this.loadSettings();
		this.contactOperations = new ContactOperations(this);
		this.mentionIndex = new MentionIndex(this);

		// 先注册视图，工作区恢复时才能识别保存的标签页。
		this.registerView(
			VIEW_TYPE_FRIEND_TRACKER,
			(leaf) => new FriendTrackerView(leaf, this)
		);
		this.registerView(
			VIEW_TYPE_CONTACT_PAGE,
			(leaf) => new ContactPageView(leaf, this)
		);
		await this.settingsReady;
		this.addRibbonIcon(FRIEND_TRACKER_ICON, "打开好友追踪", () =>
			this.activateTracker()
		);
		this.addSettingTab(new FriendTrackerSettingTab(this.app, this));

		this.app.workspace.onLayoutReady(() => {
			const invalidate = (file: TAbstractFile) => {
				if (!(file instanceof TFile) || file.extension === "md") {
					this.mentionIndex.invalidate();
				}
			};
			const vault = this.app.vault;
			this.registerEvent(vault.on("create", invalidate));
			this.registerEvent(vault.on("modify", invalidate));
			this.registerEvent(vault.on("delete", invalidate));
			this.registerEvent(vault.on("rename", (file, oldPath) => {
				if (oldPath.endsWith(".md")) this.mentionIndex.invalidate();
				else invalidate(file);
			}));

			// 旧工作区可能保存了占位图标，单独加载这些标签以更新图标，不切换焦点。
			for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_FRIEND_TRACKER)) {
				if (leaf.isDeferred && leaf.getIcon() !== FRIEND_TRACKER_ICON) {
					void leaf.loadIfDeferred().catch(console.error);
				}
			}
			void this.checkBirthdays().catch((error) => {
				console.error("检查生日失败", error);
				new Notice("检查生日失败，请查看控制台。");
			});
		});
	}

	private async activateTracker() {
		const workspace = this.app.workspace;
		const [existing] = workspace.getLeavesOfType(VIEW_TYPE_FRIEND_TRACKER);
		// 延迟加载的标签也要复用，revealLeaf 会负责加载它。
		const leaf = existing ?? workspace.getRightLeaf(false);
		if (!leaf) {
			new Notice("无法创建好友追踪视图");
			return;
		}
		if (!existing) {
			await leaf.setViewState({ type: VIEW_TYPE_FRIEND_TRACKER });
		}
		await workspace.revealLeaf(leaf);
	}

	private async checkBirthdays() {
		const contacts = await this.contactOperations.getContacts({ includeMentions: false });
		const birthdayContacts = contacts.filter(
			(c) => c.daysUntilBirthday === 0
		);

		if (birthdayContacts.length > 0) {
			if (birthdayContacts.length === 1) {
				new Notice(
					`🎂 今天是 ${birthdayContacts[0].name} 的生日！`,
					8000 // 显示 8 秒
				);
			} else {
				const names = birthdayContacts.map((c) => c.name);
				const lastPerson = names.pop();
				const nameList = names.join("、") + "和" + lastPerson;
				new Notice(`🎂 今天是 ${nameList} 的生日！`, 8000);
			}
		}

		// 可选：同时提醒明天的生日
		const tomorrowBirthdays = contacts.filter(
			(c) => c.daysUntilBirthday === 1
		);
		if (tomorrowBirthdays.length > 0) {
			if (tomorrowBirthdays.length === 1) {
				new Notice(
					`🎈 明天是 ${tomorrowBirthdays[0].name} 的生日！`,
					6000 // 显示 6 秒（明天的生日提醒稍短一些）
				);
			} else {
				const names = tomorrowBirthdays.map((c) => c.name);
				const lastPerson = names.pop();
				const nameList = names.join("、") + "和" + lastPerson;
				new Notice(`🎈 明天是 ${nameList} 的生日！`, 6000);
			}
		}
	}

	async loadSettings() {
		this.settings = Object.assign(
			{},
			DEFAULT_SETTINGS,
			await this.loadData()
		);
	}

	async setContactSort({ column, direction }: Partial<SortConfig>) {
		if (column) this.settings.defaultSortColumn = column;
		if (direction) this.settings.defaultSortDirection = direction;

		for (const { view } of this.app.workspace.getLeavesOfType(VIEW_TYPE_FRIEND_TRACKER)) {
			if (view instanceof FriendTrackerView) view.renderTable();
		}
		await this.saveSettings();
	}

	saveSettings(): Promise<void> {
		// 连续切换排序时，保证较早的写入不会在最后一次选择后才完成。
		const write = this.pendingSave.then(() => this.saveData(this.settings));
		this.pendingSave = write.catch((error) => {
			console.error("好友追踪设置保存失败", error);
			new Notice("好友追踪设置保存失败，请检查库的写入权限。");
		});
		return write;
	}

	async onunload() {
		// Remove the datalist from document.body if it exists
		const datalist = document.getElementById("relationship-types");
		if (datalist) {
			datalist.remove();
		}
	}
}
