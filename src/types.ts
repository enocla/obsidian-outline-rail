import type { Component } from "obsidian";

/** A single heading as reported by a source (Markdown file or PDF outline). */
export interface OutlineItem {
	/** Heading level, 1–6. */
	level: number;
	/** Raw heading text (Markdown for notes, plain text for PDFs). */
	title: string;
	/** Source-specific payload (line number, PDF destination, …). */
	data: unknown;
}

/** An item after filtering, with its position in the visible hierarchy. */
export interface RailItem extends OutlineItem {
	/** Depth in the nesting tree of the visible headings (0 = top). */
	depth: number;
	/** Index of the parent item in the visible list, or -1. */
	parent: number;
}

export interface OutlineSource {
	/** Element the rail is mounted in. */
	readonly host: HTMLElement;
	/** Element whose (captured) scroll events should update the active heading. */
	readonly scrollRoot: HTMLElement;
	/** Path used to resolve links when rendering Markdown. */
	readonly sourcePath: string;
	readonly renderMarkdown: boolean;

	getItems(): Promise<OutlineItem[]>;
	/** Index into `items` of the heading the reader is currently in, or -1. */
	getActiveIndex(items: RailItem[]): number;
	navigate(item: RailItem): void;
	/** Preview body for a heading as Markdown (notes) or plain text (PDFs). */
	getPreview(item: RailItem, items: RailItem[]): Promise<string>;
	/** True when the underlying document changed in a way the source can't signal. */
	isStale?(): boolean;
	/** Hook for sources that need their own lifecycle (event listeners, etc). */
	attach?(owner: Component, onChange: () => void): void;
}
