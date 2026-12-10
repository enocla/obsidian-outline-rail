import { debounce, ItemView, MarkdownView, Plugin, TFile, View } from "obsidian";
import { Rail } from "./rail";
import { DEFAULT_SETTINGS, OutlineRailSettings, OutlineRailSettingTab } from "./settings";
import { MarkdownSource } from "./sources/markdown";
import { PdfSource } from "./sources/pdf";
import type { OutlineSource } from "./types";
import { OUTLINE_VIEW_TYPE, OutlineView } from "./view";

export default class OutlineRailPlugin extends Plugin {
	settings!: OutlineRailSettings;
	private rails = new Map<View, Rail>();

	private syncSoon = debounce(() => this.sync(), 100, true);

	async onload() {
		await this.loadSettings();
		this.addSettingTab(new OutlineRailSettingTab(this.app, this));

		this.registerView(OUTLINE_VIEW_TYPE, (leaf) => new OutlineView(leaf, this));
		this.registerHoverLinkSource(OUTLINE_VIEW_TYPE, { display: "Outline Rail sidebar", defaultMod: true });
		this.addCommand({
			id: "open-outline",
			name: "Show outline in sidebar",
			callback: () => void this.openOutline(true),
		});

		this.addCommand({
			id: "toggle",
			name: "Toggle outline rail",
			callback: async () => {
				this.settings.enabled = !this.settings.enabled;
				await this.saveSettings();
			},
		});

		this.addCommand({
			id: "switch-side",
			name: "Move outline rail to the other side",
			callback: async () => {
				this.settings.side = this.settings.side === "left" ? "right" : "left";
				await this.saveSettings();
			},
		});

		this.app.workspace.onLayoutReady(() => {
			this.sync();
			void this.addOutlineOnFirstRun();
		});
		this.registerEvent(this.app.workspace.on("layout-change", () => this.syncSoon()));
		this.registerEvent(this.app.workspace.on("file-open", () => this.syncSoon()));
		this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.syncSoon()));

		const refreshFor = debounce(
			(file: TFile) => {
				for (const [view, rail] of this.rails) {
					if (view instanceof MarkdownView && view.file === file) void rail.refresh();
				}
			},
			250,
			false,
		);
		this.registerEvent(this.app.metadataCache.on("changed", (file) => refreshFor(file)));
	}

	onunload() {
		this.rails.clear();
	}

	/** Attach rails to every supported view and drop rails whose view is gone. */
	sync() {
		const seen = new Set<View>();
		if (this.settings.enabled) {
			this.app.workspace.iterateAllLeaves((leaf) => {
				if (leaf.isDeferred) return;
				const view = leaf.view;
				const source = this.sourceFor(view);
				if (!source) return;
				seen.add(view);
				const rail = this.rails.get(view);
				if (rail) {
					void rail.refresh();
				} else {
					const created = new Rail(this, source);
					this.rails.set(view, created);
					this.addChild(created);
				}
			});
		}
		for (const [view, rail] of this.rails) {
			if (!seen.has(view)) {
				this.removeChild(rail);
				this.rails.delete(view);
			}
		}
	}

	/** Rail source for a view, honouring the per-document-type settings. */
	private sourceFor(view: View): OutlineSource | null {
		if (view instanceof MarkdownView && !this.settings.markdown) return null;
		if (view instanceof ItemView && view.getViewType() === "pdf" && !this.settings.pdf) return null;
		return this.createSource(view);
	}

	/** True for views that have an outline: Markdown notes and PDFs. */
	isOutlineable(view: View): boolean {
		return view instanceof MarkdownView || (view instanceof ItemView && view.getViewType() === "pdf");
	}

	createSource(view: View): OutlineSource | null {
		if (view instanceof MarkdownView) return new MarkdownSource(this.app, view);
		if (view instanceof ItemView && view.getViewType() === "pdf") return new PdfSource(view);
		return null;
	}

	/** Open (or reveal) the outline tab in the right sidebar. */
	async openOutline(reveal: boolean) {
		const { workspace } = this.app;
		let leaf = workspace.getLeavesOfType(OUTLINE_VIEW_TYPE)[0];
		if (!leaf) {
			const right = workspace.getRightLeaf(false);
			if (!right) return;
			await right.setViewState({ type: OUTLINE_VIEW_TYPE, active: reveal });
			leaf = right;
		}
		if (reveal) await workspace.revealLeaf(leaf);
	}

	/** Add the sidebar tab once, on first run; after that the user's layout decides. */
	private async addOutlineOnFirstRun() {
		if (this.settings.outlineTabAdded) return;
		this.settings.outlineTabAdded = true;
		await this.saveData(this.settings);
		if (this.app.workspace.getLeavesOfType(OUTLINE_VIEW_TYPE).length === 0) await this.openOutline(false);
	}

	/** Tear down and rebuild all rails (after a settings change). */
	rebuild() {
		for (const rail of this.rails.values()) this.removeChild(rail);
		this.rails.clear();
		this.sync();
		for (const leaf of this.app.workspace.getLeavesOfType(OUTLINE_VIEW_TYPE)) {
			if (leaf.view instanceof OutlineView) leaf.view.reload();
		}
	}

	async loadSettings() {
		const data = (await this.loadData()) as Partial<OutlineRailSettings> | null;
		this.settings = { ...DEFAULT_SETTINGS, ...data };
		const levels = [...DEFAULT_SETTINGS.levels];
		data?.levels?.forEach((v, i) => (levels[i] = v));
		this.settings.levels = levels;
	}

	async saveSettings() {
		await this.saveData(this.settings);
		this.rebuild();
	}
}
