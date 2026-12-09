# Changelog

## 0.2.2

- Icon is now a document with a magnifier, the same symbol as the Activity Bar icon, in the cream, blush and green palette. The Activity Bar icon is back to its original design.

## 0.2.1

- New icon: a shelf of books in a cream, blush and green palette. The Activity Bar icon matches it.

## 0.2.0

- Renamed from DocScope to **Readwell** and published to the VS Code Marketplace. Settings are now `readwell.exclude` and `readwell.openSourceBeside`; copy over any values you set under the old `docscope.*` names.
- New Marketplace icon and demo.
- PDF preview: <kbd>PgUp</kbd>/<kbd>PgDn</kbd>, <kbd>Space</kbd>, arrow keys and <kbd>Home</kbd>/<kbd>End</kbd> now scroll the document.
- CSV preview: <kbd>Ctrl+F</kbd> now focuses the table filter instead of opening VS Code's find box.

## 0.1.0

- Activity Bar view listing every Markdown, Mermaid, PDF and CSV/TSV file in the workspace as a flat list, with folder chips, an inline search box (names, paths and contents) and keyboard navigation.
- Markdown preview with GitHub-style rendering, heading anchors, relative links between docs and embedded Mermaid diagrams.
- Mermaid files open on a pan/zoom board (drag, scroll, Ctrl+scroll / pinch, fit, keyboard shortcuts); Markdown diagrams can be expanded onto the same board.
- PDF preview powered by pdf.js: lazy page rendering, selectable text, zoom and fit-width, page counter.
- CSV/TSV preview as a virtualised table: delimiter detection, sorting, filtering, resizable columns.
- Open Source button (Reveal in Explorer for PDFs), live updates while editing, previews restored after reload.
