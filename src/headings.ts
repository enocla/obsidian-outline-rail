import { App, Component, MarkdownRenderer } from "obsidian";
import type { OutlineItem, OutlineSource, RailItem } from "./types";

/**
 * Keep the enabled heading levels and work out nesting from the headings
 * actually shown, so skipped levels (H1 → H3) or hidden levels don't leave
 * gaps in the hierarchy.
 */
export function buildItems(raw: OutlineItem[], levels: boolean[]): RailItem[] {
	const visible = raw.filter((it) => levels[it.level - 1] ?? true);
	const stack: number[] = [];
	return visible.map((it, i) => {
		while (stack.length && visible[stack[stack.length - 1]].level >= it.level) stack.pop();
		const item: RailItem = { ...it, depth: stack.length, parent: stack.length ? stack[stack.length - 1] : -1 };
		stack.push(i);
		return item;
	});
}

/** Identity of a list of items, for skipping redraws when nothing changed. */
export function signatureOf(items: RailItem[]): string {
	return items.map((it) => `${it.depth}:${it.title}`).join("\n");
}

/** Render a heading's title into `el`: inline Markdown for notes, plain text for PDFs. */
export async function renderHeading(
	app: App,
	source: OutlineSource,
	title: string,
	el: HTMLElement,
	owner: Component,
): Promise<void> {
	if (!source.renderMarkdown) {
		el.setText(title);
		return;
	}
	try {
		await MarkdownRenderer.render(app, escapeBlockSyntax(title), el, source.sourcePath, owner);
		unwrapParagraph(el);
	} catch (err) {
		console.error("Outline Rail: failed to render heading", err);
		el.setText(title);
	}
}

/** Stop a heading like "1. Intro" or "- foo" from rendering as a list. */
export function escapeBlockSyntax(text: string): string {
	return text.replace(/^(\s*)(\d+)([.)])(\s)/, "$1$2\\$3$4").replace(/^(\s*)([-+*>#])(\s|$)/, "$1\\$2$3");
}

export function unwrapParagraph(el: HTMLElement) {
	const only = el.children.length === 1 ? el.firstElementChild : null;
	if (only?.tagName === "P") {
		while (only.firstChild) el.insertBefore(only.firstChild, only);
		only.remove();
	}
}

/** Rough Markdown → text, for breadcrumbs and search. */
export function plainText(md: string): string {
	return md
		.replace(/\[\[([^\]|]+\|)?([^\]]+)\]\]/g, "$2")
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/[*_~=`$]+/g, "")
		.trim();
}
