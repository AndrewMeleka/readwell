import * as vscode from 'vscode';
import { DocIndex } from './docIndex';
import { makeNonce } from './previewPanel';

export const DOCS_VIEW_ID = 'docscope.files';

type ListMessage =
  | { type: 'ready' }
  | { type: 'search'; query: string; seq: number }
  | { type: 'open'; uri: string }
  | { type: 'openSource'; uri: string };

/** The DocScope sidebar: a search box plus a flat list of docs, rendered as a webview. */
export class DocsView implements vscode.WebviewViewProvider, vscode.Disposable {
  private view: vscode.WebviewView | undefined;
  private query = '';
  private lastSeq = 0;
  private activeUri: string | undefined;
  private updateTimer: NodeJS.Timeout | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly index: DocIndex,
  ) {
    this.disposables.push(index.onDidChange(() => this.scheduleUpdate()));
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage((m: ListMessage) => this.onMessage(m), null, this.disposables);
    view.onDidChangeVisibility(() => view.visible && this.scheduleUpdate(), null, this.disposables);
    view.onDidDispose(() => (this.view = undefined), null, this.disposables);
  }

  /** Focus the search box (opening the view if needed). */
  async focusSearch(): Promise<void> {
    await vscode.commands.executeCommand(`${DOCS_VIEW_ID}.focus`);
    this.view?.webview.postMessage({ type: 'focusSearch' });
  }

  clearSearch(): void {
    this.view?.webview.postMessage({ type: 'setQuery', query: '' });
  }

  /** Highlight the doc currently shown in the active editor / preview. */
  setActive(uri: vscode.Uri | undefined): void {
    this.activeUri = uri?.toString();
    this.view?.webview.postMessage({ type: 'active', uri: this.activeUri });
  }

  private scheduleUpdate(): void {
    clearTimeout(this.updateTimer);
    this.updateTimer = setTimeout(() => this.sendResults(this.lastSeq), 100);
  }

  private async sendResults(seq: number): Promise<void> {
    if (!this.view) {
      return;
    }
    const query = this.query;
    const result = await this.index.search(query);
    if (query !== this.query) {
      return; // a newer search superseded this one
    }
    this.view.webview.postMessage({ type: 'results', seq, ...result, active: this.activeUri });
    vscode.commands.executeCommand('setContext', 'docscope.searching', query.length > 0);
    this.view.description = query ? `${result.entries.length} of ${result.total}` : result.total ? `${result.total} docs` : undefined;
  }

  private async onMessage(message: ListMessage): Promise<void> {
    switch (message.type) {
      case 'ready':
        await this.sendResults(this.lastSeq);
        break;
      case 'search':
        this.query = message.query.trim();
        this.lastSeq = message.seq;
        await this.sendResults(message.seq);
        break;
      case 'open':
        await vscode.commands.executeCommand('docscope.openPreview', vscode.Uri.parse(message.uri));
        break;
      case 'openSource':
        await vscode.commands.executeCommand('docscope.openSource', vscode.Uri.parse(message.uri));
        break;
    }
  }

  private html(webview: vscode.Webview): string {
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    const nonce = makeNonce();
    const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'list.css'));
    const js = webview.asWebviewUri(vscode.Uri.joinPath(media, 'list.js'));
    const csp = [`default-src 'none'`, `style-src ${webview.cspSource}`, `img-src ${webview.cspSource} data:`, `script-src 'nonce-${nonce}'`].join('; ');
    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${css}">
</head>
<body data-vscode-context='{"preventDefaultContextMenuItems": true}'>
  <div class="search">
    <input id="q" type="text" placeholder="Search docs" spellcheck="false" aria-label="Search docs">
    <button id="clear" class="clear" title="Clear search" aria-label="Clear search" hidden>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>
    </button>
  </div>
  <div id="status" class="status" hidden></div>
  <ul id="list" class="list" role="listbox" tabindex="0" aria-label="Docs"></ul>
  <script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
  }

  dispose(): void {
    clearTimeout(this.updateTimer);
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
