# Outline Rail

A minimap-style outline for Obsidian. Every heading in the open note or PDF becomes a small tick on the edge of the view. Hover a tick to preview that section; click it to jump there.

![Outline Rail hover card](docs/screenshot.png)

## Features

- **Ticks for H1–H6.** Ticks hug the edge of the view, and their length shows nesting (deeper headings are shorter), worked out from the headings actually shown, so a jump from H1 to H3 doesn't leave a gap. The tick for the section you're reading is longer and darker, and it follows you as you scroll. Ticks near the pointer grow, dock-style, as you move along the rail.
- **Hover card.** Shows the heading and the first lines of its section, both rendered as Markdown (bold, code, links, lists, code blocks). A heading with no text of its own lists its sub-headings instead. Breadcrumbs for parent headings are optional. Cards are pre-rendered outward from the pointer, so moving along the rail swaps them in instantly.
- **Current heading in the title bar.** The view header shows where you are, e.g. `Coursework / STAT231 / Course Notes / Chapter 6 / Tests / Chi-squared`, and updates as you scroll. Click a heading in the trail to jump to it.
- **Outline tab in the sidebar.** A collapsible tree of the current note's or PDF's headings, with the same buttons as Obsidian's Outline: search filter, follow current heading, and collapse/expand all. Headings are rendered as Markdown (bold, code, math, links, tags), the section you're reading is highlighted as you scroll, and clicking a heading jumps there. Ctrl/Cmd-hover a heading for a page preview. The tab is added to the right sidebar on first run; reopen it with *Show outline in sidebar*.
- **Notes and PDFs.** Works in editing, Live Preview and reading mode. PDFs use their built-in outline (bookmarks), and the preview shows the page text that follows the heading.
- **Left or right.** Choose a side in settings or with the command *Move outline rail to the other side*.
- Settings for which heading levels to show, preview width and length, magnification, and the minimum number of headings before the rail appears.

## Install with BRAT

1. Install and enable [BRAT](https://github.com/TfTHacker/obsidian42-brat) from Community plugins.
2. Run **BRAT: Add a beta plugin for testing** from the command palette.
3. Paste `https://github.com/enocla/obsidian-outline-rail` and confirm.
4. Enable **Outline Rail** under Settings → Community plugins.

## Manual install

Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/enocla/obsidian-outline-rail/releases/latest) into `<vault>/.obsidian/plugins/outline-rail/`, then enable the plugin.

## Development

```sh
npm install
npm run dev     # watch build
npm run build   # type-check + production build
```

To release, bump the version with `npm version patch` (this updates `manifest.json` and `versions.json`), then push the tag with `git push --follow-tags`. The workflow attaches the build to a GitHub release, which is where BRAT picks it up.

## Notes

PDF support relies on Obsidian's internal pdf.js viewer, which isn't public API. If an Obsidian update changes it, the PDF rail may stop appearing, but Markdown notes are unaffected.
