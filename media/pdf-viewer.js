// @ts-check
// PDF preview: pdf.js renders pages lazily (only those near the viewport) with a selectable text layer.

const body = document.body;
const scroller = /** @type {HTMLElement} */ (document.getElementById('ds-content'));
const root = /** @type {HTMLElement} */ (document.getElementById('ds-pdf'));
const LIB = body.dataset.pdfLib || '';
const SRC = body.dataset.pdfSrc || '';

const MIN_SCALE = 0.25;
const MAX_SCALE = 6;
const PAGE_GAP = 12;
const PAD = 16;

/** @type {any} */
let pdfjs;
/** @type {any} the current pdf.js loading task (destroying it frees the document) */
let pdfTask = null;
/** @type {Page[]} */
let pages = [];
let scale = 1;
/** 'width' keeps the pages fitted to the window width; 'manual' after the user zooms. */
let mode = /** @type {'width' | 'manual'} */ ('width');
let loadSeq = 0;
let rerenderTimer = 0;

/**
 * @typedef {{
 *   num: number, proxy: any, w: number, h: number,
 *   div: HTMLElement, canvas: HTMLCanvasElement | null, text: HTMLElement | null,
 *   renderedScale: number, task: any, visible: boolean
 * }} Page
 */

const ICON = {
  minus: '<svg viewBox="0 0 16 16"><path d="M3.5 8h9"/></svg>',
  plus: '<svg viewBox="0 0 16 16"><path d="M3.5 8h9M8 3.5v9"/></svg>',
  fitWidth: '<svg viewBox="0 0 16 16"><path d="M2.5 3v10M13.5 3v10M5 8h6M6.5 6 5 8l1.5 2M9.5 6 11 8l-1.5 2"/></svg>',
};

// ---------------------------------------------------------------- controls
const controls = document.createElement('div');
controls.className = 'ds-board-controls ds-pdf-controls';
controls.innerHTML = `
  <span class="ds-page-label" title="Page">– / –</span>
  <span class="ds-sep"></span>
  <button data-act="out" title="Zoom out (−)">${ICON.minus}</button>
  <button data-act="reset" class="ds-zoom-label" title="Actual size (0)">100%</button>
  <button data-act="in" title="Zoom in (+)">${ICON.plus}</button>
  <span class="ds-sep"></span>
  <button data-act="fit" title="Fit width (1)">${ICON.fitWidth}</button>`;
document.body.appendChild(controls);
const zoomLabel = /** @type {HTMLElement} */ (controls.querySelector('.ds-zoom-label'));
const pageLabel = /** @type {HTMLElement} */ (controls.querySelector('.ds-page-label'));

controls.addEventListener('click', (e) => {
  const act = /** @type {Element} */ (e.target).closest('button')?.getAttribute('data-act');
  if (act === 'in') zoomBy(1.2);
  else if (act === 'out') zoomBy(1 / 1.2);
  else if (act === 'reset') setScale(1, 'manual');
  else if (act === 'fit') fitWidth();
});

// ---------------------------------------------------------------- loading
async function init() {
  try {
    pdfjs = await import(`${LIB}/pdf.min.mjs`);
    // Webview resources live on another origin, so the worker is started from a blob: URL.
    const code = await (await fetch(`${LIB}/pdf.worker.min.mjs`)).text();
    const workerUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    pdfjs.GlobalWorkerOptions.workerPort = new Worker(workerUrl, { type: 'module' });
    await load(false);
  } catch (err) {
    showError(err);
  }
}

/** (Re)load the document. `keepView` keeps zoom and scroll position (used when the file changes). */
async function load(/** @type {boolean} */ keepView) {
  const seq = ++loadSeq;
  const ratio = scroller.scrollHeight ? scroller.scrollTop / scroller.scrollHeight : 0;
  const task = pdfjs.getDocument({
    url: `${SRC}?v=${Date.now()}`,
    cMapUrl: `${LIB}/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${LIB}/standard_fonts/`,
    wasmUrl: `${LIB}/wasm/`,
    iccUrl: `${LIB}/iccs/`,
    isEvalSupported: false,
  });
  const doc = await task.promise;
  if (seq !== loadSeq) {
    task.destroy();
    return;
  }
  const old = pdfTask;
  pdfTask = task;
  for (const p of pages) p.task?.cancel();
  pages = [];
  root.replaceChildren();
  observer.disconnect();

  for (let n = 1; n <= doc.numPages; n++) {
    const proxy = await doc.getPage(n);
    if (seq !== loadSeq) return;
    const vp = proxy.getViewport({ scale: 1 });
    const div = document.createElement('div');
    div.className = 'ds-pdf-page';
    div.dataset.page = String(n);
    /** @type {Page} */
    const page = { num: n, proxy, w: vp.width, h: vp.height, div, canvas: null, text: null, renderedScale: 0, task: null, visible: false };
    pages.push(page);
    root.appendChild(div);
    if (n === 1 && !keepView) {
      mode = 'width';
      scale = widthScale();
    }
    sizePage(page);
    observer.observe(div);
  }
  old?.destroy();
  updateZoomLabel();
  updatePageLabel();
  if (keepView) scroller.scrollTop = ratio * scroller.scrollHeight;
}

function showError(/** @type {any} */ err) {
  root.innerHTML = '';
  const div = document.createElement('div');
  div.className = 'ds-error';
  div.textContent = 'Could not open PDF: ' + (err?.message ?? String(err));
  root.appendChild(div);
}

// ---------------------------------------------------------------- rendering
const observer = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      const page = pages[Number(/** @type {HTMLElement} */ (e.target).dataset.page) - 1];
      if (!page) continue;
      page.visible = e.isIntersecting;
      if (e.isIntersecting) renderPage(page);
      else releasePage(page);
    }
  },
  { root: scroller, rootMargin: '150% 0px' },
);

function sizePage(/** @type {Page} */ p) {
  p.div.style.width = `${Math.floor(p.w * scale)}px`;
  p.div.style.height = `${Math.floor(p.h * scale)}px`;
  p.div.style.setProperty('--scale-factor', String(scale));
  p.div.style.setProperty('--total-scale-factor', String(scale));
}

async function renderPage(/** @type {Page} */ p) {
  if (p.renderedScale === scale || p.task) return;
  const target = scale;
  const viewport = p.proxy.getViewport({ scale: target });
  const dpr = window.devicePixelRatio || 1;
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  p.task = p.proxy.render({ canvas, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined });
  try {
    await p.task.promise;
  } catch {
    p.task = null;
    return; // cancelled
  }
  p.task = null;
  if (!p.visible || !pages.includes(p)) return;

  const text = document.createElement('div');
  text.className = 'textLayer';
  try {
    await new pdfjs.TextLayer({ textContentSource: p.proxy.streamTextContent(), container: text, viewport }).render();
  } catch {
    // text layer is optional
  }
  // Swap in the new canvas/text only when ready, so zooming never flashes blank pages.
  p.canvas?.remove();
  p.text?.remove();
  p.div.append(canvas, text);
  p.canvas = canvas;
  p.text = text;
  p.renderedScale = target;
  if (target !== scale) renderPage(p); // zoom changed while rendering
}

function releasePage(/** @type {Page} */ p) {
  p.task?.cancel();
  p.task = null;
  if (p.canvas) {
    p.canvas.width = 0; // free the bitmap now rather than at GC
    p.canvas.remove();
  }
  p.text?.remove();
  p.canvas = null;
  p.text = null;
  p.renderedScale = 0;
}

// ---------------------------------------------------------------- zoom
function widthScale() {
  const maxW = pages.reduce((m, p) => Math.max(m, p.w), 0) || 612;
  return clamp((scroller.clientWidth - PAD * 2) / maxW, MIN_SCALE, MAX_SCALE);
}

function fitWidth() {
  setScale(widthScale(), 'width');
}

function zoomBy(/** @type {number} */ f, anchorX = scroller.clientWidth / 2, anchorY = scroller.clientHeight / 2) {
  setScale(scale * f, 'manual', anchorX, anchorY);
}

/** Change zoom, keeping the document point under (anchorX, anchorY) in place. */
function setScale(/** @type {number} */ next, /** @type {'width' | 'manual'} */ newMode, anchorX = scroller.clientWidth / 2, anchorY = scroller.clientHeight / 2) {
  next = clamp(next, MIN_SCALE, MAX_SCALE);
  mode = newMode;
  if (Math.abs(next - scale) < 1e-4) {
    updateZoomLabel();
    return;
  }
  const f = next / scale;
  const docX = scroller.scrollLeft + anchorX;
  const docY = scroller.scrollTop + anchorY;
  scale = next;
  // Resize immediately (existing canvases stretch via CSS) and re-render sharply once zooming settles.
  for (const p of pages) sizePage(p);
  scroller.scrollLeft = docX * f - anchorX;
  scroller.scrollTop = (docY - PAD) * f + PAD - anchorY;
  updateZoomLabel();
  clearTimeout(rerenderTimer);
  rerenderTimer = setTimeout(() => pages.filter((p) => p.visible).forEach(renderPage), 150);
}

function updateZoomLabel() {
  zoomLabel.textContent = Math.round(scale * 100) + '%';
}

function updatePageLabel() {
  if (!pages.length) return;
  const mid = scroller.scrollTop + scroller.clientHeight / 3;
  let current = 1;
  for (const p of pages) {
    if (p.div.offsetTop <= mid) current = p.num;
    else break;
  }
  pageLabel.textContent = `${current} / ${pages.length}`;
}

/** @param {number} v @param {number} lo @param {number} hi */
function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

// ---------------------------------------------------------------- input
scroller.addEventListener('scroll', () => requestAnimationFrame(updatePageLabel), { passive: true });

scroller.addEventListener(
  'wheel',
  (e) => {
    if (!(e.ctrlKey || e.metaKey)) return; // normal scrolling
    e.preventDefault();
    const r = scroller.getBoundingClientRect();
    const dy = clamp(e.deltaY, -100, 100);
    const speed = Math.abs(dy) < 50 ? 0.012 : 0.0025; // trackpad pinch vs mouse wheel
    zoomBy(Math.exp(-dy * speed), e.clientX - r.left, e.clientY - r.top);
  },
  { passive: false },
);

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  switch (e.key) {
    case '+': case '=': zoomBy(1.2); break;
    case '-': case '_': zoomBy(1 / 1.2); break;
    case '0': setScale(1, 'manual'); break;
    case '1': fitWidth(); break;
    // The scroller is not focusable, so the browser's own keyboard scrolling never reaches it.
    case 'PageDown': scroller.scrollBy({ top: scroller.clientHeight * 0.9, behavior: 'smooth' }); break;
    case 'PageUp': scroller.scrollBy({ top: -scroller.clientHeight * 0.9, behavior: 'smooth' }); break;
    case ' ': scroller.scrollBy({ top: (e.shiftKey ? -0.9 : 0.9) * scroller.clientHeight, behavior: 'smooth' }); break;
    case 'ArrowDown': scroller.scrollBy({ top: 60 }); break;
    case 'ArrowUp': scroller.scrollBy({ top: -60 }); break;
    case 'Home': scroller.scrollTo({ top: 0, behavior: 'smooth' }); break;
    case 'End': scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' }); break;
    default: return;
  }
  e.preventDefault();
});

new ResizeObserver(() => {
  if (mode === 'width' && pages.length) setScale(widthScale(), 'width');
}).observe(scroller);

window.addEventListener('message', (event) => {
  if (event.data?.type === 'reloadPdf' && pdfjs) {
    load(true).catch(showError);
  }
});

init();
