const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

function copyMermaid() {
  const src = require.resolve('mermaid/dist/mermaid.min.js');
  fs.mkdirSync(path.join(__dirname, 'media', 'vendor'), { recursive: true });
  fs.copyFileSync(src, path.join(__dirname, 'media', 'vendor', 'mermaid.min.js'));
}

/** Copy pdf.js (library, worker, fonts, cmaps, wasm) and its text-layer CSS. */
function copyPdfjs() {
  const root = path.dirname(require.resolve('pdfjs-dist/package.json'));
  const out = path.join(__dirname, 'media', 'vendor', 'pdfjs');
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  for (const f of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
    fs.copyFileSync(path.join(root, 'build', f), path.join(out, f));
  }
  for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    fs.cpSync(path.join(root, dir), path.join(out, dir), { recursive: true });
  }
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(out, 'LICENSE'));
  // Only the `.textLayer { ... }` block of the viewer CSS is needed (for selectable text).
  const css = fs.readFileSync(path.join(root, 'web', 'pdf_viewer.css'), 'utf8');
  const start = css.indexOf('\n.textLayer {');
  const end = css.indexOf('\n.textLayerImages', start);
  if (start < 0 || end < 0) throw new Error('pdf.js text layer CSS not found');
  fs.writeFileSync(path.join(out, 'text_layer.css'), css.slice(start, end));
}

async function main() {
  copyMermaid();
  copyPdfjs();
  const ctx = await esbuild.context({
    entryPoints: ['src/extension.ts'],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    outfile: 'dist/extension.js',
    external: ['vscode'],
    minify: production,
    sourcemap: !production,
    logLevel: 'info',
  });
  if (watch) {
    await ctx.watch();
  } else {
    await ctx.rebuild();
    await ctx.dispose();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
