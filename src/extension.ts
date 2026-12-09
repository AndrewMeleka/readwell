import * as vscode from 'vscode';
import { DocIndex } from './docIndex';
import { DOCS_VIEW_ID, DocsView } from './docsView';
import { PREVIEW_VIEW_TYPE, PreviewPanel, openSource } from './previewPanel';
import { DOC_GLOB, docKindOf } from './render';

export function activate(context: vscode.ExtensionContext): void {
  const index = new DocIndex();
  const docsView = new DocsView(context.extensionUri, index);

  /** Resolve a command argument (Uri, list context-menu payload, or nothing) to a document Uri. */
  const resolveUri = (arg?: unknown): vscode.Uri | undefined => {
    if (arg instanceof vscode.Uri) {
      return arg;
    }
    const fromMenu = (arg as { uri?: unknown } | undefined)?.uri;
    if (typeof fromMenu === 'string') {
      return vscode.Uri.parse(fromMenu);
    }
    return PreviewPanel.activeUri ?? vscode.window.activeTextEditor?.document.uri;
  };

  // Highlight the doc that is open in the focused preview or text editor.
  const syncActive = () => {
    const uri = PreviewPanel.activeUri ?? vscode.window.activeTextEditor?.document.uri;
    docsView.setActive(uri && docKindOf(uri.path) ? uri : undefined);
  };

  // Keep the list and open previews in sync with the file system.
  const watcher = vscode.workspace.createFileSystemWatcher(DOC_GLOB);
  watcher.onDidCreate(() => index.scheduleRefresh());
  watcher.onDidDelete((uri) => {
    index.invalidateContent(uri);
    index.scheduleRefresh();
    PreviewPanel.notifyDeleted(uri);
  });
  watcher.onDidChange((uri) => {
    index.invalidateContent(uri);
    PreviewPanel.notifyChanged(uri);
  });

  context.subscriptions.push(
    index,
    docsView,
    watcher,
    vscode.window.registerWebviewViewProvider(DOCS_VIEW_ID, docsView, { webviewOptions: { retainContextWhenHidden: true } }),

    PreviewPanel.onDidChangeActive(syncActive),
    vscode.window.onDidChangeActiveTextEditor(syncActive),

    // Live preview while typing in the source file (before it is saved).
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (docKindOf(e.document.uri.path)) {
        PreviewPanel.notifyChanged(e.document.uri);
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => index.refresh()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('docscope.exclude')) {
        index.refresh();
      }
    }),

    vscode.commands.registerCommand('docscope.refresh', () => index.refresh()),
    vscode.commands.registerCommand('docscope.search', () => docsView.focusSearch()),
    vscode.commands.registerCommand('docscope.clearSearch', () => docsView.clearSearch()),

    vscode.commands.registerCommand('docscope.openPreview', async (arg?: unknown) => {
      const uri = resolveUri(arg);
      if (!uri || !docKindOf(uri.path)) {
        vscode.window.showInformationMessage('DocScope: open a Markdown or Mermaid file first.');
        return;
      }
      await PreviewPanel.show(context.extensionUri, uri);
    }),

    vscode.commands.registerCommand('docscope.openSource', async (arg?: unknown) => {
      const uri = resolveUri(arg);
      if (uri) {
        await openSource(uri);
      }
    }),

    vscode.commands.registerCommand('docscope.revealInExplorer', async (arg?: unknown) => {
      const uri = resolveUri(arg);
      if (uri) {
        await vscode.commands.executeCommand('revealInExplorer', uri);
      }
    }),

    vscode.commands.registerCommand('docscope.copyPath', async (arg?: unknown) => {
      const uri = resolveUri(arg);
      if (uri) {
        await vscode.env.clipboard.writeText(vscode.workspace.asRelativePath(uri));
      }
    }),

    vscode.window.registerWebviewPanelSerializer(PREVIEW_VIEW_TYPE, {
      deserializeWebviewPanel: (panel, state) => PreviewPanel.revive(panel, context.extensionUri, state),
    }),

    { dispose: () => PreviewPanel.disposeAll() },
  );
  syncActive();
}

export function deactivate(): void {}
