import { ItemView, WorkspaceLeaf, TAbstractFile, TFile, Platform } from "obsidian";
import type FriendTracker from "@/main";
import { TableView } from "./TableView";
import { VIEW_TYPE_CONTACT_PAGE } from "@/views/ContactPageView";
import type { SortConfig, ContactWithCountdown } from "@/types";
import { AddContactModal } from "@/modals/AddContactModal";
import { DeleteContactModal } from "@/modals/DeleteContactModal";

export const FRIEND_TRACKER_ICON = "user";
export const VIEW_TYPE_FRIEND_TRACKER = "friend-tracker-view";

export class FriendTrackerView extends ItemView {
	private tableView: TableView;
	icon = FRIEND_TRACKER_ICON;
	navigation = false;
	private contacts: ContactWithCountdown[] = [];
	private refreshTimer?: number;
	private revision = 0;

	constructor(leaf: WorkspaceLeaf, private plugin: FriendTracker) {
		super(leaf);
		this.tableView = new TableView(this);
	}

	public async openAddContactModal() {
		const modal = new AddContactModal(this.app, this.plugin);
		modal.open();
	}

	get currentSort(): SortConfig {
		return {
			column: this.plugin.settings.defaultSortColumn,
			direction: this.plugin.settings.defaultSortDirection,
		};
	}

	public handleSort(column: SortConfig["column"]) {
		const current = this.currentSort;
		if (current.column !== column) return this.plugin.setContactSort({ column });
		return this.plugin.setContactSort({
			direction: current.direction === "asc" ? "desc" : "asc",
		});
	}

	public async openContact(file: TFile) {
		// Try to find existing contact page view
		const leaves = this.app.workspace.getLeavesOfType(
			VIEW_TYPE_CONTACT_PAGE
		);
		const leaf =
			leaves.length > 0 ? leaves[0] : this.app.workspace.getLeaf("tab");

		await leaf.setViewState({
			type: VIEW_TYPE_CONTACT_PAGE,
			state: { filePath: file.path },
		});
		this.app.workspace.setActiveLeaf(leaf, { focus: true });
		await this.app.workspace.revealLeaf(leaf);

		// On mobile, collapse the main view after opening contact
		if (Platform.isMobile) {
			this.app.workspace.rightSplit.collapse();
		}
	}

	public async openDeleteModal(file: TFile) {
		const modal = new DeleteContactModal(this.app, file, async () => {
			await this.app.fileManager.trashFile(file);
		});
		modal.open();
	}

	getViewType(): string {
		return VIEW_TYPE_FRIEND_TRACKER;
	}

	getDisplayText(): string {
		return "好友追踪";
	}

	async onOpen() {
		await this.plugin.settingsReady;
		this.contentEl.addClass("friend-tracker-view");
		const onContactChange = (file: TAbstractFile, oldPath?: string) => {
			const folder = this.plugin.settings.contactsFolder + "/";
			if (file.path.startsWith(folder) || oldPath?.startsWith(folder)) {
				this.scheduleRefresh();
			}
		};
		const vault = this.app.vault;
		this.registerEvent(vault.on("modify", onContactChange));
		this.registerEvent(vault.on("create", onContactChange));
		this.registerEvent(vault.on("delete", onContactChange));
		this.registerEvent(vault.on("rename", onContactChange));

		const doc = this.contentEl.ownerDocument;
		this.registerDomEvent(doc, "visibilitychange", () => {
			if (!doc.hidden) this.scheduleRefresh();
		});
		this.registerDomEvent(doc.defaultView || window, "focus", () => this.scheduleRefresh());
		this.register(() => {
			window.clearTimeout(this.refreshTimer);
			this.revision++;
		});
		// 恢复布局时不等待提及扫描完成。
		void this.refresh();
	}

	private scheduleRefresh() {
		window.clearTimeout(this.refreshTimer);
		this.refreshTimer = window.setTimeout(() => void this.refresh(), 120);
	}

	async refresh() {
		window.clearTimeout(this.refreshTimer);
		const revision = ++this.revision;
		try {
			const contacts = await this.plugin.contactOperations.getContacts();
			if (revision !== this.revision) return;
			this.contacts = contacts;
			this.renderTable();
		} catch (error) {
			console.error("刷新好友列表失败", error);
			if (revision === this.revision && !this.contentEl.childElementCount) {
				this.contentEl.setText("读取联系人失败，请检查文件后重试。");
			}
		}
	}

	public renderTable() {
		const scrollTop = this.contentEl.querySelector(".friend-tracker-content")?.scrollTop ?? 0;
		this.contentEl.empty();
		this.tableView.render(this.contentEl, this.contacts, this.currentSort);
		const content = this.contentEl.querySelector(".friend-tracker-content");
		if (content) content.scrollTop = scrollTop;
	}
}
