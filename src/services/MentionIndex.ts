import type FriendTracker from "@/main";
import { compileHeadingRules, getMentionScope, mentionLines } from "@/utils/mentions";
import type { ContactWithCountdown } from "@/types";
import { parseDateFromName } from "@/utils/dates";

export interface MentionSummary {
	// 最近一次提及所在笔记的时间戳：日记取文件名里的日期，其他笔记取修改时间
	time: number;
	// 来源笔记名
	source: string;
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// 提及索引：一次性扫描整个库（或指定文件夹），算出每个联系人最近一次被提及的信息
// 结果会被缓存，库内容变化时通过 invalidate() 标记失效
export class MentionIndex {
	private cache?: { key: string; result: Promise<Map<string, MentionSummary>> };

	constructor(private plugin: FriendTracker) {}

	invalidate() {
		this.cache = undefined;
	}

	getSummaries(contacts: ContactWithCountdown[]): Promise<Map<string, MentionSummary>> {
		const settings = this.plugin.settings;
		const scope = getMentionScope(settings);
		const rules = compileHeadingRules(settings.mentionsExcludedHeadings);
		const key = JSON.stringify([
			scope, [...rules],
			contacts.map(c => [c.file.path, c.name, c.aliases]),
		]);
		if (this.cache?.key === key) return this.cache.result;

		// 复用进行中的扫描。失效后，旧扫描的完成不会覆盖新缓存。
		const result = this.build(contacts, scope, rules);
		this.cache = { key, result };
		void result.catch(() => {
			if (this.cache?.result === result) this.invalidate();
		});
		return result;
	}

	private async build(
		contacts: ContactWithCountdown[],
		{ scope, folder }: ReturnType<typeof getMentionScope>,
		rules: ReadonlySet<string>
	): Promise<Map<string, MentionSummary>> {
		const summaries = new Map<string, MentionSummary>();

		// 关键词（姓名与别名）→ 联系人文件路径
		const termMap = new Map<string, string[]>();
		for (const contact of contacts) {
			for (const term of [contact.name, ...contact.aliases]) {
				const key = (term || "").trim().toLowerCase();
				if (!key) continue;

				const paths = termMap.get(key);
				if (!paths) {
					termMap.set(key, [contact.file.path]);
				} else if (!paths.includes(contact.file.path)) {
					paths.push(contact.file.path);
				}
			}
		}

		if (termMap.size === 0) return summaries;

		// 长关键词排在前面，避免「小明」抢先匹配掉「小明哥」
		const pattern = new RegExp(
			Array.from(termMap.keys())
				.sort((a, b) => b.length - a.length)
				.map(escapeRegExp)
				.join("|"),
			"gi"
		);

		const contactPaths = new Set(contacts.map((c) => c.file.path));
		const files = this.plugin.app.vault.getMarkdownFiles();

		for (const file of files) {
			if (contactPaths.has(file.path)) continue;
			if (scope === "folder") {
				if (!folder) continue;
				if (!file.path.startsWith(folder + "/")) continue;
			}

			let content: string;
			try {
				content = await this.plugin.app.vault.cachedRead(file);
			} catch (error) {
				console.warn("跳过无法读取的笔记", file.path, error);
				continue;
			}
			const matchedTerms = new Set<string>();
			for (const { text } of mentionLines(content, rules)) {
				let match: RegExpExecArray | null;
				while ((match = pattern.exec(text)) !== null) {
					matchedTerms.add(match[0].toLowerCase());
				}
			}

			if (!matchedTerms.size) continue;
			const source = file.basename;
			const time = parseDateFromName(source) ?? file.stat.mtime;
			for (const term of matchedTerms) {
				for (const path of termMap.get(term) ?? []) {
					const existing = summaries.get(path);
					if (!existing || time > existing.time) {
						summaries.set(path, { time, source });
					}
				}
			}
		}

		return summaries;
	}
}
