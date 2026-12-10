import { Component, ItemView, SearchComponent, setIcon, stripHeadingForLink, View, WorkspaceLeaf } from "obsidian";
import { buildItems, plainText, renderHeading, signatureOf } from "./headings";
import type OutlineRailPlugin from "./main";
import type { OutlineSource, RailItem } from "./types";

export const OUTLINE_VIEW_TYPE = "outline-rail-outline";

const NAV_SETTLE_MS = 600;
const SEARCH_DEBOUNCE_MS = 150;

interface TreeNode {
	item: RailItem;
	/** Identifies the heading across refreshes, for keeping collapse state. */
	key: string;
	el: HTMLElement;
	selfEl: HTMLElement;
	childrenEl: HTMLElement;
	collapseEl: HTMLElement | null;
	children: number[];
}

interface OutlineViewState {
	follow?: boolean;
	showSearch?: boolean;
	query?: string;
}

/**
 * Sidebar tab listing the headings of the most recent note or PDF as a
 * collapsible tree, laid out like Obsidian's own Outline view.
 */
export class OutlineView extends ItemView {
	private target: { view: View; source: OutlineSource } | null = null;
	/** Owns the listeners bound to the current target. */
	private binding: Component | null = null;
	/** Owns the Markdown render children of the current tree. */
	private renderOwner: Component | null = null;

	private items: RailItem[] = [];
	private nodes: TreeNode[] = [];
	private signature = "";
	private path: string | null = null;
	private active = -1;
	private collapsed = new Set<string>();
	private query = "";
	private follow = true;
	private showSearch = false;

	private refreshSeq = 0;
	private activeFrame = 0;
	private navLockUntil = 0;
	/** Heading the last click jumped to; shown as current until the jump settles. */
	private navIndex = -1;
	private searchTimer: number | null = null;
	private refreshTimer: number | null = null;

	private searchButtonEl!: HTMLElement;
	private followButtonEl!: HTMLElement;
	private collapseButtonEl!: HTMLElement;
	private search!: SearchComponent;
	private searchEl!: HTMLElement;
	private emptyEl!: HTMLElement;
	private treeEl!: HTMLElement;

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: OutlineRailPlugin,
	) {
		super(leaf);
		this.navigation = false;
		// Built up front, like the core outline, so setState can run before onOpen.
		this.buildHeader();
		this.contentEl.addClass("outline-rail-view");
		this.emptyEl = this.contentEl.createDiv("pane-empty");
		this.treeEl = this.contentEl.createDiv("outline-rail-tree");
	}

	getViewType(): string {
		return OUTLINE_VIEW_TYPE;
	}

	getDisplayText(): string {
		return "Outline";
	}

	getIcon(): string {
		return "list-tree";
	}

	getState(): Record<string, unknown> {
		const state: OutlineViewState = { follow: this.follow, showSearch: this.showSearch, query: this.query };
		return { ...super.getState(), ...state };
	}

	async setState(state: unknown, result: Parameters<ItemView["setState"]>[1]): Promise<void> {
		await super.setState(state, result);
		const s = (state ?? {}) as OutlineViewState;
		if (typeof s.follow === "boolean") this.setFollow(s.follow);
		if (typeof s.showSearch === "boolean") this.setSearchShown(s.showSearch, false);
		if (typeof s.query === "string" && this.showSearch) {
			this.search.setValue(s.query);
			this.setQuery(s.query);
		}
	}

	async onOpen(): Promise<void> {
		// Capture phase: a heading's rendered links, tags or math shouldn't
		// swallow the click; the whole row jumps to the heading.
		this.registerDomEvent(
			this.treeEl,
			"click",
			(e) => {
				const target = e.target instanceof HTMLElement ? e.target : null;
				const self = target?.closest<HTMLElement>(".tree-item-self");
				if (!target || !self) return;
				e.preventDefault();
				e.stopPropagation();
				const i = Number(self.dataset.index);
				if (target.closest(".collapse-icon")) this.toggleCollapsed(i);
				else this.jumpTo(i);
			},
			{ capture: true },
		);
		this.registerDomEvent(this.treeEl, "mouseover", (e) => this.onHover(e));

		const ws = this.app.workspace;
		this.registerEvent(ws.on("active-leaf-change", (leaf) => this.retarget(leaf)));
		this.registerEvent(ws.on("file-open", () => this.retarget(null)));
		this.registerEvent(ws.on("layout-change", () => this.retarget(null)));
		this.registerEvent(
			this.app.metadataCache.on("changed", (file) => {
				if (this.target?.source.renderMarkdown && file.path === this.target.source.sourcePath) this.refreshSoon();
			}),
		);
		ws.onLayoutReady(() => this.retarget(ws.getMostRecentLeaf()));
	}

	async onClose(): Promise<void> {
		if (this.activeFrame) cancelAnimationFrame(this.activeFrame);
		if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
		if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
		this.refreshSeq++;
		this.unbind();
	}

	/** Redraw from scratch, e.g. after the heading-level settings change. */
	reload() {
		this.signature = "";
		void this.refresh();
	}

	// ── Header ────────────────────────────────────────────────────────────

	private buildHeader() {
		const header = this.containerEl.createDiv({ cls: "nav-header", prepend: true });
		const buttons = header.createDiv("nav-buttons-container");
		const button = (icon: string, label: string, onClick: () => void) => {
			const el = buttons.createDiv({ cls: "clickable-icon nav-action-button", attr: { "aria-label": label } });
			setIcon(el, icon);
			el.addEventListener("click", onClick);
			return el;
		};

		this.searchButtonEl = button("search", "Show search filter", () => this.setSearchShown(!this.showSearch, true));
		this.followButtonEl = button("gallery-vertical", "Follow current heading", () => {
			this.setFollow(!this.follow);
			this.app.workspace.requestSaveLayout();
		});
		this.collapseButtonEl = button("chevrons-down-up", "Collapse all", () => this.toggleCollapseAll());
		this.followButtonEl.toggleClass("is-active", this.follow);

		this.search = new SearchComponent(header).setPlaceholder("Filter headings…");
		this.searchEl = this.search.inputEl.closest<HTMLElement>(".search-input-container") ?? this.search.inputEl;
		this.search.onChange((value) => {
			if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
			this.searchTimer = window.setTimeout(() => {
				this.searchTimer = null;
				this.setQuery(value);
				this.app.workspace.requestSaveLayout();
			}, SEARCH_DEBOUNCE_MS);
		});
		this.search.inputEl.addEventListener("keydown", (e) => {
			if (e.key === "Escape" && !e.isComposing) {
				e.preventDefault();
				this.setSearchShown(false, false);
			}
		});
		this.searchEl.hide();
	}

	private setSearchShown(show: boolean, focus: boolean) {
		if (show !== this.showSearch) {
			this.showSearch = show;
			this.searchEl.toggle(show);
			this.searchButtonEl.toggleClass("is-active", show);
			if (!show) {
				this.search.setValue("");
				this.setQuery("");
			}
			this.app.workspace.requestSaveLayout();
		}
		if (show && focus) {
			this.search.inputEl.focus();
			this.search.inputEl.select();
		}
	}

	private setFollow(follow: boolean) {
		this.follow = follow;
		this.followButtonEl.toggleClass("is-active", follow);
		if (follow) this.revealActive();
	}

	// ── Target document ───────────────────────────────────────────────────

	/**
	 * Follow `leaf` if it shows a note or PDF; otherwise stay on the current
	 * document while it's still open (e.g. when focus moves to the sidebar).
	 */
	private retarget(leaf: WorkspaceLeaf | null) {
		const supported = (v: View | undefined | null) => !!v && this.plugin.isOutlineable(v);
		let view: View | null = null;
		if (leaf && supported(leaf.view)) {
			view = leaf.view;
		} else if (this.target && this.isLive(this.target.view)) {
			view = this.target.view;
		} else {
			const recent = this.app.workspace.getMostRecentLeaf();
			if (recent && supported(recent.view)) view = recent.view;
		}

		if (view && view === this.target?.view) {
			void this.refresh();
			return;
		}
		this.bind(view);
	}

	private isLive(view: View): boolean {
		return view.leaf.view === view && view.containerEl.isConnected;
	}

	private bind(view: View | null) {
		this.unbind();
		// Don't leave the previous document's headings up while a PDF loads.
		this.treeEl.empty();
		this.nodes = [];
		this.items = [];
		this.active = -1;
		this.signature = "";
		this.navLockUntil = 0;
		this.emptyEl.hide();
		const source = view ? this.plugin.createSource(view) : null;
		if (view && source) {
			this.target = { view, source };
			const binding = (this.binding = this.addChild(new Component()));
			binding.registerDomEvent(source.scrollRoot, "scroll", () => this.queueActiveUpdate(), {
				capture: true,
				passive: true,
			});
			source.attach?.(binding, () => this.queueActiveUpdate());
			if (source.isStale) {
				binding.registerInterval(
					window.setInterval(() => {
						if (source.isStale?.()) void this.refresh();
					}, 1000),
				);
			}
		}
		void this.refresh();
	}

	private unbind() {
		if (this.binding) this.removeChild(this.binding);
		this.binding = null;
		this.target = null;
	}

	private refreshSoon() {
		if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
		this.refreshTimer = window.setTimeout(() => {
			this.refreshTimer = null;
			void this.refresh();
		}, 250);
	}

	private async refresh(): Promise<void> {
		const seq = ++this.refreshSeq;
		const source = this.target?.source ?? null;
		const raw = source ? await source.getItems() : [];
		if (seq !== this.refreshSeq) return;

		const path = source ? source.sourcePath : null;
		if (path !== this.path) {
			// A different document: start from a fully expanded tree at the top.
			this.path = path;
			this.collapsed.clear();
			this.signature = "";
			this.contentEl.scrollTop = 0;
		}

		this.items = buildItems(raw, this.plugin.settings.levels);
		const signature = `${path ?? ""}\n${signatureOf(this.items)}`;
		if (signature !== this.signature) {
			this.signature = signature;
			this.renderTree();
		}
		this.updateActive(true);
	}

	// ── Tree ──────────────────────────────────────────────────────────────

	private renderTree() {
		if (this.renderOwner) this.removeChild(this.renderOwner);
		const owner = (this.renderOwner = this.addChild(new Component()));
		const source = this.target?.source;

		this.treeEl.empty();
		this.nodes = [];
		this.active = -1;

		this.items.forEach((item, i) => {
			const parent = item.parent >= 0 ? this.nodes[item.parent] : null;
			const el = (parent ? parent.childrenEl : this.treeEl).createDiv("tree-item");
			const selfEl = el.createDiv({ cls: "tree-item-self is-clickable", attr: { "data-index": String(i) } });
			const innerEl = selfEl.createDiv("tree-item-inner outline-rail-heading");
			const childrenEl = el.createDiv("tree-item-children");
			const key = parent ? `${parent.key}\n${item.title}` : item.title;
			parent?.children.push(i);
			this.nodes.push({ item, key, el, selfEl, childrenEl, collapseEl: null, children: [] });
			if (source) void renderHeading(this.app, source, item.title, innerEl, owner);
		});

		for (const node of this.nodes) {
			if (!node.children.length) continue;
			const icon = (node.collapseEl = createDiv("tree-item-icon collapse-icon"));
			setIcon(icon, "right-triangle");
			node.selfEl.prepend(icon);
			node.selfEl.addClass("mod-collapsible");
		}

		this.emptyEl.setText(this.target ? "No headings found." : "Open a note or PDF to see its outline.");
		this.emptyEl.toggle(this.items.length === 0);
		this.applyVisibility();
	}

	private toggleCollapsed(i: number) {
		const node = this.nodes[i];
		if (!node?.collapseEl) return;
		if (this.collapsed.has(node.key)) this.collapsed.delete(node.key);
		else this.collapsed.add(node.key);
		this.applyVisibility();
	}

	private toggleCollapseAll() {
		const collapse = this.anyExpanded();
		for (const node of this.nodes) {
			if (!node.collapseEl) continue;
			if (collapse) this.collapsed.add(node.key);
			else this.collapsed.delete(node.key);
		}
		this.applyVisibility();
	}

	private anyExpanded(): boolean {
		return this.nodes.some((n) => n.collapseEl && !this.collapsed.has(n.key));
	}

	private setQuery(query: string) {
		this.query = query.trim().toLowerCase();
		this.applyVisibility();
	}

	/** Apply collapse state and the search filter to the DOM. */
	private applyVisibility() {
		const q = this.query;
		let shown: Set<number> | null = null;
		if (q) {
			// Matches, plus their ancestors so each match keeps its context.
			shown = new Set();
			this.nodes.forEach((node, i) => {
				if (!plainText(node.item.title).toLowerCase().includes(q)) return;
				for (let p = i; p >= 0 && !shown!.has(p); p = this.nodes[p].item.parent) shown!.add(p);
			});
		}

		this.nodes.forEach((node, i) => {
			node.el.toggle(!shown || shown.has(i));
			const collapsed = !!node.collapseEl && this.collapsed.has(node.key);
			// A filter shows every match, so it overrides collapsing.
			const closed = collapsed && !q;
			node.el.toggleClass("is-collapsed", closed);
			node.collapseEl?.toggleClass("is-collapsed", closed);
			node.childrenEl.toggle(!closed);
		});
		this.treeEl.toggleClass("is-filtered", !!q);

		const expanded = this.anyExpanded();
		setIcon(this.collapseButtonEl, expanded ? "chevrons-down-up" : "chevrons-up-down");
		this.collapseButtonEl.setAttr("aria-label", expanded ? "Collapse all" : "Expand all");

		if (q && shown && this.nodes.length) {
			this.emptyEl.setText("No matching headings.");
			this.emptyEl.toggle(shown.size === 0);
		} else if (this.nodes.length) {
			this.emptyEl.hide();
		}
	}

	// ── Active heading ────────────────────────────────────────────────────

	private queueActiveUpdate() {
		if (this.activeFrame) return;
		this.activeFrame = requestAnimationFrame(() => {
			this.activeFrame = 0;
			this.updateActive();
		});
	}

	private updateActive(force = false) {
		// Right after a jump, keep the clicked heading. The viewer may still be at the
		// old position (pdf.js scrolls asynchronously), so even a forced update — e.g.
		// from the refresh that follows the click focusing the leaf — must not read it.
		if (Date.now() < this.navLockUntil) {
			if (force) this.setActive(this.navIndex);
			return;
		}
		const source = this.target?.source;
		this.setActive(source && this.items.length ? source.getActiveIndex(this.items) : -1);
	}

	private setActive(i: number) {
		if (i === this.active) return;
		this.nodes[this.active]?.selfEl.removeClass("is-active");
		this.active = i;
		this.nodes[i]?.selfEl.addClass("is-active");
		if (this.follow) this.revealActive();
	}

	/** Expand the active heading's ancestors and scroll it into view. */
	private revealActive() {
		const node = this.nodes[this.active];
		if (!node) return;
		let opened = false;
		for (let p = node.item.parent; p >= 0; p = this.nodes[p].item.parent) {
			opened = this.collapsed.delete(this.nodes[p].key) || opened;
		}
		if (opened) this.applyVisibility();

		const scroller = this.contentEl;
		if (!scroller.isShown()) return;
		const row = node.selfEl.getBoundingClientRect();
		const box = scroller.getBoundingClientRect();
		const margin = 24;
		if (row.top < box.top + margin) scroller.scrollTop -= box.top + margin - row.top;
		else if (row.bottom > box.bottom - margin) scroller.scrollTop += row.bottom - box.bottom + margin;
	}

	private jumpTo(i: number) {
		const item = this.items[i];
		const target = this.target;
		if (!item || !target) return;
		if (this.isLive(target.view)) this.app.workspace.setActiveLeaf(target.view.leaf, { focus: true });
		target.source.navigate(item);
		this.navLockUntil = Date.now() + NAV_SETTLE_MS;
		this.navIndex = i;
		this.setActive(i);
	}

	// ── Hover preview ─────────────────────────────────────────────────────

	/** Page preview of the section (Ctrl/Cmd-hover by default), like the core outline. */
	private onHover(e: MouseEvent) {
		const source = this.target?.source;
		if (!source?.renderMarkdown) return;
		const self = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>(".tree-item-self") : null;
		if (!self || (e.relatedTarget instanceof Node && self.contains(e.relatedTarget))) return;
		const item = this.items[Number(self.dataset.index)];
		if (!item) return;
		this.app.workspace.trigger("hover-link", {
			event: e,
			source: OUTLINE_VIEW_TYPE,
			hoverParent: this,
			targetEl: self,
			linktext: `#${stripHeadingForLink(item.title)}`,
			sourcePath: source.sourcePath,
		});
	}
}
