import * as vscode from 'vscode';
import * as path from 'path';
import { DOC_GLOB, DocKind, docKindOf } from './render';

/** One doc as sent to the list webview. */
export interface DocEntry {
  uri: string;
  name: string;
  /** Folder relative to the workspace ('' for the root). */
  dir: string;
  relPath: string;
  kind: DocKind;
  /** [start, end) ranges of `name` that match the query. */
  highlights?: [number, number][];
  /** The matching line, for content-only matches. */
  snippet?: string;
}

export interface SearchResult {
  total: number;
  query: string;
  entries: DocEntry[];
}

interface Content {
  raw: string;
  lower: string;
}

const MAX_SNIPPET = 80;

/** All Markdown / Mermaid files of the workspace, with name/path/content search. */
export class DocIndex {
  private readonly changed = new vscode.EventEmitter<void>();
  /** Fires when the file list or a file's content changed. */
  readonly onDidChange = this.changed.event;

  private entries: DocEntry[] | undefined;
  private loading: Promise<DocEntry[]> | undefined;
  private refreshTimer: NodeJS.Timeout | undefined;
  private readonly contentCache = new Map<string, Content>();

  refresh(): void {
    this.entries = undefined;
    this.loading = undefined;
    this.changed.fire();
  }

  /** Debounced refresh used for bursts of file-system events. */
  scheduleRefresh(): void {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => this.refresh(), 300);
  }

  invalidateContent(uri: vscode.Uri): void {
    this.contentCache.delete(uri.toString());
    this.changed.fire();
  }

  async search(query: string): Promise<SearchResult> {
    const all = await this.all();
    const q = query.trim();
    if (!q) {
      return { total: all.length, query: q, entries: all };
    }
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    const pathMatches: DocEntry[] = [];
    const contentMatches: DocEntry[] = [];

    await Promise.all(
      all.map(async (entry, index) => {
        const rel = entry.relPath.toLowerCase();
        const missing = terms.filter((t) => !rel.includes(t));
        if (missing.length === 0) {
          pathMatches[index] = { ...entry, highlights: highlights(entry.name, terms) };
          return;
        }
        if (entry.kind === 'pdf') {
          return; // binary: searched by name/path only
        }
        const text = await this.content(vscode.Uri.parse(entry.uri));
        if (missing.every((t) => text.lower.includes(t))) {
          contentMatches[index] = { ...entry, highlights: highlights(entry.name, terms), snippet: snippet(text, missing[0]) };
        }
      }),
    );
    return { total: all.length, query: q, entries: [...pathMatches, ...contentMatches].filter(Boolean) };
  }

  private async all(): Promise<DocEntry[]> {
    if (this.entries) {
      return this.entries;
    }
    const loading = (this.loading ??= this.scan());
    const entries = await loading;
    if (this.loading === loading) {
      // Only cache if no refresh happened while scanning.
      this.entries = entries;
    }
    return entries;
  }

  private async content(uri: vscode.Uri): Promise<Content> {
    const key = uri.toString();
    const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === key);
    if (open?.isDirty) {
      const raw = open.getText();
      return { raw, lower: raw.toLowerCase() };
    }
    let text = this.contentCache.get(key);
    if (text === undefined) {
      let raw = '';
      try {
        raw = new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));
      } catch {
        // unreadable: treat as empty
      }
      text = { raw, lower: raw.toLowerCase() };
      this.contentCache.set(key, text);
    }
    return text;
  }

  private async scan(): Promise<DocEntry[]> {
    if (!vscode.workspace.workspaceFolders?.length) {
      return [];
    }
    const excludes = vscode.workspace.getConfiguration('readwell').get<string[]>('exclude', []);
    const excludeGlob = excludes.length ? `{${excludes.join(',')}}` : null;
    const uris = await vscode.workspace.findFiles(DOC_GLOB, excludeGlob, 10000);
    const multiRoot = (vscode.workspace.workspaceFolders?.length ?? 0) > 1;

    const entries: DocEntry[] = uris.map((uri) => {
      const relPath = vscode.workspace.asRelativePath(uri, multiRoot);
      const dir = path.posix.dirname(relPath);
      return {
        uri: uri.toString(),
        name: path.posix.basename(uri.path),
        dir: dir === '.' ? '' : dir,
        relPath,
        kind: docKindOf(uri.path) ?? 'markdown',
      };
    });

    entries.sort((a, b) => {
      const byName = a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
      return byName !== 0 ? byName : a.dir.localeCompare(b.dir);
    });
    return entries;
  }

  dispose(): void {
    clearTimeout(this.refreshTimer);
    this.changed.dispose();
  }
}

function highlights(name: string, terms: string[]): [number, number][] {
  const lower = name.toLowerCase();
  const out: [number, number][] = [];
  for (const term of terms) {
    const i = lower.indexOf(term);
    if (i >= 0) {
      out.push([i, i + term.length]);
    }
  }
  return out;
}

/** The (trimmed) line containing `term`, shortened around the match. */
function snippet({ raw, lower }: Content, term: string): string {
  // Search the lower-cased copy, slice the original (lengths match for practically all text).
  const text = lower.length === raw.length ? raw : lower;
  const i = lower.indexOf(term);
  if (i < 0) {
    return '';
  }
  const lineStart = text.lastIndexOf('\n', i) + 1;
  const lineEndRaw = text.indexOf('\n', i);
  const lineEnd = lineEndRaw < 0 ? text.length : lineEndRaw;
  let start = lineStart;
  let end = lineEnd;
  if (end - start > MAX_SNIPPET) {
    start = Math.max(lineStart, i - 20);
    end = Math.min(lineEnd, start + MAX_SNIPPET);
  }
  return text.slice(start, end).replace(/\s+/g, ' ').trim();
}
