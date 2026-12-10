import type { Component, ItemView } from "obsidian";
import type { OutlineItem, OutlineSource, RailItem } from "../types";

/*
 * Obsidian's PDF view wraps a (lightly modified) pdf.js viewer. None of this is
 * public API, so every access is defensive.
 *
 *   view.viewer.child.pdfViewer            ObsidianViewer (PDFViewerApplication-like)
 *     .pdfDocument                         PDFDocumentProxy
 *     .pdfViewer                           pdf.js PDFViewer
 *       .currentPageNumber / ._location / .linkService / .eventBus
 */

interface PdfOutlineNode {
	title: string;
	dest: string | unknown[] | null;
	items: PdfOutlineNode[];
}

interface PdfDocument {
	getOutline(): Promise<PdfOutlineNode[] | null>;
	getDestination(name: string): Promise<unknown[] | null>;
	getPageIndex(ref: unknown): Promise<number>;
	getPage(n: number): Promise<{ getTextContent(): Promise<{ items: { str?: string; hasEOL?: boolean }[] }> }>;
}

interface PdfJsViewer {
	pdfDocument?: PdfDocument;
	currentPageNumber?: number;
	_location?: { pageNumber: number; top: number };
	linkService?: { goToDestination?(dest: unknown): unknown };
	eventBus?: { on(name: string, cb: () => void): void; off(name: string, cb: () => void): void };
	scrollPageIntoView?(opts: { pageNumber: number; destArray?: unknown[] }): void;
}

interface PdfData {
	dest: PdfOutlineNode["dest"];
	/** 1-based page number, or 0 when it couldn't be resolved. */
	page: number;
	/** Top of the destination in PDF user space (y grows upwards), if known. */
	top: number | null;
}

const MAX_PDF_LEVEL = 6;
const PREVIEW_CHARS = 600;
const LOAD_TIMEOUT_MS = 15000;
const BUS_EVENTS = ["pagechanging", "updateviewarea"];

export class PdfSource implements OutlineSource {
	readonly renderMarkdown = false;
	private doc: PdfDocument | null = null;
	private pageText = new Map<number, string>();
	private boundBus: PdfJsViewer["eventBus"] | null = null;
	private busHandler: (() => void) | null = null;

	constructor(private view: ItemView) {}

	get host() {
		return this.view.contentEl;
	}

	get scrollRoot() {
		return this.view.contentEl;
	}

	get sourcePath() {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		return ((this.view as any).file?.path as string) ?? "";
	}

	private get app(): { pdfDocument?: PdfDocument; pdfViewer?: PdfJsViewer } | null {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		return (this.view as any).viewer?.child?.pdfViewer ?? null;
	}

	private get viewer(): PdfJsViewer | null {
		return this.app?.pdfViewer ?? null;
	}

	private currentDoc(): PdfDocument | null {
		const app = this.app;
		return app?.pdfDocument ?? app?.pdfViewer?.pdfDocument ?? null;
	}

	isStale(): boolean {
		return this.currentDoc() !== this.doc;
	}

	attach(owner: Component, onChange: () => void): void {
		this.busHandler = onChange;
		owner.register(() => this.unbindBus());
	}

	/**
	 * Listen to pdf.js directly when it exposes its event bus. `updateviewarea`
	 * fires after pdf.js has updated its location, which DOM scroll events
	 * can beat by a frame (a page jump would otherwise read the old position).
	 */
	private bindBus() {
		const bus = this.viewer?.eventBus;
		if (!bus || bus === this.boundBus || !this.busHandler) return;
		this.unbindBus();
		for (const name of BUS_EVENTS) bus.on(name, this.busHandler);
		this.boundBus = bus;
	}

	private unbindBus() {
		const bus = this.boundBus;
		const handler = this.busHandler;
		if (bus && handler) for (const name of BUS_EVENTS) bus.off(name, handler);
		this.boundBus = null;
	}

	private async waitForDoc(): Promise<PdfDocument | null> {
		const start = Date.now();
		while (Date.now() - start < LOAD_TIMEOUT_MS) {
			const doc = this.currentDoc();
			if (doc) return doc;
			await sleep(200);
		}
		return null;
	}

	async getItems(): Promise<OutlineItem[]> {
		const doc = await this.waitForDoc();
		if (doc !== this.doc) this.pageText.clear();
		this.doc = doc;
		if (!doc) return [];
		this.bindBus();

		let outline: PdfOutlineNode[] | null = null;
		try {
			outline = await doc.getOutline();
		} catch {
			return [];
		}
		if (!outline?.length) return [];

		const flat: { node: PdfOutlineNode; level: number }[] = [];
		const walk = (nodes: PdfOutlineNode[], level: number) => {
			for (const node of nodes) {
				flat.push({ node, level: Math.min(level, MAX_PDF_LEVEL) });
				if (node.items?.length) walk(node.items, level + 1);
			}
		};
		walk(outline, 1);

		return Promise.all(
			flat.map(async ({ node, level }) => {
				const data = await this.resolve(doc, node.dest);
				return { level, title: (node.title ?? "").trim() || "Untitled", data };
			}),
		);
	}

	private async resolve(doc: PdfDocument, dest: PdfData["dest"]): Promise<PdfData> {
		const data: PdfData = { dest, page: 0, top: null };
		try {
			const explicit = typeof dest === "string" ? await doc.getDestination(dest) : dest;
			if (!Array.isArray(explicit) || explicit.length === 0) return data;
			const ref = explicit[0];
			if (typeof ref === "number") data.page = ref + 1;
			else if (ref && typeof ref === "object") data.page = (await doc.getPageIndex(ref)) + 1;

			const mode = (explicit[1] as { name?: string } | undefined)?.name;
			const top =
				mode === "XYZ" ? explicit[3] : mode === "FitH" || mode === "FitBH" ? explicit[2] : mode === "FitR" ? explicit[5] : null;
			if (typeof top === "number") data.top = top;
		} catch {
			/* unresolved destination: keep page 0 */
		}
		return data;
	}

	getActiveIndex(items: RailItem[]): number {
		const v = this.viewer;
		if (!v) return -1;
		const loc = v._location;
		const page = loc?.pageNumber ?? v.currentPageNumber ?? 0;
		const viewTop = loc && loc.pageNumber === page ? loc.top : null;

		let active = -1;
		for (let i = 0; i < items.length; i++) {
			const d = items[i].data as PdfData;
			if (!d.page) continue;
			const passed =
				d.page < page ||
				(d.page === page && (d.top === null || viewTop === null || d.top >= viewTop - 10));
			if (passed) active = i;
		}
		return active;
	}

	navigate(item: RailItem): void {
		const d = item.data as PdfData;
		const v = this.viewer;
		if (!v) return;
		try {
			if (d.dest && v.linkService?.goToDestination) {
				void v.linkService.goToDestination(d.dest);
				return;
			}
		} catch {
			/* fall through */
		}
		if (!d.page) return;
		if (v.scrollPageIntoView) v.scrollPageIntoView({ pageNumber: d.page });
		else v.currentPageNumber = d.page;
	}

	private async getPageText(page: number): Promise<string> {
		const cached = this.pageText.get(page);
		if (cached !== undefined) return cached;
		let text = "";
		try {
			const p = await this.doc!.getPage(page);
			const content = await p.getTextContent();
			text = content.items
				.map((it) => (it.str ?? "") + (it.hasEOL ? " " : ""))
				.join("")
				.replace(/\s+/g, " ")
				.trim();
		} catch {
			/* ignore */
		}
		this.pageText.set(page, text);
		return text;
	}

	async getPreview(item: RailItem): Promise<string> {
		const d = item.data as PdfData;
		if (!d.page || !this.doc) return "";
		let text = await this.getPageText(d.page);

		// Start the preview right after the heading if it can be found on the page.
		const needle = item.title.replace(/\s+/g, " ").toLowerCase();
		const at = needle ? text.toLowerCase().indexOf(needle) : -1;
		if (at >= 0) text = text.slice(at + needle.length).trim();

		// Short tail (heading at the bottom of the page): continue onto the next one.
		if (text.length < 120) {
			const next = await this.getPageText(d.page + 1).catch(() => "");
			text = `${text} ${next}`.trim();
		}
		return text.length > PREVIEW_CHARS ? text.slice(0, PREVIEW_CHARS) + "…" : text;
	}
}

function sleep(ms: number) {
	return new Promise((r) => window.setTimeout(r, ms));
}
