import { App, MarkdownView } from "obsidian";
import type { OutlineItem, OutlineSource, RailItem } from "../types";

interface MdData {
	line: number;
	/** First line of the section body (line after the heading). */
	bodyStart: number;
	/** Line of the next heading (any level), exclusive. */
	bodyEnd: number;
}

const MAX_PREVIEW_LINES = 24;
const MAX_PREVIEW_CHARS = 1500;

export class MarkdownSource implements OutlineSource {
	readonly renderMarkdown = true;

	constructor(
		private app: App,
		private view: MarkdownView,
	) {}

	get host() {
		return this.view.contentEl;
	}

	get scrollRoot() {
		return this.view.contentEl;
	}

	get sourcePath() {
		return this.view.file?.path ?? "";
	}

	async getItems(): Promise<OutlineItem[]> {
		const file = this.view.file;
		if (!file) return [];
		const headings = this.app.metadataCache.getFileCache(file)?.headings ?? [];
		const total = this.view.editor?.lineCount() ?? Number.MAX_SAFE_INTEGER;
		return headings.map((h, i) => {
			const next = headings[i + 1];
			const data: MdData = {
				line: h.position.start.line,
				bodyStart: h.position.end.line + 1,
				bodyEnd: next ? next.position.start.line : total,
			};
			return { level: h.level, title: h.heading, data };
		});
	}

	getActiveIndex(items: RailItem[]): number {
		const top = this.view.currentMode.getScroll();
		if (!Number.isFinite(top)) return -1;
		let active = -1;
		for (let i = 0; i < items.length; i++) {
			if ((items[i].data as MdData).line <= top + 0.5) active = i;
			else break;
		}
		return active;
	}

	navigate(item: RailItem): void {
		const { line } = item.data as MdData;
		this.view.currentMode.applyScroll(line);
	}

	async getPreview(item: RailItem, items: RailItem[]): Promise<string> {
		const { bodyStart, bodyEnd } = item.data as MdData;
		const text = this.view.getViewData();
		const lines = text.split("\n").slice(bodyStart, Math.min(bodyEnd, bodyStart + MAX_PREVIEW_LINES));
		let body = lines.join("\n").trim();
		if (body.length > MAX_PREVIEW_CHARS) body = body.slice(0, MAX_PREVIEW_CHARS) + "…";
		if (body) return body;

		// No body text of its own: summarise the sub-headings instead.
		const idx = items.indexOf(item);
		const children = items.filter((it) => it.parent === idx).map((it) => `- ${it.title}`);
		return children.join("\n");
	}
}
