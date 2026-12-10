import { App, PluginSettingTab, Setting } from "obsidian";
import type OutlineRailPlugin from "./main";

export type RailSide = "left" | "right";

export interface OutlineRailSettings {
	enabled: boolean;
	side: RailSide;
	/** Which heading levels (index 0 = H1) are shown. */
	levels: boolean[];
	showPreview: boolean;
	previewLines: number;
	previewWidth: number;
	magnify: boolean;
	headerBreadcrumbs: boolean;
	showBreadcrumbs: boolean;
	markdown: boolean;
	pdf: boolean;
	minHeadings: number;
	/** Set once the sidebar outline tab has been added on first run. */
	outlineTabAdded: boolean;
}

export const DEFAULT_SETTINGS: OutlineRailSettings = {
	enabled: true,
	side: "left",
	levels: [true, true, true, true, true, true],
	showPreview: true,
	previewLines: 3,
	previewWidth: 340,
	magnify: true,
	headerBreadcrumbs: true,
	showBreadcrumbs: false,
	markdown: true,
	pdf: true,
	minHeadings: 1,
	outlineTabAdded: false,
};

export class OutlineRailSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: OutlineRailPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		const s = this.plugin.settings;
		containerEl.empty();

		const save = async () => {
			await this.plugin.saveSettings();
		};

		new Setting(containerEl)
			.setName("Show outline rail")
			.addToggle((t) =>
				t.setValue(s.enabled).onChange(async (v) => {
					s.enabled = v;
					await save();
				}),
			);

		new Setting(containerEl)
			.setName("Side")
			.setDesc("Which edge of the view the rail sits on.")
			.addDropdown((d) =>
				d
					.addOption("left", "Left")
					.addOption("right", "Right")
					.setValue(s.side)
					.onChange(async (v) => {
						s.side = v as RailSide;
						await save();
					}),
			);

		new Setting(containerEl)
			.setName("Magnify ticks near the cursor")
			.setDesc("Ticks grow as the pointer moves along the rail.")
			.addToggle((t) =>
				t.setValue(s.magnify).onChange(async (v) => {
					s.magnify = v;
					await save();
				}),
			);

		new Setting(containerEl)
			.setName("Current heading in the title bar")
			.setDesc("Append the headings you're reading under to the note title, e.g. Notes / Chapter 6 / Section. Click one to jump to it.")
			.addToggle((t) =>
				t.setValue(s.headerBreadcrumbs).onChange(async (v) => {
					s.headerBreadcrumbs = v;
					await save();
				}),
			);

		new Setting(containerEl).setName("Documents").setHeading();

		new Setting(containerEl).setName("Markdown notes").addToggle((t) =>
			t.setValue(s.markdown).onChange(async (v) => {
				s.markdown = v;
				await save();
			}),
		);

		new Setting(containerEl)
			.setName("PDFs")
			.setDesc("Uses the PDF's built-in outline (bookmarks).")
			.addToggle((t) =>
				t.setValue(s.pdf).onChange(async (v) => {
					s.pdf = v;
					await save();
				}),
			);

		new Setting(containerEl)
			.setName("Minimum headings")
			.setDesc("Hide the rail when a document has fewer headings than this.")
			.addSlider((sl) =>
				sl
					.setLimits(1, 10, 1)
					.setDynamicTooltip()
					.setValue(s.minHeadings)
					.onChange(async (v) => {
						s.minHeadings = v;
						await save();
					}),
			);

		new Setting(containerEl).setName("Heading levels").setHeading();

		for (let i = 0; i < 6; i++) {
			new Setting(containerEl).setName(`H${i + 1}`).addToggle((t) =>
				t.setValue(s.levels[i] ?? true).onChange(async (v) => {
					s.levels[i] = v;
					await save();
				}),
			);
		}

		new Setting(containerEl).setName("Preview card").setHeading();

		new Setting(containerEl)
			.setName("Show section preview")
			.setDesc("Show the text under the hovered heading.")
			.addToggle((t) =>
				t.setValue(s.showPreview).onChange(async (v) => {
					s.showPreview = v;
					await save();
				}),
			);

		new Setting(containerEl)
			.setName("Preview width")
			.setDesc("Width of the hover card, in pixels.")
			.addSlider((sl) =>
				sl
					.setLimits(200, 720, 20)
					.setDynamicTooltip()
					.setValue(s.previewWidth)
					.onChange(async (v) => {
						s.previewWidth = v;
						await save();
					}),
			);

		new Setting(containerEl).setName("Preview lines").addSlider((sl) =>
			sl
				.setLimits(1, 10, 1)
				.setDynamicTooltip()
				.setValue(s.previewLines)
				.onChange(async (v) => {
					s.previewLines = v;
					await save();
				}),
		);

		new Setting(containerEl)
			.setName("Show breadcrumbs")
			.setDesc("Show the parent headings above the title.")
			.addToggle((t) =>
				t.setValue(s.showBreadcrumbs).onChange(async (v) => {
					s.showBreadcrumbs = v;
					await save();
				}),
			);
	}
}
