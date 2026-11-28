import { Component, MarkdownRenderer } from "obsidian";
import type OutlineRailPlugin from "./main";
import type { OutlineSource, RailItem } from "./types";

const HIDE_DELAY_MS = 120;
const NAV_SETTLE_MS = 600;
const MAX_DEPTH_STYLE = 5;

/** The tick-mark outline rail mounted in a single view. */
export class Rail extends Component {
	private railEl!: HTMLElement;
	private listEl!: HTMLElement;
	private cardEl!: HTMLElement;

	private items: RailItem[] = [];
	private rows: HTMLElement[] = [];
	private signature = "";
	private active = -1;
	private hovered = -1;

	private alive = false;
	private refreshSeq = 0;
	private renderSeq = 0;
	private cardComponent: Component | null = null;
	private hideTimer: number | null = null;
	private frame = 0;
	private navLockUntil = 0;

	constructor(
		private plugin: OutlineRailPlugin,
		readonly source: OutlineSource,
	) {
		super();
	}

	onload(): void {
		this.alive = true;
		const { side, previewLines } = this.plugin.settings;
		const host = this.source.host;
		host.addClass("outline-rail-host");

		this.railEl = host.createDiv({ cls: ["outline-rail", `is-${side}`] });
		this.railEl.hide();
		this.listEl = this.railEl.createDiv("outline-rail-list");

		this.cardEl = host.createDiv({ cls: ["outline-rail-card", `is-${side}`] });
		this.cardEl.style.setProperty("--outline-rail-lines", String(previewLines));

		this.registerDomEvent(this.listEl, "mousemove", (e) => {
			const i = this.rowIndex(e.target);
			if (i < 0) return;
			this.cancelHide();
			this.setHovered(i);
		});
		this.registerDomEvent(this.railEl, "mouseenter", () => this.cancelHide());
		this.registerDomEvent(this.railEl, "mouseleave", () => this.scheduleHide());
		this.registerDomEvent(this.listEl, "click", (e) => {
			const i = this.rowIndex(e.target);
			if (i < 0) return;
			e.preventDefault();
			this.source.navigate(this.items[i]);
			this.navLockUntil = Date.now() + NAV_SETTLE_MS;
			this.setActive(i);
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
		if (this.frame) cancelAnimationFrame(this.frame);
		this.cancelHide();
		this.cardComponent?.unload();
		this.cardComponent = null;
		this.railEl.remove();
		this.cardEl.remove();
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

		const signature = this.items.map((it) => `${it.depth}:${it.title}`).join("\n");
		if (signature !== this.signature) {
			this.signature = signature;
			this.renderRows();
		}

		this.railEl.toggle(this.items.length > 0 && this.items.length >= minHeadings);
		this.updateActive(true);
	}

	private renderRows() {
		this.hideCard();
		this.listEl.empty();
		this.active = -1;
		this.rows = this.items.map((it, i) => {
			const row = this.listEl.createDiv("outline-rail-row");
			row.dataset.index = String(i);
			row.style.setProperty("--depth", String(Math.min(it.depth, MAX_DEPTH_STYLE)));
			row.createDiv("outline-rail-tick");
			return row;
		});
	}

	private rowIndex(target: EventTarget | null): number {
		if (!(target instanceof HTMLElement)) return -1;
		const row = target.closest<HTMLElement>(".outline-rail-row");
		const i = row ? Number(row.dataset.index) : -1;
		return Number.isInteger(i) && i < this.items.length ? i : -1;
	}

	// ── Active heading ────────────────────────────────────────────────────

	private queueActiveUpdate() {
		if (this.frame || !this.alive) return;
		this.frame = requestAnimationFrame(() => {
			this.frame = 0;
			this.updateActive();
		});
	}

	private updateActive(force = false) {
		if (!force && Date.now() < this.navLockUntil) return;
		const i = this.source.getActiveIndex(this.items);
		// Above the first heading (frontmatter, intro text) → treat the first as current.
		this.setActive(i < 0 && this.items.length ? 0 : i);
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
		this.renderSeq++;
		this.rows[this.hovered]?.removeClass("is-hovered");
		this.hovered = -1;
		this.cardEl?.removeClass("is-visible");
	}

	private async showCard(i: number) {
		const seq = ++this.renderSeq;
		const item = this.items[i];
		if (!item) return;
		const { showPreview, showBreadcrumbs } = this.plugin.settings;
		const { source } = this;
		const app = this.plugin.app;

		const component = new Component();
		component.load();
		const frag = createDiv();

		if (showBreadcrumbs && item.parent >= 0) {
			const trail: string[] = [];
			for (let p = item.parent; p >= 0; p = this.items[p].parent) trail.unshift(plainText(this.items[p].title));
			// Keep the nearest ancestors; they're the useful part when space runs out.
			const shown = trail.length > 2 ? ["…", ...trail.slice(-2)] : trail;
			frag.createDiv({ cls: "outline-rail-card-crumbs", text: shown.join(" › ") });
		}

		const titleEl = frag.createDiv("outline-rail-card-title");
		const bodyEl = createDiv("outline-rail-card-preview");

		try {
			if (source.renderMarkdown) {
				await MarkdownRenderer.render(app, escapeBlockSyntax(item.title), titleEl, source.sourcePath, component);
				unwrapParagraph(titleEl);
			} else {
				titleEl.setText(item.title);
			}

			if (showPreview) {
				const preview = await source.getPreview(item, this.items);
				if (preview) {
					if (source.renderMarkdown) {
						await MarkdownRenderer.render(app, preview, bodyEl, source.sourcePath, component);
					} else {
						bodyEl.setText(preview);
					}
					frag.appendChild(bodyEl);
				}
			}
		} catch (err) {
			console.error("Outline Rail: failed to render preview", err);
		}

		if (seq !== this.renderSeq || !this.alive) {
			component.unload();
			return;
		}

		this.cardComponent?.unload();
		this.cardComponent = component;
		this.cardEl.empty();
		while (frag.firstChild) this.cardEl.appendChild(frag.firstChild);
		this.positionCard(i);
		this.cardEl.addClass("is-visible");
	}

	private positionCard(i: number) {
		const row = this.rows[i];
		if (!row) return;
		const host = this.source.host;
		const hostRect = host.getBoundingClientRect();
		const rowRect = row.getBoundingClientRect();
		const railRect = this.railEl.getBoundingClientRect();
		const card = this.cardEl;

		const gap = 6;
		if (this.plugin.settings.side === "left") {
			card.style.left = `${railRect.right - hostRect.left + gap}px`;
			card.style.right = "";
		} else {
			card.style.right = `${hostRect.right - railRect.left + gap}px`;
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
