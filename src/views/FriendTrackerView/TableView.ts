import { setIcon } from "obsidian";
import type { FriendTrackerView } from "./index";
import type { ContactWithCountdown, SortConfig } from "@/types";
import { parseBirthday } from "@/utils/birthday";

export const columns: { key: SortConfig["column"]; label: string }[] = [
	{ key: "name", label: "姓名" },
	{ key: "age", label: "年龄" },
	{ key: "birthday", label: "生日" },
	{ key: "daysUntilBirthday", label: "距生日天数" },
	{ key: "relationship", label: "关系" },
	{ key: "lastInteraction", label: "最近互动" },
];

export class TableView {
	constructor(private view: FriendTrackerView) {}

	render(
		container: HTMLElement,
		contacts: ContactWithCountdown[],
		sort: SortConfig
	) {
		// Create header and add contact button container
		const headerContainer = container.createEl("div", {
			cls: "friend-tracker-header",
		});
		const title = headerContainer.createEl("h2", { text: "好友追踪" });
		title.createSpan({ text: String(contacts.length) });

		const addButton = headerContainer.createEl("button", {
			text: "添加联系人",
			cls: "friend-tracker-button button-outlined",
		});
		addButton.addEventListener("click", () =>
			this.view.openAddContactModal()
		);

		const content = container.createEl("div", {
			cls: "friend-tracker-content",
		});

		if (contacts.length === 0) {
			const emptyState = content.createEl("div", {
				cls: "friend-tracker-empty-state",
			});
			emptyState.createEl("p", {
				text: "暂无联系人。创建第一位联系人，开始使用吧！",
			});
			return;
		}

		const toolbar = content.createDiv({ cls: "friend-tracker-compact-sort" });
		const select = toolbar.createEl("select", { attr: { "aria-label": "排序字段" } });
		for (const { key, label } of columns) {
			select.createEl("option", { value: key, text: label });
		}
		select.value = sort.column;
		select.addEventListener("change", () => this.view.handleSort(select.value as SortConfig["column"]));
		const order = toolbar.createEl("button", {
			text: sort.direction === "asc" ? "↑ 升序" : "↓ 降序",
		});
		order.addEventListener("click", () => this.view.handleSort(sort.column));

		const table = content.createEl("table", { cls: "friend-tracker-table" });
		const header = table.createEl("thead").createEl("tr");
		for (const { key, label } of columns) {
			const th = header.createEl("th");
			const active = sort.column === key;
			if (active) th.setAttr("aria-sort", sort.direction === "asc" ? "ascending" : "descending");
			const button = th.createEl("button", {
				cls: "friend-tracker-sort-button",
				text: label + (active ? (sort.direction === "asc" ? " ↑" : " ↓") : ""),
			});
			button.addEventListener("click", () => this.view.handleSort(key));
		}
		header.createEl("th", { attr: { "aria-label": "操作" } });
		const body = table.createEl("tbody");
		this.sortContacts(contacts, sort).forEach((contact) => {
			const row = body.createEl("tr");

			const name = row.createEl("td", { cls: "friend-tracker-name-cell" });
			const link = name.createEl("button", { cls: "friend-tracker-name" });
			const days = contact.daysUntilBirthday;
			if (days === 0) link.createSpan({ text: "🎂" });
			else if (days !== null && days <= 7) link.createSpan({ cls: "birthday-status-dot" });
			link.createSpan({ text: contact.name });
			// 姓名按钮保留键盘操作，整行共用一个点击入口。
			row.addEventListener("click", () => this.view.openContact(contact.file));

			const field = (cls: string, value?: string | null) => row.createEl("td", {
				cls: "friend-tracker-" + cls + (value ? "" : " is-missing"),
				text: value || "—",
			});
			field("age", contact.age?.toString());
			field("birthday", contact.formattedBirthday);
			field("days", days === null ? null : days === 0 ? "今天生日" : days === 1 ? "明天生日" : days + " 天后");
			field("relationship-cell", contact.relationship);
			const lastInteractionCell = field("last", contact.lastInteraction);
			if (contact.lastInteraction && contact.lastInteractionSource) {
				lastInteractionCell.setAttr(
					"aria-label",
					`来自笔记「${contact.lastInteractionSource}」`
				);
			}

			// Actions cell
			const actionsCell = row.createEl("td", {
				cls: "friend-tracker-actions",
			});

			// Delete button
			const deleteButton = actionsCell.createEl("button", {
				cls: "friend-tracker-delete-button",
				attr: { "aria-label": "删除联系人「" + contact.name + "」" },
			});
			setIcon(deleteButton, "trash");

			deleteButton.addEventListener("click", (e) => {
				e.stopPropagation();
				this.view.openDeleteModal(contact.file);
			});
		});
	}

	private sortContacts(contacts: ContactWithCountdown[], sort: SortConfig) {
		return [...contacts].sort((a, b) => {
			if (sort.column === "birthday") {
				// 按「月-日」排序，支持不填出生年份的生日
				const parsedA = parseBirthday(a.birthday);
				const parsedB = parseBirthday(b.birthday);

				if (!parsedA && !parsedB) return 0;
				if (!parsedA) return 1;
				if (!parsedB) return -1;

				const aValue = parsedA.month * 100 + parsedA.day;
				const bValue = parsedB.month * 100 + parsedB.day;

				return sort.direction === "asc"
					? aValue - bValue
					: bValue - aValue;
			}

			// 最近互动按时间戳排序（提及模式下为按提及推算出的时间）
			if (sort.column === "lastInteraction") {
				const aTime = a.lastInteractionTime;
				const bTime = b.lastInteractionTime;

				if (aTime === null && bTime === null) return 0;
				if (aTime === null) return 1;
				if (bTime === null) return -1;

				return sort.direction === "asc"
					? aTime - bTime
					: bTime - aTime;
			}

			// Add special handling for daysUntilBirthday
			if (sort.column === "daysUntilBirthday") {
				// Handle null values
				if (
					a.daysUntilBirthday === null &&
					b.daysUntilBirthday === null
				)
					return 0;
				if (a.daysUntilBirthday === null) return 1;
				if (b.daysUntilBirthday === null) return -1;

				// Normal numeric comparison that respects sort direction
				return (
					(a.daysUntilBirthday - b.daysUntilBirthday) *
					(sort.direction === "asc" ? 1 : -1)
				);
			}

			const aValue = a[sort.column];
			const bValue = b[sort.column];

			// Handle null/empty values in sorting
			const emptyA = aValue === null || aValue === "";
			const emptyB = bValue === null || bValue === "";
			if (emptyA && emptyB) return 0;
			if (emptyA) return 1;
			if (emptyB) return -1;

			// Sort direction
			const direction = sort.direction === "asc" ? 1 : -1;

			// Handle different types of values
			if (sort.column === "relationship" || sort.column === "name") {
				// Case-insensitive string comparison for text columns
				const aStr = String(aValue).toLowerCase();
				const bStr = String(bValue).toLowerCase();
				return aStr < bStr ? -direction : aStr > bStr ? direction : 0;
			} else if (
				typeof aValue === "number" &&
				typeof bValue === "number"
			) {
				// Numeric comparison
				return (aValue - bValue) * direction;
			}

			// Default string comparison
			return aValue < bValue
				? -direction
				: aValue > bValue
				? direction
				: 0;
		});
	}
}
