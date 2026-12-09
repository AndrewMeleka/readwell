import MarkdownIt from 'markdown-it';

export type DocKind = 'markdown' | 'mermaid' | 'pdf' | 'csv';

const MERMAID_EXTS = ['.mermaid', '.mmd'];
const MARKDOWN_EXTS = ['.md', '.markdown'];

export const DOC_GLOB = '**/*.{md,markdown,mermaid,mmd,pdf,csv,tsv}';

export function docKindOf(path: string): DocKind | undefined {
  const lower = path.toLowerCase();
  if (MERMAID_EXTS.some((e) => lower.endsWith(e))) {
    return 'mermaid';
  }
  if (lower.endsWith('.pdf')) {
    return 'pdf';
  }
  if (lower.endsWith('.csv') || lower.endsWith('.tsv')) {
    return 'csv';
  }
  if (MARKDOWN_EXTS.some((e) => lower.endsWith(e))) {
    return 'markdown';
  }
  return undefined;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function slugify(text: string): string {
  return (
    text
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s+/g, '-') || 'section'
  );
}

const md = new MarkdownIt({ html: true, linkify: true, typographer: false });

const defaultFence = md.renderer.rules.fence!;
md.renderer.rules.fence = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  const lang = token.info.trim().split(/\s+/)[0].toLowerCase();
  if (lang === 'mermaid') {
    return `<pre class="mermaid">${escapeHtml(token.content)}</pre>\n`;
  }
  return defaultFence(tokens, idx, options, env, self);
};

// Give headings GitHub-style ids so `#anchor` links work.
md.renderer.rules.heading_open = (tokens, idx, options, env, self) => {
  const inline = tokens[idx + 1];
  const text = (inline?.children ?? [])
    .filter((t) => t.type === 'text' || t.type === 'code_inline')
    .map((t) => t.content)
    .join('');
  const seen: Map<string, number> = ((env as { slugs?: Map<string, number> }).slugs ??= new Map());
  let slug = slugify(text);
  const count = seen.get(slug) ?? 0;
  seen.set(slug, count + 1);
  if (count > 0) {
    slug = `${slug}-${count}`;
  }
  tokens[idx].attrSet('id', slug);
  return self.renderToken(tokens, idx, options);
};

/** Render a Markdown / Mermaid document to HTML. PDF and CSV are rendered in the webview instead. */
export function renderDoc(kind: 'markdown' | 'mermaid', text: string): string {
  if (kind === 'mermaid') {
    return `<div class="ds-diagram"><pre class="mermaid">${escapeHtml(text)}</pre></div>`;
  }
  return md.render(text, {});
}
