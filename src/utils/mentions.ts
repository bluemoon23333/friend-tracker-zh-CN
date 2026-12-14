import type { FriendTrackerSettings } from "@/types";

export function getMentionScope(settings: FriendTrackerSettings) {
	return {
		scope: settings.mentionsSearchScope || "vault",
		folder: (settings.mentionsFolder || "").trim().replace(/^\/+|\/+$/g, ""),
	};
}

// 有 # 前缀时限定标题层级，否则匹配任意层级的完整标题。
const heading = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|$)/;

function titleOf(match: RegExpMatchArray): string {
	return (match[2] ?? "").replace(/(?:^|[ \t]+)#+[ \t]*$/, "").trim();
}

export function compileHeadingRules(entries: string[]) {
	const rules = new Set<string>();
	for (const entry of entries) {
		const value = entry.trim();
		const match = value.match(heading);
		const title = match ? titleOf(match) : value;
		if (title) rules.add((match?.[1].length ?? 0) + ":" + title);
	}
	return rules;
}

// 详情和最近互动共用此扫描器，保留原文行号用于跳转。
export function* mentionLines(content: string, rules: ReadonlySet<string>) {
	const lines = content.split(/\r?\n/);
	let frontmatter = lines[0].trim() === "---";
	let fence = "";
	let excludedLevel = 0;
	for (let i = 0; i < lines.length; i++) {
		const text = lines[i];
		if (frontmatter) {
			if (i > 0 && text.trim() === "---") frontmatter = false;
			continue;
		}

		// 围栏内的示例标题不能开启或结束被排除的章节。
		const marker = text.match(/^\s*(`{3,}|~{3,})(.*)$/);
		if (fence) {
			if (marker && marker[1].startsWith(fence) && !marker[2].trim()) {
				fence = "";
			}
			continue;
		}
		if (marker) {
			fence = marker[1];
			continue;
		}

		if (rules.size) {
			const match = text.match(heading);
			if (match) {
				const level = match[1].length;
				if (excludedLevel && level > excludedLevel) continue;
				const title = titleOf(match);
				excludedLevel = rules.has("0:" + title) || rules.has(level + ":" + title)
					? level : 0;
			}
			if (excludedLevel) continue;
		}
		yield { line: i + 1, text };
	}
}
