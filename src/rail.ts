import { Component, MarkdownRenderer } from "obsidian";
import type OutlineRailPlugin from "./main";
import type { OutlineSource, RailItem } from "./types";

const HIDE_DELAY_MS = 120;
const NAV_SETTLE_MS = 600;
const MAX_DEPTH_STYLE = 5;

/** Magnification: rows within this many rows of the pointer grow. */
const MAGNIFY_RADIUS = 3.5;
/** Extra length (px) for the tick directly under the pointer. */
const MAGNIFY_MAX = 20;

/** The tick-mark outline rail mounted in a single view. */
export class Rail extends Component {
	private railEl!: HTMLElement;
	private listEl!: HTMLElement;
	private cardEl!: HTMLElement;
	/** Heading trail appended to the view header's title, or null when disabled. */
	private crumbsEl: HTMLElement | null = null;
	/** Item index the header trail currently shows (-1 = none, -2 = needs a redraw). */
	private crumbIndex = -2;
	private shown = false;

	private items: RailItem[] = [];
	private rows: HTMLElement[] = [];
	private signature = "";
	private active = -1;
	private hovered = -1;
	private pointerY: number | null = null;

	private alive = false;
	private refreshSeq = 0;
	private showSeq = 0;
	private hideTimer: number | null = null;
	private activeFrame = 0;
	private magnifyFrame = 0;
	private navLockUntil = 0;

	/** Rendered cards for the current items, keyed by index. Cleared on refresh. */
	private cards = new Map<number, Promise<HTMLElement>>();
	/** Owns the render components of every cached card. */
	private cardOwner: Component | null = null;
	private warming = false;

	constructor(
		private plugin: OutlineRailPlugin,
		readonly source: OutlineSource,
	) {
		super();
	}

	onload(): void {
		this.alive = true;
		const { side, previewLines, previewWidth } = this.plugin.settings;
		const host = this.source.host;
		host.addClass("outline-rail-host");

		this.railEl = host.createDiv({ cls: ["outline-rail", `is-${side}`] });
		this.railEl.hide();
		this.listEl = this.railEl.createDiv("outline-rail-list");

		this.cardEl = host.createDiv({ cls: ["outline-rail-card", `is-${side}`] });
		this.cardEl.style.setProperty("--outline-rail-lines", String(previewLines));
		this.cardEl.style.setProperty("--outline-rail-card-width", `${previewWidth}px`);

		if (this.plugin.settings.headerBreadcrumbs) {
			const crumbs = (this.crumbsEl = createDiv("outline-rail-crumbs"));
			this.registerDomEvent(crumbs, "click", (e) => {
				// Keep the click away from the title's own rename/reveal handlers.
				e.stopPropagation();
				const target = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>("[data-index]") : null;
				if (!target) return;
				this.jumpTo(Number(target.dataset.index));
			});
		}

		this.registerDomEvent(this.railEl, "mousemove", (e) => {
			this.pointerY = e.clientY;
			this.cancelHide();
			const i = this.indexAtY(e.clientY);
			if (i >= 0) this.setHovered(i);
			this.queueMagnify();
		});
		this.registerDomEvent(this.railEl, "mouseleave", () => {
			this.pointerY = null;
			this.queueMagnify();
			this.scheduleHide();
		});
		this.registerDomEvent(this.railEl, "click", (e) => {
			const i = this.indexAtY(e.clientY);
			if (i < 0) return;
			e.preventDefault();
			this.jumpTo(i);
		});
		this.registerDomEvent(
			this.source.scrollRoot,
			"scroll",
			(e) => {
				if (e.target instanceof Node && this.railEl.contains(e.target)) return;
				this.queueActiveUpdate();
			},
			{ capture: true, passive: true },
		);

		this.source.attach?.(this, () => this.queueActiveUpdate());
		if (this.source.isStale) {
			this.registerInterval(
				window.setInterval(() => {
					if (this.source.isStale?.()) void this.refresh();
				}, 1000),
			);
		}

		void this.refresh();
	}

	onunload(): void {
		this.alive = false;
		if (this.activeFrame) cancelAnimationFrame(this.activeFrame);
		if (this.magnifyFrame) cancelAnimationFrame(this.magnifyFrame);
		this.cancelHide();
		this.clearCards();
		this.railEl.remove();
		this.cardEl.remove();
		this.crumbsEl?.remove();
		this.source.host.removeClass("outline-rail-host");
	}

	/** Re-read headings from the source and redraw if they changed. */
	async refresh(): Promise<void> {
		const seq = ++this.refreshSeq;
		const raw = await this.source.getItems();
		if (seq !== this.refreshSeq || !this.alive) return;

		const { levels, minHeadings } = this.plugin.settings;
		const visible = raw.filter((it) => levels[it.level - 1] ?? true);

		// Nesting is derived from the headings actually shown, so skipped levels
		// (H1 → H3) or hidden levels don't leave gaps in the hierarchy.
		const stack: number[] = [];
		this.items = visible.map((it, i) => {
			while (stack.length && visible[stack[stack.length - 1]].level >= it.level) stack.pop();
			const item: RailItem = { ...it, depth: stack.length, parent: stack.length ? stack[stack.length - 1] : -1 };
			stack.push(i);
			return item;
		});

		// Section text may have changed even if the headings didn't.
		this.clearCards();

		const signature = this.items.map((it) => `${it.depth}:${it.title}`).join("\n");
		if (signature !== this.signature) {
			this.signature = signature;
			this.renderRows();
		} else if (this.hovered >= 0) {
			// Keep the open card in sync with the new content.
			const i = this.hovered;
			this.hovered = -1;
			this.setHovered(i);
		}

		this.shown = this.items.length > 0 && this.items.length >= minHeadings;
		this.railEl.toggle(this.shown);
		this.updateActive(true);
	}

	private renderRows() {
		this.hideCard();
		this.listEl.empty();
		this.active = -1;
		this.crumbIndex = -2;
		this.rows = this.items.map((it) => {
			const row = this.listEl.createDiv("outline-rail-row");
			row.style.setProperty("--depth", String(Math.min(it.depth, MAX_DEPTH_STYLE)));
			row.createDiv("outline-rail-tick");
			return row;
		});
	}

	/**
	 * Row under a viewport y coordinate. Rows have a uniform height, so this is
	 * arithmetic rather than hit-testing, and the rail's padding maps to the
	 * first/last row instead of a dead zone.
	 */
	private indexAtY(y: number): number {
		const n = this.rows.length;
		if (!n) return -1;
		const first = this.rows[0].getBoundingClientRect();
		const h = first.height || 1;
		return Math.max(0, Math.min(n - 1, Math.floor((y - first.top) / h)));
	}

	// ── Magnification ─────────────────────────────────────────────────────

	private queueMagnify() {
		if (this.magnifyFrame || !this.alive || !this.plugin.settings.magnify) return;
		this.magnifyFrame = requestAnimationFrame(() => {
			this.magnifyFrame = 0;
			this.magnify();
		});
	}

	private magnify() {
		const n = this.rows.length;
		if (!n) return;
		const y = this.pointerY;
		const first = this.rows[0].getBoundingClientRect();
		const h = first.height || 1;
		for (let i = 0; i < n; i++) {
			let near = 0;
			if (y !== null) {
				const d = Math.abs(first.top + (i + 0.5) * h - y) / h;
				// Cosine falloff: full size under the pointer, easing to 0 at the radius.
				if (d < MAGNIFY_RADIUS) near = 0.5 + 0.5 * Math.cos((Math.PI * d) / MAGNIFY_RADIUS);
			}
			const value = near >= 0.02 ? near.toFixed(2) : "";
			const row = this.rows[i];
			if (row.dataset.near === value) continue;
			row.dataset.near = value;
			if (value) {
				row.style.setProperty("--near", value);
				row.style.setProperty("--grow", `${(near * MAGNIFY_MAX).toFixed(1)}px`);
			} else {
				row.style.removeProperty("--near");
				row.style.removeProperty("--grow");
			}
		}
	}

	// ── Active heading ────────────────────────────────────────────────────

	private queueActiveUpdate() {
		if (this.activeFrame || !this.alive) return;
		this.activeFrame = requestAnimationFrame(() => {
			this.activeFrame = 0;
			this.updateActive();
		});
	}

	private updateActive(force = false) {
		if (!force && Date.now() < this.navLockUntil) return;
		const i = this.source.getActiveIndex(this.items);
		// Above the first heading (frontmatter, intro text) → treat the first as current
		// on the rail, but leave the header trail empty: the reader isn't in a section yet.
		this.setActive(i < 0 && this.items.length ? 0 : i);
		this.renderCrumbs(i);
	}

	private jumpTo(i: number) {
		const item = this.items[i];
		if (!item) return;
		this.source.navigate(item);
		this.navLockUntil = Date.now() + NAV_SETTLE_MS;
		this.setActive(i);
		this.renderCrumbs(i);
	}

	// ── Header breadcrumbs ────────────────────────────────────────────────

	/** The view header's title row (folder path + note title). Not public API. */
	private titleContainer(): HTMLElement | null {
		const leafContent = this.source.host.parentElement;
		return leafContent?.querySelector<HTMLElement>(":scope > .view-header .view-header-title-container") ?? null;
	}

	/** Show the path of headings down to item `i` after the note title. */
	private renderCrumbs(i: number) {
		const el = this.crumbsEl;
		if (!el) return;
		const container = this.titleContainer();
		if (!container) return;
		// Obsidian may rebuild the header; re-attach if we've been dropped.
		if (el.parentElement !== container) {
			container.appendChild(el);
			this.crumbIndex = -2;
		}

		const index = this.shown && this.items[i] ? i : -1;
		if (index === this.crumbIndex) return;
		this.crumbIndex = index;
		el.empty();
		const trail: number[] = [];
		for (let p = index; p >= 0; p = this.items[p].parent) trail.unshift(p);
		for (const p of trail) {
			el.createSpan({ cls: "view-header-breadcrumb-separator", text: "/" });
			const title = plainText(this.items[p].title);
			const crumb = el.createSpan({ cls: "outline-rail-crumb", text: title, attr: { "data-index": String(p) } });
			crumb.setAttr("aria-label", title);
			if (p === index) crumb.addClass("is-current");
		}
		el.toggle(trail.length > 0);
	}

	private setActive(i: number) {
		if (i === this.active) return;
		this.rows[this.active]?.removeClass("is-active");
		this.active = i;
		const row = this.rows[i];
		if (!row) return;
		row.addClass("is-active");

		// Keep the active tick visible when the rail itself overflows.
		const rail = this.railEl;
		const top = row.offsetTop;
		const bottom = top + row.offsetHeight;
		if (top < rail.scrollTop) rail.scrollTop = top - 24;
		else if (bottom > rail.scrollTop + rail.clientHeight) rail.scrollTop = bottom - rail.clientHeight + 24;
	}

	// ── Hover card ────────────────────────────────────────────────────────

	private setHovered(i: number) {
		if (i === this.hovered) return;
		this.rows[this.hovered]?.removeClass("is-hovered");
		this.hovered = i;
		this.rows[i]?.addClass("is-hovered");
		void this.showCard(i);
		void this.warmCards();
	}

	private scheduleHide() {
		this.cancelHide();
		this.hideTimer = window.setTimeout(() => this.hideCard(), HIDE_DELAY_MS);
	}

	private cancelHide() {
		if (this.hideTimer !== null) window.clearTimeout(this.hideTimer);
		this.hideTimer = null;
	}

	private hideCard() {
		this.cancelHide();
		this.showSeq++;
		this.rows[this.hovered]?.removeClass("is-hovered");
		this.hovered = -1;
		this.cardEl?.removeClass("is-visible");
	}

	private async showCard(i: number) {
		const seq = ++this.showSeq;
		const content = await this.getCard(i);
		if (seq !== this.showSeq || !this.alive) return;
		this.cardEl.replaceChildren(content);
		this.positionCard(i);
		this.cardEl.addClass("is-visible");
	}

	/**
	 * Pre-render cards while the pointer is on the rail, nearest to the pointer
	 * first, so moving along the rail swaps in finished cards instead of
	 * waiting on a render.
	 */
	private async warmCards() {
		if (this.warming) return;
		this.warming = true;
		try {
			while (this.alive && this.hovered >= 0) {
				const next = this.nearestUnrendered(this.hovered);
				if (next < 0) break;
				await this.getCard(next);
				await new Promise((r) => requestAnimationFrame(r));
			}
		} finally {
			this.warming = false;
		}
	}

	private nearestUnrendered(from: number): number {
		const n = this.items.length;
		for (let d = 0; d < n; d++) {
			if (from + d < n && !this.cards.has(from + d)) return from + d;
			if (from - d >= 0 && !this.cards.has(from - d)) return from - d;
		}
		return -1;
	}

	private clearCards() {
		this.cards.clear();
		if (this.cardOwner) this.removeChild(this.cardOwner);
		this.cardOwner = null;
	}

	private getCard(i: number): Promise<HTMLElement> {
		let card = this.cards.get(i);
		if (!card) {
			if (!this.cardOwner) this.cardOwner = this.addChild(new Component());
			card = this.buildCard(this.items[i], this.cardOwner);
			this.cards.set(i, card);
		}
		return card;
	}

	private async buildCard(item: RailItem, owner: Component): Promise<HTMLElement> {
		const { showPreview, showBreadcrumbs } = this.plugin.settings;
		const { source } = this;
		const app = this.plugin.app;
		const el = createDiv("outline-rail-card-content");

		if (showBreadcrumbs && item.parent >= 0) {
			const trail: string[] = [];
			for (let p = item.parent; p >= 0; p = this.items[p].parent) trail.unshift(plainText(this.items[p].title));
			// Keep the nearest ancestors; they're the useful part when space runs out.
			const shown = trail.length > 2 ? ["…", ...trail.slice(-2)] : trail;
			el.createDiv({ cls: "outline-rail-card-crumbs", text: shown.join(" › ") });
		}

		const titleEl = el.createDiv("outline-rail-card-title");
		try {
			if (source.renderMarkdown) {
				await MarkdownRenderer.render(app, escapeBlockSyntax(item.title), titleEl, source.sourcePath, owner);
				unwrapParagraph(titleEl);
			} else {
				titleEl.setText(item.title);
			}

			if (showPreview) {
				const preview = await source.getPreview(item, this.items);
				if (preview) {
					const bodyEl = el.createDiv("outline-rail-card-preview");
					if (source.renderMarkdown) {
						await MarkdownRenderer.render(app, preview, bodyEl, source.sourcePath, owner);
					} else {
						bodyEl.setText(preview);
					}
				}
			}
		} catch (err) {
			console.error("Outline Rail: failed to render preview", err);
			if (!titleEl.hasChildNodes()) titleEl.setText(item.title);
		}
		return el;
	}

	private positionCard(i: number) {
		const row = this.rows[i];
		if (!row) return;
		const host = this.source.host;
		const hostRect = host.getBoundingClientRect();
		const rowRect = row.getBoundingClientRect();
		const railRect = this.railEl.getBoundingClientRect();
		const card = this.cardEl;

		if (this.plugin.settings.side === "left") {
			card.style.left = `${railRect.right - hostRect.left}px`;
			card.style.right = "";
		} else {
			card.style.right = `${hostRect.right - railRect.left}px`;
			card.style.left = "";
		}

		const h = card.offsetHeight;
		const center = rowRect.top + rowRect.height / 2 - hostRect.top;
		const max = Math.max(8, host.clientHeight - h - 8);
		card.style.top = `${Math.min(Math.max(center - h / 2, 8), max)}px`;
	}
}

/** Stop a heading like "1. Intro" or "- foo" from rendering as a list. */
function escapeBlockSyntax(text: string): string {
	return text.replace(/^(\s*)(\d+)([.)])(\s)/, "$1$2\\$3$4").replace(/^(\s*)([-+*>#])(\s|$)/, "$1\\$2$3");
}

function unwrapParagraph(el: HTMLElement) {
	const only = el.children.length === 1 ? el.firstElementChild : null;
	if (only?.tagName === "P") {
		while (only.firstChild) el.insertBefore(only.firstChild, only);
		only.remove();
	}
}

/** Rough Markdown → text, for breadcrumbs. */
function plainText(md: string): string {
	return md
		.replace(/\[\[([^\]|]+\|)?([^\]]+)\]\]/g, "$2")
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/[*_~=`]+/g, "")
		.trim();
}
