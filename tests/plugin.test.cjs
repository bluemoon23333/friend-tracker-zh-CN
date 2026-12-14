const { test } = require("node:test");
const assert = require("node:assert/strict");
const esbuild = require("esbuild");

// 测试源码，复用项目的 TS 路径别名，不依赖已构建的 main.js 或本地库。
const { outputFiles } = esbuild.buildSync({
	stdin: {
		contents: `
			export { default as Plugin } from "./src/main";
			export * from "./src/utils/mentions";
			export * from "./src/services/MentionIndex";
			export * from "./src/components/MentionsView";
			export * from "./src/services/ContactOperations";
			export * from "./src/types";
			export { FriendTrackerView } from "./src/views/FriendTrackerView";
			export { ContactPageView } from "./src/views/ContactPageView";
		`,
		resolveDir: process.cwd(),
	},
	bundle: true, write: false, platform: "node", external: ["obsidian"],
});

class TFile {
	constructor(path) {
		this.path = path;
		this.basename = path.split("/").pop().replace(/\.md$/, "");
		this.extension = path.split(".").pop();
		this.stat = { mtime: 1, ctime: 1 };
	}
}

const stub = {
	TFile, ItemView: class {}, Plugin: class {}, PluginSettingTab: class {},
	Modal: class {}, AbstractInputSuggest: class {},
	getFrontMatterInfo: content => ({ frontmatter: content }),
	parseYaml: JSON.parse,
};
const bundle = {};
new Function("module", "require", outputFiles[0].text)(bundle, () => stub);
const {
	Plugin, compileHeadingRules, mentionLines, MentionIndex,
	MentionsView, ContactOperations, ContactPageView, FriendTrackerView, DEFAULT_SETTINGS,
} = bundle.exports;

function lines(content, entries = []) {
	return [...mentionLines(content, compileHeadingRules(entries))].map(row => row.line);
}

test("限定层级，跳过嵌套章节，保留原始行号和同级后的提及", () => {
	const text = "李明\r\n# 今日时间记录\r\n小明\r\n## 晚餐\r\n李明\r\n# 总结\r\n小明";
	assert.deepEqual(lines(text, ["# 今日时间记录"]), [1, 6, 7]);
	assert.deepEqual(lines(text, ["## 今日时间记录"]), [1, 2, 3, 4, 5, 6, 7]);
});

test("纯文本匹配各级完整标题，支持连续排除、结束井号与空规则", () => {
	const text = "## 日志 ###\n李明\n## 明细\n李明\n# 日志摘要\n李明\n###### 日志\n小明";
	assert.deepEqual(lines(text, [" 日志  ", "## 明细", "", "日志"]), [5, 6]);
	assert.deepEqual(lines(text, []), [1, 2, 3, 4, 5, 6, 7, 8]);
});

test("元数据与代码围栏中的标题不改变排除状态，标签不当作标题", () => {
	const text = [
		"---", "# 日志", "---", "#日志", "~~~~md", "# 日志", "~~~", "~~~~",
		"李明", "## 日志", "````md", "# 总结", "```", "````", "小明", "# 总结", "李明",
	].join("\n");
	assert.deepEqual(lines(text, ["日志"]), [4, 9, 16, 17]);
});

function fixture() {
	const file = new TFile("好友追踪/李明.md");
	const contact = { file, name: "李明", aliases: ["小明"] };
	const files = [file, ...["日记/2026-12-01.md", "日记/子目录/2026-12-02.md", "日记外/2026-12-03.md"].map(p => new TFile(p))];
	const contents = [JSON.stringify({ name: "李明", aliases: ["小明"] }),
		"# 日志\n李明\n# 总结\n小明", "# 日志\n小明\n## 子标题\n李明", "李明"];
	const reads = [];
	const vault = {
		getMarkdownFiles: () => files,
		getFolderByPath: () => ({ children: [file, new TFile("好友追踪/头像.png")] }),
		async cachedRead(f) {
			reads.push(f.path);
			return contents[files.indexOf(f)];
		},
	};
	const settings = { ...DEFAULT_SETTINGS, interactionMode: "mentions",
		mentionsSearchScope: "folder", mentionsFolder: "/日记/", mentionsExcludedHeadings: ["日志"] };
	const plugin = { settings, app: { vault } };
	plugin.mentionIndex = new MentionIndex(plugin);
	return { plugin, file, contact, reads, vault };
}

test("别名、姓名和文件夹过滤同时作用于详情与最近互动，规则改变不复用旧结果", async () => {
	const { plugin, file, contact, reads } = fixture();
	const ops = new ContactOperations(plugin);
	const view = new MentionsView({ app: plugin.app, file, plugin });
	view.terms = [contact.name, ...contact.aliases];
	const hits = await view.collectMentions(0);
	assert.deepEqual(hits.map(h => [h.file.basename, h.line, h.matchedTerm]), [["2026-12-01", 4, "小明"]]);
	assert.equal((await ops.getContacts())[0].lastInteractionSource, "2026-12-01");
	plugin.settings.mentionsExcludedHeadings = [];
	assert.equal((await ops.getContacts())[0].lastInteractionSource, "2026-12-02");
	assert.equal((await view.collectMentions(0)).length, 4);
	assert.ok(reads.every(path => !path.includes("日记外")));
});

test("生日检查及手动模式仅读取联系人 Markdown，不扫描日记和附件", async () => {
	const { plugin, file, reads } = fixture();
	const ops = new ContactOperations(plugin);
	await ops.getContacts({ includeMentions: false });
	plugin.settings.interactionMode = "manual";
	await ops.getContacts();
	assert.deepEqual(reads, [file.path, file.path]);
});

test("相同请求共用扫描，失效中的旧任务不会覆盖新缓存", async () => {
	const { plugin, contact, reads } = fixture();
	const index = plugin.mentionIndex;
	const first = index.getSummaries([contact]);
	assert.equal(first, index.getSummaries([contact]));
	index.invalidate();
	const second = index.getSummaries([contact]);
	assert.notEqual(first, second);
	await Promise.all([first, second]);
	assert.equal(index.getSummaries([contact]), second);
	assert.equal(reads.length, 4);
});

test("注册发生在恢复布局前，复用延迟标签且不替换启动文档", async () => {
	const plugin = new Plugin();
	const views = {};
	const leaf = {
		isDeferred: true, getIcon: () => "lucide-file",
		async loadIfDeferred() { this.view = views["friend-tracker-view"](this); this.isDeferred = false; },
	};
	const revealed = [];
	const workspace = {
		onLayoutReady(cb) { this.ready = cb; },
		getLeavesOfType: type => type === "friend-tracker-view" ? [leaf] : [],
		getRightLeaf() { assert.fail("已有延迟视图时不应创建新标签"); },
		async revealLeaf(target) { revealed.push(target); },
	};
	plugin.app = { workspace, vault: { on() {}, getFolderByPath() {} } };
	plugin.loadData = async () => ({});
	plugin.registerEvent = plugin.addSettingTab = () => {};
	plugin.registerView = (type, factory) => views[type] = factory;
	plugin.addRibbonIcon = (icon, label, cb) => Object.assign(plugin, { icon, activate: cb });
	const loading = plugin.onload();
	assert.deepEqual(Object.keys(views).sort(), ["contact-page-view", "friend-tracker-view"]);
	await loading;
	await plugin.activate();
	assert.deepEqual(revealed, [leaf]);
	workspace.ready();
	assert.equal(leaf.view.icon, plugin.icon);
	assert.equal(leaf.view.icon, "user");
	assert.equal(leaf.view.navigation, false);
	assert.equal(revealed.length, 1);
});

test("手动记录乱序时取最新日期，排序后编辑与删除的索引对应同一条记录", async () => {
	const { plugin, vault, file } = fixture();
	const interactions = [
		{ date: "2026-01-01", text: "较早" },
		{ date: "2026-03-01", text: "较新" },
	];
	vault.cachedRead = async () => JSON.stringify({ name: "李明", interactions });
	plugin.settings.interactionMode = "manual";
	const [contact] = await new ContactOperations(plugin).getContacts();
	assert.equal(contact.lastInteractionTime, new Date(2026, 2, 1).getTime());

	const view = Object.create(ContactPageView.prototype);
	const disk = { notes: "来自外部修改的笔记", interactions };
	view.app = { fileManager: { processFrontMatter: async (target, write) => {
		assert.equal(target, file);
		write(disk);
	} } };
	view._file = file;
	view.contactData = { notes: "原值", interactions: [...interactions] };
	view.render = () => {};
	view.sortInteractions();
	assert.equal(view.contactData.interactions[0].text, "较新");
	await view.deleteInteraction(0);
	assert.deepEqual(disk.interactions.map(item => item.text), ["较早"]);
	assert.equal(disk.notes, "来自外部修改的笔记");
});

test("切换联系人后，未完成的扫描停止读取剩余文件", async () => {
	const { plugin, file, reads } = fixture();
	const view = new MentionsView({ app: plugin.app, file, plugin });
	view.terms = ["李明"];
	const old = view.collectMentions(0);
	view.cancel();
	assert.deepEqual(await old, []);
	assert.equal(reads.length, 1);
});

function createTracker(storage) {
	const plugin = new Plugin();
	const view = new FriendTrackerView({}, plugin);
	const redraws = [];
	view.renderTable = () => redraws.push(view.currentSort);
	plugin.app = { workspace: { getLeavesOfType: () => [{ view }, { view: {} }] } };
	plugin.loadData = async () => storage.data;
	plugin.saveData = async data => { storage.data = JSON.parse(JSON.stringify(data)); };
	return { plugin, view, redraws };
}

test("切换排序字段保持方向，再次点击当前列反转方向，重新加载保留最后的选择", async () => {
	const storage = { data: { defaultSortColumn: "age", defaultSortDirection: "desc", contactsFolder: "朋友" } };
	const { plugin, view, redraws } = createTracker(storage);
	await plugin.loadSettings();
	await view.handleSort("birthday");
	await view.handleSort("birthday");
	await view.handleSort("name");
	await view.handleSort("name");
	await view.handleSort("lastInteraction");
	assert.deepEqual(redraws, [
		{ column: "birthday", direction: "desc" },
		{ column: "birthday", direction: "asc" },
		{ column: "name", direction: "asc" },
		{ column: "name", direction: "desc" },
		{ column: "lastInteraction", direction: "desc" },
	]);
	const reopened = createTracker(storage);
	await reopened.plugin.loadSettings();
	assert.deepEqual(reopened.view.currentSort, { column: "lastInteraction", direction: "desc" });
	assert.equal(reopened.plugin.settings.contactsFolder, "朋友");
});

test("设置页与列表共用排序，快速连续切换时最后一次选择写入磁盘", async () => {
	const storage = {};
	const { plugin, view } = createTracker(storage);
	await plugin.loadSettings();
	let release;
	const pending = new Promise(resolve => { release = resolve; });
	let writes = 0;
	plugin.saveData = async data => {
		const copy = JSON.parse(JSON.stringify(data));
		if (++writes === 1) await pending;
		storage.data = copy;
	};
	const first = plugin.setContactSort({ direction: "desc" });
	await Promise.resolve();
	const second = view.handleSort("name");
	const third = plugin.setContactSort({ column: "relationship" });
	assert.deepEqual(view.currentSort, { column: "relationship", direction: "desc" });
	release();
	await Promise.all([first, second, third]);
	assert.equal(storage.data.defaultSortColumn, "relationship");
	assert.equal(storage.data.defaultSortDirection, "desc");
});
