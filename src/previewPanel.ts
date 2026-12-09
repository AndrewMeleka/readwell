import * as vscode from 'vscode';
import * as path from 'path';
import { DocKind, docKindOf, escapeHtml, renderDoc } from './render';

export const PREVIEW_VIEW_TYPE = 'readwell.preview';

type WebviewMessage =
  | { type: 'openSource' }
  | { type: 'link'; href: string };

/** One webview preview per document. */
export class PreviewPanel {
  private static readonly panels = new Map<string, PreviewPanel>();
  private static _active: PreviewPanel | undefined;
  private static readonly activeChanged = new vscode.EventEmitter<vscode.Uri | undefined>();
  /** Fires when the focused Readwell preview changes (undefined when none is focused). */
  static readonly onDidChangeActive = PreviewPanel.activeChanged.event;

  private static get active(): PreviewPanel | undefined {
    return PreviewPanel._active;
  }

  private static set active(value: PreviewPanel | undefined) {
    if (value !== PreviewPanel._active) {
      PreviewPanel._active = value;
      PreviewPanel.activeChanged.fire(value?.uri);
    }
  }

  private readonly disposables: vscode.Disposable[] = [];
  private updateTimer: NodeJS.Timeout | undefined;
  private readonly kind: DocKind;

  /** Open (or reveal) the Readwell preview for `uri`. */
  static async show(extensionUri: vscode.Uri, uri: vscode.Uri, fragment?: string): Promise<void> {
    const existing = PreviewPanel.panels.get(uri.toString());
    if (existing) {
      existing.panel.reveal();
      if (fragment) {
        existing.panel.webview.postMessage({ type: 'scrollTo', id: fragment });
      }
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      PREVIEW_VIEW_TYPE,
      path.posix.basename(uri.path),
      vscode.ViewColumn.Active,
      PreviewPanel.webviewOptions(extensionUri, uri),
    );
    const preview = new PreviewPanel(panel, extensionUri, uri);
    await preview.render(fragment);
  }

  /** Re-create a preview after a window reload. */
  static async revive(panel: vscode.WebviewPanel, extensionUri: vscode.Uri, state: unknown): Promise<void> {
    const uriString = (state as { uri?: string } | undefined)?.uri;
    if (!uriString) {
      panel.dispose();
      return;
    }
    const uri = vscode.Uri.parse(uriString);
    panel.webview.options = PreviewPanel.webviewOptions(extensionUri, uri);
    const preview = new PreviewPanel(panel, extensionUri, uri);
    await preview.render();
  }

  static get activeUri(): vscode.Uri | undefined {
    return PreviewPanel.active?.uri;
  }

  /** Called by the file watcher / document change listener. */
  static notifyChanged(uri: vscode.Uri): void {
    PreviewPanel.panels.get(uri.toString())?.scheduleUpdate();
  }

  static notifyDeleted(uri: vscode.Uri): void {
    PreviewPanel.panels.get(uri.toString())?.panel.dispose();
  }

  static disposeAll(): void {
    for (const p of [...PreviewPanel.panels.values()]) {
      p.panel.dispose();
    }
  }

  private static webviewOptions(extensionUri: vscode.Uri, uri: vscode.Uri): vscode.WebviewPanelOptions & vscode.WebviewOptions {
    const roots = [vscode.Uri.joinPath(extensionUri, 'media'), vscode.Uri.joinPath(uri, '..')];
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      roots.push(folder.uri);
    }
    return {
      enableScripts: true,
      // The CSV table has its own filter on Ctrl+F; VS Code's find widget would take that key first.
      enableFindWidget: docKindOf(uri.path) !== 'csv',
      retainContextWhenHidden: true,
      localResourceRoots: roots,
    };
  }

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    private readonly extensionUri: vscode.Uri,
    readonly uri: vscode.Uri,
  ) {
    this.kind = docKindOf(uri.path) ?? 'markdown';
    PreviewPanel.panels.set(uri.toString(), this);
    PreviewPanel.active = this;

    const media = vscode.Uri.joinPath(extensionUri, 'media');
    const icon = this.kind;
    panel.iconPath = {
      light: vscode.Uri.joinPath(media, `${icon}-light.svg`),
      dark: vscode.Uri.joinPath(media, `${icon}-dark.svg`),
    };

    panel.onDidDispose(() => this.dispose(), null, this.disposables);
    panel.onDidChangeViewState(
      (e) => {
        if (e.webviewPanel.active) {
          PreviewPanel.active = this;
        } else if (PreviewPanel.active === this) {
          PreviewPanel.active = undefined;
        }
      },
      null,
      this.disposables,
    );
    panel.webview.onDidReceiveMessage((m: WebviewMessage) => this.onMessage(m), null, this.disposables);
  }

  private async onMessage(message: WebviewMessage): Promise<void> {
    switch (message.type) {
      case 'openSource':
        await openSource(this.uri, this.panel.viewColumn);
        break;
      case 'link':
        await this.openLink(message.href);
        break;
    }
  }

  private async openLink(href: string): Promise<void> {
    // External links (http, https, mailto, vscode:, ...)
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.toLowerCase().startsWith('file:')) {
      await vscode.env.openExternal(vscode.Uri.parse(href));
      return;
    }
    const hashIndex = href.indexOf('#');
    const pathPart = hashIndex >= 0 ? href.slice(0, hashIndex) : href;
    const fragment = hashIndex >= 0 ? decodeURIComponent(href.slice(hashIndex + 1)) : undefined;

    let target: vscode.Uri;
    if (pathPart.toLowerCase().startsWith('file:')) {
      target = vscode.Uri.parse(pathPart);
    } else {
      const decoded = decodeURIComponent(pathPart);
      if (decoded.startsWith('/')) {
        const folder = vscode.workspace.getWorkspaceFolder(this.uri)?.uri ?? vscode.Uri.joinPath(this.uri, '..');
        target = vscode.Uri.joinPath(folder, decoded);
      } else {
        target = vscode.Uri.joinPath(this.uri, '..', decoded);
      }
    }

    if (docKindOf(target.path)) {
      await PreviewPanel.show(this.extensionUri, target, fragment);
    } else {
      await vscode.commands.executeCommand('vscode.open', target);
    }
  }

  private scheduleUpdate(): void {
    clearTimeout(this.updateTimer);
    this.updateTimer = setTimeout(() => this.update(), 150);
  }

  private async readText(): Promise<string> {
    const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === this.uri.toString());
    if (open) {
      return open.getText();
    }
    const bytes = await vscode.workspace.fs.readFile(this.uri);
    return new TextDecoder('utf-8').decode(bytes);
  }

  private async renderBody(): Promise<string> {
    if (this.kind === 'pdf') {
      // pdf.js (media/pdf-viewer.js) loads and draws the file itself.
      return '<div id="ds-pdf" class="ds-pdf"></div>';
    }
    if (this.kind === 'csv') {
      // media/csv-viewer.js parses and draws the table; the raw text is embedded as JSON.
      let text: string;
      try {
        text = await this.readText();
      } catch (err) {
        return `<div class="ds-error">Could not read file: ${escapeHtml(String(err))}</div>`;
      }
      const json = JSON.stringify({ text, tsv: this.uri.path.toLowerCase().endsWith('.tsv') }).replace(/</g, '\\u003c');
      return `<script type="application/json" id="ds-csv-data">${json}</script>`;
    }
    try {
      return renderDoc(this.kind, await this.readText());
    } catch (err) {
      return `<div class="ds-error">Could not read file: ${escapeHtml(String(err))}</div>`;
    }
  }

  /** Incremental update: swap the content without reloading the page (keeps scroll position). */
  private async update(): Promise<void> {
    if (this.kind === 'pdf') {
      await this.panel.webview.postMessage({ type: 'reloadPdf' });
      return;
    }
    if (this.kind === 'csv') {
      try {
        await this.panel.webview.postMessage({ type: 'csvData', text: await this.readText() });
      } catch {
        // file vanished; the delete handler closes the panel
      }
      return;
    }
    const html = await this.renderBody();
    await this.panel.webview.postMessage({ type: 'update', html });
  }

  /** Full render of the webview document. */
  private async render(fragment?: string): Promise<void> {
    const webview = this.panel.webview;
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    const nonce = makeNonce();
    const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(media, 'preview.css'));
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(media, 'preview.js'));
    const mermaidUri = webview.asWebviewUri(vscode.Uri.joinPath(media, 'vendor', 'mermaid.min.js'));
    const baseUri = webview.asWebviewUri(vscode.Uri.joinPath(this.uri, '..'));
    const relPath = vscode.workspace.asRelativePath(this.uri, (vscode.workspace.workspaceFolders?.length ?? 0) > 1);
    const name = path.posix.basename(this.uri.path);
    const body = await this.renderBody();
    const isPdf = this.kind === 'pdf';
    const pdfLib = webview.asWebviewUri(vscode.Uri.joinPath(media, 'vendor', 'pdfjs'));

    const csp = [
      `default-src 'none'`,
      `img-src ${webview.cspSource} https: data: blob:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `font-src ${webview.cspSource} data: blob:`,
      // pdf.js: ES modules from the extension, WebAssembly image decoders, a blob: worker, and fetch of the file.
      isPdf ? `script-src 'nonce-${nonce}' ${webview.cspSource} 'wasm-unsafe-eval'` : `script-src 'nonce-${nonce}'`,
      ...(isPdf ? [`worker-src blob:`, `connect-src ${webview.cspSource}`] : []),
    ].join('; ');

    const scripts = this.kind === 'csv'
      ? `<script nonce="${nonce}" src="${scriptUri}"></script>
  <script nonce="${nonce}" src="${webview.asWebviewUri(vscode.Uri.joinPath(media, 'csv-viewer.js'))}"></script>`
      : isPdf
      ? `<script nonce="${nonce}" src="${scriptUri}"></script>
  <script nonce="${nonce}" type="module" src="${webview.asWebviewUri(vscode.Uri.joinPath(media, 'pdf-viewer.js'))}"></script>`
      : `<script nonce="${nonce}" src="${mermaidUri}"></script>
  <script nonce="${nonce}" src="${scriptUri}"></script>`;
    const pdfCss = isPdf ? `<link rel="stylesheet" href="${pdfLib}/text_layer.css">\n  ` : '';

    webview.html = /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <base href="${baseUri}/">
  ${pdfCss}<link rel="stylesheet" href="${cssUri}">
  <title>${escapeHtml(name)}</title>
</head>
<body class="ds-kind-${this.kind}" data-uri="${escapeHtml(this.uri.toString())}" data-fragment="${escapeHtml(fragment ?? '')}"${
      isPdf ? ` data-pdf-src="${webview.asWebviewUri(this.uri)}" data-pdf-lib="${pdfLib}"` : ''
    }>
  <header class="ds-toolbar">
    <div class="ds-heading">
      <span class="ds-name">${escapeHtml(name)}</span>
      <span class="ds-path" title="${escapeHtml(relPath)}">${escapeHtml(relPath)}</span>
    </div>
    <div class="ds-actions">
      ${isPdf
        ? '<button id="ds-open-source" class="ds-btn" title="Show the file in the Explorer">Reveal in Explorer</button>'
        : '<button id="ds-open-source" class="ds-btn" title="Open the original file">Open Source</button>'}
    </div>
  </header>
  <main id="ds-content" class="ds-content">${body}</main>
  ${scripts}
</body>
</html>`;
  }

  private dispose(): void {
    clearTimeout(this.updateTimer);
    PreviewPanel.panels.delete(this.uri.toString());
    if (PreviewPanel.active === this) {
      PreviewPanel.active = undefined;
    }
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}

export async function openSource(uri: vscode.Uri, previewColumn?: vscode.ViewColumn): Promise<void> {
  if (docKindOf(uri.path) === 'pdf') {
    // A PDF has no text source to open: show it in the Explorer instead.
    await vscode.commands.executeCommand('revealInExplorer', uri);
    return;
  }
  const beside = vscode.workspace.getConfiguration('readwell').get<boolean>('openSourceBeside', false);
  await vscode.window.showTextDocument(uri, {
    viewColumn: beside ? vscode.ViewColumn.Beside : previewColumn ?? vscode.ViewColumn.Active,
    preview: false,
  });
}

export function makeNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < 32; i++) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}
