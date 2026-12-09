# Readwell

Read your project's docs the way they're meant to be read. Readwell adds one searchable sidebar listing every Markdown, Mermaid, PDF and CSV file in your workspace, and opens each one as a rendered preview instead of raw text.

![Readwell: search the docs sidebar, then preview Markdown, a Mermaid diagram, a PDF and a CSV table](images/demo.gif)

## Install

Search for **Readwell** in the Extensions view (<kbd>Ctrl+Shift+X</kbd>), or run:

```sh
code --install-extension AndrewNageh.readwell
```

## Features

- **Readwell icon in the Activity Bar** — opens a flat list of every Markdown (`.md`, `.markdown`) Mermaid (`.mermaid`, `.mmd`), PDF and CSV/TSV file in the workspace. No nested tree: each file shows its name with its folder as a small chip; the doc you have open is highlighted.
- **Search** — a search box at the top of the list filters as you type (<kbd>Ctrl+F</kbd> inside the list focuses it). It matches file names, paths and file contents; every word must match. Name/path matches come first; content matches show the matching line. <kbd>Esc</kbd> clears it. Use <kbd>↑</kbd>/<kbd>↓</kbd> and <kbd>Enter</kbd> to open; <kbd>Ctrl+Enter</kbd> opens the source.
- **Preview by default** — clicking a file in Readwell opens a rendered preview, not the raw text.
  - Markdown is rendered with GitHub-style headings, tables and code blocks; ` ```mermaid ` fences are drawn as diagrams.
  - Mermaid files open on an **infinite board** (like Excalidraw): drag or scroll to pan, <kbd>Ctrl</kbd>+scroll or pinch to zoom at the cursor, double-click to zoom in (<kbd>Shift</kbd>: out). Keys: <kbd>+</kbd>/<kbd>-</kbd> zoom, <kbd>0</kbd> = 100%, <kbd>1</kbd>/<kbd>F</kbd> = fit, arrows pan. The view is kept while the file is edited.
  - Diagrams inside Markdown get an expand button (or double-click them) that opens the same board full-screen; <kbd>Esc</kbd> closes it.
  - PDFs are rendered with pdf.js: pages load lazily as you scroll, text is selectable, and there are zoom / fit-width controls with a page counter (<kbd>Ctrl</kbd>+scroll or pinch zooms; <kbd>PgUp</kbd>/<kbd>PgDn</kbd>, <kbd>Space</kbd>, arrows and <kbd>Home</kbd>/<kbd>End</kbd> scroll). For PDFs the toolbar button is **Reveal in Explorer**. PDFs are searched by name/path only.
  - CSV / TSV files are shown as a table: delimiter auto-detected (`,` `;` tab `|`), quoted fields and multi-line values supported, sticky header and row numbers, click a header to sort (numbers sort numerically), filter box (<kbd>Ctrl+F</kbd>), drag a header edge to resize a column (double-click it to auto-fit). Only visible rows are drawn, so large files stay fast.
  - The preview follows your VS Code theme and updates live as the file changes, even before you save.
  - Relative links to other docs open in Readwell; anchors and external links work too.
- **Open Source** — a button in the preview toolbar (and a `$(go-to-file)` icon in the editor title bar) opens the original file. From a source file, the `$(open-preview)` title-bar icon brings you back to the preview.
- Right-click a file for Open Preview, Open Source, Reveal in Explorer and Copy Relative Path.

Opening a file from the normal Explorer is unchanged: it still opens the text editor.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `readwell.exclude` | `node_modules`, `.git`, `dist`, `out`, `build`, `.venv`, … | Glob patterns Readwell does not list. |
| `readwell.openSourceBeside` | `false` | Open the original file beside the preview instead of in the same group. |

## Development

```sh
npm install
npm run build        # bundle to dist/, copy mermaid to media/vendor/
npm run watch        # rebuild on change
npm run package      # typecheck + production build + readwell-<version>.vsix
code --install-extension readwell-0.2.0.vsix
```

Press <kbd>F5</kbd> in VS Code with this folder open to run an Extension Development Host.
