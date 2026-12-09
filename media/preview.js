// @ts-check
/* global acquireVsCodeApi */
(function () {
  const vscode = acquireVsCodeApi();
  const body = document.body;
  const content = /** @type {HTMLElement} */ (document.getElementById('ds-content'));
  const isMermaidFile = body.classList.contains('ds-kind-mermaid');

  // Remember which file this panel shows so it can be restored after a reload.
  vscode.setState({ uri: body.dataset.uri });

  const ICON = {
    minus: '<svg viewBox="0 0 16 16"><path d="M3.5 8h9"/></svg>',
    plus: '<svg viewBox="0 0 16 16"><path d="M3.5 8h9M8 3.5v9"/></svg>',
    fit: '<svg viewBox="0 0 16 16"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/></svg>',
    expand: '<svg viewBox="0 0 16 16"><path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9"/></svg>',
    close: '<svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
  };

  // =====================================================================
  // Board: an infinite, draggable, zoomable canvas (Excalidraw-style).
  //   drag / wheel / trackpad scroll  → pan
  //   Ctrl/⌘ + wheel, trackpad pinch → zoom at the cursor
  //   double-click → zoom in at the point (Shift: zoom out)
  //   keys: + / - zoom, 0 = 100%, 1 / F = fit, arrows = pan
  // =====================================================================
  const MIN_ZOOM = 0.05;
  const MAX_ZOOM = 10;
  const GRID = 22;

  class Board {
    /**
     * @param {HTMLElement} viewport  element that receives input and clips the canvas
     * @param {HTMLElement} controlsHost element to put the floating zoom controls in
     * @param {{ onClose?: () => void }} [opts]
     */
    constructor(viewport, controlsHost, opts = {}) {
      this.vp = viewport;
      this.x = 0;
      this.y = 0;
      this.k = 1;
      /** @type {HTMLElement | null} */
      this.layer = null;
      this.fitted = false;
      this.raf = 0;
      this.idleTimer = 0;
      /** @type {{id: number, x: number, y: number} | null} */
      this.drag = null;
      this.animate = false;
      this.userMoved = false;
      /** @type {HTMLElement | null} */
      this.hint = null;

      viewport.classList.add('ds-board');
      this.controls = this.buildControls(controlsHost, opts.onClose);
      this.bindEvents();
    }

    /** @param {HTMLElement} host @param {(() => void) | undefined} onClose */
    buildControls(host, onClose) {
      const bar = document.createElement('div');
      bar.className = 'ds-board-controls';
      bar.innerHTML = `
        <button data-act="out" title="Zoom out (−)">${ICON.minus}</button>
        <button data-act="reset" class="ds-zoom-label" title="Reset to 100% (0)">100%</button>
        <button data-act="in" title="Zoom in (+)">${ICON.plus}</button>
        <span class="ds-sep"></span>
        <button data-act="fit" title="Zoom to fit (1)">${ICON.fit}</button>
        ${onClose ? `<span class="ds-sep"></span><button data-act="close" title="Close (Esc)">${ICON.close}</button>` : ''}`;
      bar.addEventListener('pointerdown', (e) => e.stopPropagation());
      bar.addEventListener('dblclick', (e) => e.stopPropagation());
      bar.addEventListener('click', (e) => {
        const btn = /** @type {Element} */ (e.target).closest('button');
        switch (btn?.getAttribute('data-act')) {
          case 'in': this.zoomCenter(1.25, true); break;
          case 'out': this.zoomCenter(1 / 1.25, true); break;
          case 'reset': this.zoomTo(1, true); break;
          case 'fit': this.fit(true); break;
          case 'close': onClose?.(); break;
        }
      });
      host.appendChild(bar);

      const hint = document.createElement('div');
      hint.className = 'ds-board-hint';
      hint.textContent = 'Drag or scroll to pan · Ctrl + scroll to zoom · Double-click to zoom in';
      host.appendChild(hint);
      this.hint = hint;
      setTimeout(() => this.dismissHint(), 6000);
      return bar;
    }

    /** Put (or replace) the canvas content. Keeps the current view unless it was never fitted. */
    attach(/** @type {HTMLElement} */ layer) {
      this.layer = layer;
      layer.classList.add('ds-board-layer');
      for (const svg of layer.querySelectorAll('svg')) naturalSize(/** @type {SVGSVGElement} */ (svg));
      if (!this.fitted) {
        this.fitted = true;
        this.fit(false);
      } else {
        this.write(false);
      }
    }

    size() {
      const l = this.layer;
      return { w: l ? l.offsetWidth : 0, h: l ? l.offsetHeight : 0 };
    }

    /** @param {boolean} animate */
    fit(animate) {
      const { w, h } = this.size();
      const vw = this.vp.clientWidth;
      const vh = this.vp.clientHeight;
      if (!w || !h || !vw || !vh) return;
      const pad = 40;
      this.k = clamp(Math.min((vw - pad * 2) / w, (vh - pad * 2) / h, 2), MIN_ZOOM, MAX_ZOOM);
      this.x = (vw - w * this.k) / 2;
      this.y = (vh - h * this.k) / 2;
      this.write(animate);
    }

    /** Zoom to an absolute level around the viewport centre. */
    zoomTo(/** @type {number} */ k, /** @type {boolean} */ animate) {
      this.zoomAt(k / this.k, this.vp.clientWidth / 2, this.vp.clientHeight / 2, animate);
    }

    zoomCenter(/** @type {number} */ factor, /** @type {boolean} */ animate) {
      this.zoomAt(factor, this.vp.clientWidth / 2, this.vp.clientHeight / 2, animate);
    }

    /** Zoom by `factor`, keeping the canvas point under (cx, cy) fixed. */
    zoomAt(/** @type {number} */ factor, /** @type {number} */ cx, /** @type {number} */ cy, /** @type {boolean} */ animate) {
      const k = clamp(this.k * factor, MIN_ZOOM, MAX_ZOOM);
      const f = k / this.k;
      this.x = cx - (cx - this.x) * f;
      this.y = cy - (cy - this.y) * f;
      this.k = k;
      this.write(animate);
    }

    panBy(/** @type {number} */ dx, /** @type {number} */ dy) {
      this.x += dx;
      this.y += dy;
      this.write(false);
    }

    /** Batch DOM writes into one per animation frame. */
    write(/** @type {boolean} */ animate) {
      this.animate = animate;
      if (this.raf) return;
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        this.flush();
      });
    }

    flush() {
      const { x, y, k, layer } = this;
      if (layer) {
        layer.style.transition = this.animate ? 'transform 180ms cubic-bezier(.2,.7,.3,1)' : 'none';
        layer.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${k})`;
      }
      // The dotted grid pans and scales with the canvas.
      const g = GRID * k;
      this.vp.style.backgroundSize = `${g}px ${g}px`;
      this.vp.style.backgroundPosition = `${x}px ${y}px`;
      const label = this.controls.querySelector('.ds-zoom-label');
      if (label) label.textContent = Math.round(k * 100) + '%';

      // While moving, keep the layer on the GPU for smoothness; once idle, let the
      // browser re-rasterise the SVG at the new scale so it is crisp again.
      this.vp.classList.add('ds-moving');
      clearTimeout(this.idleTimer);
      this.idleTimer = setTimeout(() => this.vp.classList.remove('ds-moving'), 180);
    }

    dismissHint() {
      this.hint?.classList.add('ds-hidden');
    }

    bindEvents() {
      const vp = this.vp;

      vp.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 && e.button !== 1) return;
        if (/** @type {Element} */ (e.target).closest('a, button')) return;
        e.preventDefault();
        vp.setPointerCapture(e.pointerId);
        this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
        vp.classList.add('ds-dragging');
        this.dismissHint();
      });
      vp.addEventListener('pointermove', (e) => {
        if (!this.drag || e.pointerId !== this.drag.id) return;
        this.panBy(e.clientX - this.drag.x, e.clientY - this.drag.y);
        this.drag.x = e.clientX;
        this.drag.y = e.clientY;
      });
      const endDrag = (/** @type {PointerEvent} */ e) => {
        if (!this.drag || e.pointerId !== this.drag.id) return;
        this.drag = null;
        vp.classList.remove('ds-dragging');
      };
      vp.addEventListener('pointerup', endDrag);
      vp.addEventListener('pointercancel', endDrag);

      vp.addEventListener(
        'wheel',
        (e) => {
          e.preventDefault();
          this.dismissHint();
          const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? vp.clientHeight : 1;
          if (e.ctrlKey || e.metaKey) {
            // Ctrl+wheel (mouse) or pinch (trackpad, reported as ctrl+wheel).
            const r = vp.getBoundingClientRect();
            const dy = clamp(e.deltaY * unit, -100, 100);
            const speed = Math.abs(dy) < 50 ? 0.012 : 0.0025; // trackpad deltas are small
            this.zoomAt(Math.exp(-dy * speed), e.clientX - r.left, e.clientY - r.top, false);
          } else {
            let dx = e.deltaX * unit;
            let dy = e.deltaY * unit;
            if (e.shiftKey && !dx) {
              dx = dy;
              dy = 0;
            }
            this.panBy(-dx, -dy);
          }
        },
        { passive: false },
      );

      vp.addEventListener('dblclick', (e) => {
        if (/** @type {Element} */ (e.target).closest('a, button')) return;
        const r = vp.getBoundingClientRect();
        this.zoomAt(e.shiftKey ? 1 / 2 : 2, e.clientX - r.left, e.clientY - r.top, true);
      });

      new ResizeObserver(() => {
        if (this.fitted && this.layer && !this.userMoved) this.fit(false);
      }).observe(vp);
      // Once the user moves the view, stop refitting on resize.
      vp.addEventListener('pointerdown', () => (this.userMoved = true));
      vp.addEventListener('wheel', () => (this.userMoved = true), { passive: true });
    }

    /** Keyboard shortcuts; returns true if handled. */
    onKey(/** @type {KeyboardEvent} */ e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      const step = 60;
      switch (e.key) {
        case '+': case '=': this.zoomCenter(1.25, true); break;
        case '-': case '_': this.zoomCenter(1 / 1.25, true); break;
        case '0': this.zoomTo(1, true); break;
        case '1': case 'f': case 'F': case '!': this.fit(true); break;
        case 'ArrowLeft': this.panBy(step, 0); break;
        case 'ArrowRight': this.panBy(-step, 0); break;
        case 'ArrowUp': this.panBy(0, step); break;
        case 'ArrowDown': this.panBy(0, -step); break;
        default: return false;
      }
      this.userMoved = true;
      return true;
    }
  }

  /** Give a Mermaid SVG its intrinsic pixel size (Mermaid makes it 100% wide by default). */
  function naturalSize(/** @type {SVGSVGElement} */ svg) {
    const vb = svg.viewBox && svg.viewBox.baseVal;
    if (!vb || !vb.width) return;
    svg.setAttribute('width', String(vb.width));
    svg.setAttribute('height', String(vb.height));
    svg.style.maxWidth = 'none';
  }

  /** @param {number} v @param {number} lo @param {number} hi */
  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }

  // =====================================================================
  // Mermaid rendering
  // =====================================================================

  /** @returns {'dark' | 'default'} */
  function mermaidTheme() {
    const c = body.classList;
    const dark = c.contains('vscode-dark') || (c.contains('vscode-high-contrast') && !c.contains('vscode-high-contrast-light'));
    return dark ? 'dark' : 'default';
  }

  let currentTheme = '';
  let renderSeq = 0;

  async function renderMermaid() {
    const m = /** @type {any} */ (window).mermaid;
    const nodes = /** @type {HTMLElement[]} */ ([...content.querySelectorAll('pre.mermaid')]);
    if (!m || !nodes.length) {
      afterRender();
      return;
    }
    const theme = mermaidTheme();
    if (theme !== currentTheme) {
      m.initialize({ startOnLoad: false, theme, securityLevel: 'strict', fontFamily: 'var(--vscode-font-family)' });
      currentTheme = theme;
    }
    const seq = ++renderSeq;
    for (const node of nodes) {
      if (seq !== renderSeq) return; // a newer render started
      // Keep the original source so we can re-render (e.g. on theme change).
      if (node.dataset.src === undefined) node.dataset.src = node.textContent || '';
      const src = node.dataset.src;
      if (node.previousElementSibling?.classList.contains('ds-error')) node.previousElementSibling.remove();
      try {
        const id = `ds-mermaid-${seq}-${Math.random().toString(36).slice(2)}`;
        const { svg, bindFunctions } = await m.render(id, src);
        node.innerHTML = svg;
        node.classList.add('ds-rendered');
        node.classList.remove('ds-failed');
        bindFunctions?.(node);
      } catch (err) {
        document.querySelectorAll('[id^="dds-mermaid-"]').forEach((el) => el.remove());
        node.textContent = src;
        node.classList.remove('ds-rendered');
        node.classList.add('ds-failed');
        const msg = document.createElement('div');
        msg.className = 'ds-error';
        msg.textContent = 'Mermaid error: ' + (/** @type {any} */ (err)?.message ?? String(err));
        node.before(msg);
      }
    }
    if (seq === renderSeq) afterRender();
  }

  function afterRender() {
    if (isMermaidFile) {
      const layer = /** @type {HTMLElement | null} */ (content.querySelector('.ds-diagram'));
      if (layer) fileBoard?.attach(layer);
    } else {
      addExpandButtons();
    }
  }

  // =====================================================================
  // .mermaid files: the whole preview area is a board.
  // =====================================================================
  /** @type {Board | null} */
  const fileBoard = isMermaidFile ? new Board(content, document.body) : null;

  // =====================================================================
  // Markdown: each rendered diagram can be opened full-screen on a board.
  // =====================================================================
  /** @type {{ el: HTMLElement, board: Board, svg: Element, home: Comment } | null} */
  let overlay = null;

  function addExpandButtons() {
    for (const pre of content.querySelectorAll('pre.mermaid.ds-rendered')) {
      if (pre.querySelector(':scope > .ds-expand')) continue;
      const btn = document.createElement('button');
      btn.className = 'ds-expand';
      btn.title = 'Open on board (or double-click the diagram)';
      btn.innerHTML = ICON.expand;
      pre.appendChild(btn);
    }
  }

  function openOverlay(/** @type {HTMLElement} */ pre) {
    const svg = pre.querySelector('svg');
    if (!svg || overlay) return;
    const el = document.createElement('div');
    el.className = 'ds-overlay';
    const layer = document.createElement('div');
    el.appendChild(layer);
    document.body.appendChild(el);
    // Move (not clone) the SVG so its internal ids stay unique; put it back on close.
    const home = document.createComment('ds-diagram');
    svg.replaceWith(home);
    layer.appendChild(svg);
    const board = new Board(el, el, { onClose: closeOverlay });
    overlay = { el, board, svg, home };
    board.attach(layer);
    el.tabIndex = -1;
    el.focus();
  }

  function closeOverlay() {
    if (!overlay) return;
    const { el, svg, home } = overlay;
    // Restore Mermaid's responsive sizing for the inline view.
    svg.removeAttribute('height');
    svg.setAttribute('width', '100%');
    /** @type {SVGSVGElement} */ (svg).style.maxWidth = (/** @type {SVGSVGElement} */ (svg).viewBox.baseVal.width || '') + 'px';
    home.replaceWith(svg);
    el.remove();
    overlay = null;
  }

  content.addEventListener('click', (e) => {
    const btn = /** @type {Element} */ (e.target).closest('.ds-expand');
    if (btn) {
      e.preventDefault();
      e.stopPropagation();
      openOverlay(/** @type {HTMLElement} */ (btn.closest('pre.mermaid')));
    }
  }, true);
  content.addEventListener('dblclick', (e) => {
    if (isMermaidFile) return;
    const pre = /** @type {Element} */ (e.target).closest('pre.mermaid.ds-rendered');
    if (pre) {
      e.preventDefault();
      window.getSelection()?.removeAllRanges();
      openOverlay(/** @type {HTMLElement} */ (pre));
    }
  });

  // =====================================================================
  // Navigation, keyboard, messages
  // =====================================================================
  /** @param {string} id */
  function scrollToId(id) {
    if (!id) return;
    const el = document.getElementById(id) || document.getElementsByName(id)[0];
    el?.scrollIntoView({ block: 'start' });
  }

  document.getElementById('ds-open-source')?.addEventListener('click', () => {
    vscode.postMessage({ type: 'openSource' });
  });

  document.addEventListener('click', (e) => {
    const a = /** @type {HTMLElement | null} */ (e.target instanceof Element ? e.target.closest('a[href]') : null);
    if (!a) return;
    const href = a.getAttribute('href') || '';
    e.preventDefault();
    if (href.startsWith('#')) {
      scrollToId(decodeURIComponent(href.slice(1)));
      return;
    }
    vscode.postMessage({ type: 'link', href });
  });

  document.addEventListener('keydown', (e) => {
    const target = /** @type {Element} */ (e.target);
    if (target.closest('input, textarea, [contenteditable]')) return;
    if (overlay) {
      if (e.key === 'Escape') {
        closeOverlay();
        e.preventDefault();
      } else if (overlay.board.onKey(e)) {
        e.preventDefault();
      }
      return;
    }
    if (fileBoard?.onKey(e)) e.preventDefault();
  });

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (msg.type === 'update') {
      closeOverlay();
      content.innerHTML = msg.html;
      renderMermaid();
    } else if (msg.type === 'scrollTo') {
      scrollToId(msg.id);
    }
  });

  // Re-render diagrams when the VS Code colour theme changes.
  new MutationObserver(() => {
    if (mermaidTheme() !== currentTheme) {
      closeOverlay();
      content.querySelectorAll('pre.mermaid').forEach((n) => n.classList.remove('ds-rendered'));
      renderMermaid();
    }
  }).observe(body, { attributes: true, attributeFilter: ['class'] });

  renderMermaid().then(() => scrollToId(body.dataset.fragment || ''));
})();
