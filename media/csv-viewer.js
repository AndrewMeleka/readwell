// @ts-check
// CSV / TSV preview: a virtualised table (only visible rows are in the DOM) with sort, filter and resizable columns.
(function () {
  const scroller = /** @type {HTMLElement} */ (document.getElementById('ds-content'));
  const dataEl = document.getElementById('ds-csv-data');
  if (!dataEl) return; // read error already shown

  const ROW_H = 22;
  const OVERSCAN = 12;
  const MIN_COL = 48;
  const MAX_AUTO_COL = 360;

  /** @type {{ text: string, tsv: boolean }} */
  const initial = JSON.parse(dataEl.textContent || '{}');
  const isTsv = initial.tsv;

  /** @type {string[]} */
  let header = [];
  /** @type {string[][]} */
  let rows = [];
  /** @type {boolean[]} */
  let numeric = [];
  /** @type {number[]} */
  let widths = [];
  /** indices into `rows` after filter + sort */
  /** @type {number[]} */
  let view = [];
  let delimiter = ',';
  let sortCol = -1;
  let sortDir = 0; // 1 asc, -1 desc
  let filter = '';
  let raf = 0;

  // ---------------------------------------------------------------- DOM
  const bar = document.createElement('div');
  bar.className = 'ds-csv-bar';
  bar.innerHTML = `
    <input class="ds-csv-filter" type="text" placeholder="Filter rows…" spellcheck="false" aria-label="Filter rows">
    <span class="ds-csv-count"></span>`;
  scroller.before(bar);
  const filterInput = /** @type {HTMLInputElement} */ (bar.querySelector('input'));
  const countEl = /** @type {HTMLElement} */ (bar.querySelector('.ds-csv-count'));

  const table = document.createElement('div');
  table.className = 'ds-csv';
  table.setAttribute('role', 'table');
  const headEl = document.createElement('div');
  headEl.className = 'ds-csv-head';
  headEl.setAttribute('role', 'row');
  const bodyEl = document.createElement('div');
  bodyEl.className = 'ds-csv-body';
  const rowsEl = document.createElement('div');
  rowsEl.className = 'ds-csv-rows';
  bodyEl.appendChild(rowsEl);
  table.append(headEl, bodyEl);
  scroller.replaceChildren(table);

  // ---------------------------------------------------------------- parsing
  /** Pick the delimiter that splits the first lines most consistently. */
  function detectDelimiter(/** @type {string} */ text) {
    if (isTsv) return '\t';
    const lines = text.split(/\r?\n/, 10).filter((l) => l.length);
    let best = ',';
    let bestScore = 0;
    for (const d of [',', ';', '\t', '|']) {
      const counts = lines.map((l) => l.replace(/"[^"]*"/g, '').split(d).length - 1);
      if (!counts.length || counts[0] === 0) continue;
      const consistent = counts.filter((c) => c === counts[0]).length;
      const score = consistent * 1000 + counts[0];
      if (score > bestScore) {
        bestScore = score;
        best = d;
      }
    }
    return best;
  }

  /** RFC 4180 parser: quoted fields, "" escapes, delimiters and newlines inside quotes, CRLF/LF/CR. */
  function parse(/** @type {string} */ text, /** @type {string} */ d) {
    /** @type {string[][]} */
    const out = [];
    /** @type {string[]} */
    let row = [];
    const n = text.length;
    let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; // BOM
    while (i < n) {
      let field;
      if (text[i] === '"') {
        // quoted field
        let j = i + 1;
        let buf = '';
        for (;;) {
          const q = text.indexOf('"', j);
          if (q < 0) {
            buf += text.slice(j);
            j = n;
            break;
          }
          buf += text.slice(j, q);
          if (text[q + 1] === '"') {
            buf += '"';
            j = q + 2;
          } else {
            j = q + 1;
            break;
          }
        }
        // tolerate junk between closing quote and delimiter
        let k = j;
        while (k < n && text[k] !== d && text[k] !== '\n' && text[k] !== '\r') k++;
        field = buf + text.slice(j, k);
        i = k;
      } else {
        let k = i;
        while (k < n && text[k] !== d && text[k] !== '\n' && text[k] !== '\r') k++;
        field = text.slice(i, k);
        i = k;
      }
      row.push(field);
      if (i >= n) break;
      const c = text[i];
      if (c === d) {
        i++;
        if (i >= n) row.push('');
      } else {
        // line break
        i += c === '\r' && text[i + 1] === '\n' ? 2 : 1;
        out.push(row);
        row = [];
      }
    }
    if (row.length) out.push(row);
    // drop trailing empty lines
    while (out.length && out[out.length - 1].length === 1 && out[out.length - 1][0] === '') out.pop();
    return out;
  }

  const NUM_RE = /^[-+]?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?([eE][-+]?\d+)?%?$/;
  function isNumber(/** @type {string} */ v) {
    const t = v.trim();
    return t !== '' && t !== '.' && t !== '-' && t !== '+' && NUM_RE.test(t);
  }
  function toNumber(/** @type {string} */ v) {
    return parseFloat(v.trim().replace(/,/g, '').replace(/%$/, ''));
  }

  // ---------------------------------------------------------------- model
  /** @param {string} text @param {boolean} keepView */
  function load(text, keepView) {
    delimiter = detectDelimiter(text);
    const all = parse(text, delimiter);
    const oldCols = header.length;
    header = all.shift() || [];
    rows = all;
    const cols = Math.max(header.length, ...rows.slice(0, 1000).map((r) => r.length), 0);
    while (header.length < cols) header.push(`Column ${header.length + 1}`);

    // A column is numeric when (almost) all sampled non-empty values are numbers.
    numeric = header.map((_, c) => {
      let nums = 0;
      let filled = 0;
      for (let r = 0; r < Math.min(rows.length, 500); r++) {
        const v = rows[r][c];
        if (v === undefined || v.trim() === '') continue;
        filled++;
        if (isNumber(v)) nums++;
      }
      return filled > 0 && nums / filled >= 0.9;
    });

    if (!keepView || cols !== oldCols) {
      widths = measureWidths();
      sortCol = -1;
      sortDir = 0;
    }
    renderHeader();
    applyView(keepView);
  }

  function measureWidths() {
    const ctx = /** @type {CanvasRenderingContext2D} */ (document.createElement('canvas').getContext('2d'));
    const style = getComputedStyle(document.body);
    ctx.font = `${style.fontSize} ${style.fontFamily}`;
    const bold = `600 ${style.fontSize} ${style.fontFamily}`;
    return header.map((h, c) => {
      ctx.font = bold;
      let w = ctx.measureText(h).width + 34; // room for the sort arrow
      ctx.font = `${style.fontSize} ${style.fontFamily}`;
      const measure = (/** @type {string | undefined} */ v) => {
        if (v) w = Math.max(w, ctx.measureText(v.length > 80 ? v.slice(0, 80) : v).width + 20);
      };
      for (let r = 0; r < Math.min(rows.length, 300); r++) measure(rows[r][c]);
      // Also measure the longest value anywhere in the column (e.g. ids that grow further down).
      let longest = '';
      for (let r = 300; r < rows.length; r++) {
        const v = rows[r][c];
        if (v && v.length > longest.length) longest = v;
      }
      measure(longest);
      return Math.round(Math.min(MAX_AUTO_COL, Math.max(MIN_COL, w)));
    });
  }

  function applyView(/** @type {boolean} */ keepScroll) {
    const top = scroller.scrollTop;
    const terms = filter.toLowerCase().split(/\s+/).filter(Boolean);
    view = [];
    for (let r = 0; r < rows.length; r++) {
      if (terms.length) {
        const line = rows[r].join('\u0001').toLowerCase();
        if (!terms.every((t) => line.includes(t))) continue;
      }
      view.push(r);
    }
    if (sortCol >= 0 && sortDir) {
      const c = sortCol;
      const dir = sortDir;
      if (numeric[c]) {
        view.sort((a, b) => {
          const x = toNumber(rows[a][c] ?? '');
          const y = toNumber(rows[b][c] ?? '');
          if (isNaN(x)) return isNaN(y) ? a - b : 1; // blanks last
          if (isNaN(y)) return -1;
          return (x - y) * dir || a - b;
        });
      } else {
        const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
        view.sort((a, b) => {
          const x = rows[a][c] ?? '';
          const y = rows[b][c] ?? '';
          if (!x) return y ? 1 : a - b;
          if (!y) return -1;
          return coll.compare(x, y) * dir || a - b;
        });
      }
    }
    updateCount();
    applyColumns();
    rowsEl.style.height = `${view.length * ROW_H}px`;
    scroller.scrollTop = keepScroll ? top : 0;
    renderRows(true);
  }

  function updateCount() {
    const fmt = (/** @type {number} */ n) => n.toLocaleString();
    const cols = `${fmt(header.length)} column${header.length === 1 ? '' : 's'}`;
    const delim = { ',': 'comma', ';': 'semicolon', '\t': 'tab', '|': 'pipe' }[delimiter] || delimiter;
    countEl.textContent = filter
      ? `${fmt(view.length)} of ${fmt(rows.length)} rows · ${cols}`
      : `${fmt(rows.length)} row${rows.length === 1 ? '' : 's'} · ${cols} · ${delim}-separated`;
  }

  // ---------------------------------------------------------------- rendering
  function esc(/** @type {string} */ s) {
    return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] || c);
  }

  function gutterWidth() {
    return Math.max(36, String(rows.length).length * 8 + 16);
  }

  function applyColumns() {
    const tpl = `${gutterWidth()}px ${widths.map((w) => w + 'px').join(' ')}`;
    table.style.setProperty('--ds-cols', tpl);
    table.style.width = `${gutterWidth() + widths.reduce((a, b) => a + b, 0)}px`;
  }

  function renderHeader() {
    let html = '<div class="ds-csv-cell ds-csv-gutter" role="columnheader">#</div>';
    header.forEach((h, c) => {
      const arrow = c === sortCol && sortDir ? (sortDir > 0 ? '▲' : '▼') : '';
      html += `<div class="ds-csv-cell ds-csv-th${numeric[c] ? ' num' : ''}${arrow ? ' sorted' : ''}" role="columnheader" data-col="${c}" title="${esc(h)} — click to sort">
        <span class="ds-csv-label">${esc(h)}</span><span class="ds-csv-arrow">${arrow}</span><span class="ds-csv-resizer" data-resize="${c}"></span></div>`;
    });
    headEl.innerHTML = html;
  }

  let lastStart = -1;
  let lastEnd = -1;
  function renderRows(force = false) {
    const first = Math.max(0, Math.floor(scroller.scrollTop / ROW_H) - OVERSCAN);
    const last = Math.min(view.length, Math.ceil((scroller.scrollTop + scroller.clientHeight) / ROW_H) + OVERSCAN);
    if (!force && first === lastStart && last === lastEnd) return;
    lastStart = first;
    lastEnd = last;
    let html = '';
    for (let i = first; i < last; i++) {
      const r = view[i];
      const row = rows[r];
      html += `<div class="ds-csv-row${i % 2 ? ' odd' : ''}" role="row" style="top:${i * ROW_H}px"><div class="ds-csv-cell ds-csv-gutter">${r + 1}</div>`;
      for (let c = 0; c < header.length; c++) {
        const v = row[c] ?? '';
        html += `<div class="ds-csv-cell${numeric[c] ? ' num' : ''}"${v.length > 20 ? ` title="${esc(v.length > 2000 ? v.slice(0, 2000) + '…' : v)}"` : ''}>${esc(v.length > 500 ? v.slice(0, 500) + '…' : v)}</div>`;
      }
      html += '</div>';
    }
    rowsEl.innerHTML = html;
    if (!rows.length) {
      rowsEl.innerHTML = '<div class="ds-csv-empty">No rows.</div>';
    } else if (!view.length) {
      rowsEl.innerHTML = '<div class="ds-csv-empty">No rows match the filter.</div>';
    }
  }

  // ---------------------------------------------------------------- input
  scroller.addEventListener(
    'scroll',
    () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        renderRows();
      });
    },
    { passive: true },
  );
  new ResizeObserver(() => renderRows(true)).observe(scroller);

  let filterTimer = 0;
  filterInput.addEventListener('input', () => {
    clearTimeout(filterTimer);
    filterTimer = setTimeout(() => {
      filter = filterInput.value.trim();
      applyView(false);
    }, 120);
  });
  filterInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && filterInput.value) {
      e.preventDefault();
      filterInput.value = '';
      filter = '';
      applyView(false);
    }
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      filterInput.focus();
      filterInput.select();
    }
  });

  // Sort on header click: ascending → descending → original order.
  let resizing = false;
  headEl.addEventListener('click', (e) => {
    if (resizing) return;
    const th = /** @type {Element} */ (e.target).closest('.ds-csv-th');
    if (!th || /** @type {Element} */ (e.target).closest('.ds-csv-resizer')) return;
    const c = Number(th.getAttribute('data-col'));
    if (sortCol !== c) {
      sortCol = c;
      sortDir = 1;
    } else {
      sortDir = sortDir === 1 ? -1 : sortDir === -1 ? 0 : 1;
      if (!sortDir) sortCol = -1;
    }
    renderHeader();
    applyView(false);
  });

  // Column resize by dragging the right edge of a header cell; double-click to auto-fit.
  headEl.addEventListener('pointerdown', (e) => {
    const handle = /** @type {HTMLElement} */ (e.target).closest('.ds-csv-resizer');
    if (!handle) return;
    e.preventDefault();
    const c = Number(handle.getAttribute('data-resize'));
    const startX = e.clientX;
    const startW = widths[c];
    resizing = true;
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add('ds-col-resizing');
    const move = (/** @type {PointerEvent} */ ev) => {
      widths[c] = Math.max(MIN_COL, Math.round(startW + ev.clientX - startX));
      applyColumns();
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      document.body.classList.remove('ds-col-resizing');
      setTimeout(() => (resizing = false), 0);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  });
  headEl.addEventListener('dblclick', (e) => {
    const handle = /** @type {HTMLElement} */ (e.target).closest('.ds-csv-resizer');
    if (!handle) return;
    const c = Number(handle.getAttribute('data-resize'));
    widths[c] = measureWidths()[c];
    applyColumns();
  });

  window.addEventListener('message', (event) => {
    if (event.data?.type === 'csvData') load(event.data.text, true);
  });

  load(initial.text || '', false);
})();
