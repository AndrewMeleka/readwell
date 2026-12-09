// @ts-check
/* global acquireVsCodeApi */
(function () {
  const vscode = acquireVsCodeApi();
  const input = /** @type {HTMLInputElement} */ (document.getElementById('q'));
  const clearBtn = /** @type {HTMLButtonElement} */ (document.getElementById('clear'));
  const list = /** @type {HTMLUListElement} */ (document.getElementById('list'));
  const status = /** @type {HTMLElement} */ (document.getElementById('status'));

  /** @typedef {{uri: string, name: string, dir: string, relPath: string, kind: 'markdown'|'mermaid'|'pdf'|'csv', highlights?: [number, number][], snippet?: string}} DocEntry */
  /** @type {DocEntry[]} */
  let entries = [];
  let selected = -1;
  /** @type {string | undefined} */
  let activeUri;
  let seq = 0;
  let timer = 0;

  const ICONS = {
    csv: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M2 6h12M2 9.5h12M6.5 6v7.5"/></svg>',
    pdf: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 1.5H4A1.5 1.5 0 0 0 2.5 3v10A1.5 1.5 0 0 0 4 14.5h8a1.5 1.5 0 0 0 1.5-1.5V5.5z"/><path d="M9.5 1.5v4h4"/><path d="M5 9.5h6M5 12h4"/></svg>',
    markdown:
      '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="3.5" width="13" height="9" rx="1.5"/><path d="M4 10V6l1.75 2L7.5 6v4"/><path d="M11 6v4m-1.5-1.5L11 10l1.5-1.5"/></svg>',
    mermaid:
      '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="1.5" width="5" height="3.5" rx="0.8"/><rect x="1.5" y="11" width="5" height="3.5" rx="0.8"/><rect x="9.5" y="11" width="5" height="3.5" rx="0.8"/><path d="M8 5v3M4 11V8h8v3"/></svg>',
  };

  /** @param {string} s */
  function esc(s) {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] || c);
  }

  /** @param {string} name @param {[number, number][] | undefined} ranges */
  function highlight(name, ranges) {
    if (!ranges || !ranges.length) {
      return esc(name);
    }
    const marks = new Array(name.length).fill(false);
    for (const [s, e] of ranges) {
      for (let i = s; i < e; i++) marks[i] = true;
    }
    let out = '';
    let open = false;
    for (let i = 0; i < name.length; i++) {
      if (marks[i] !== open) {
        out += marks[i] ? '<mark>' : '</mark>';
        open = marks[i];
      }
      out += esc(name[i]);
    }
    return out + (open ? '</mark>' : '');
  }

  function render() {
    list.innerHTML = entries
      .map((e, i) => {
        const ctx = esc(JSON.stringify({ webviewSection: 'doc', uri: e.uri, preventDefaultContextMenuItems: true }));
        const chip = e.dir ? `<span class="chip" title="${esc(e.relPath)}">${esc(e.dir)}</span>` : '';
        const snip = e.snippet ? `<div class="snippet">${esc(e.snippet)}</div>` : '';
        const cls = ['row', i === selected ? 'selected' : '', e.uri === activeUri ? 'active' : ''].join(' ');
        return `<li class="${cls}" role="option" data-index="${i}" data-vscode-context="${ctx}" title="${esc(e.relPath)}">
  <span class="icon ${e.kind}">${ICONS[e.kind] || ICONS.markdown}</span>
  <div class="main"><div class="line"><span class="name">${highlight(e.name, e.highlights)}</span>${chip}</div>${snip}</div>
</li>`;
      })
      .join('');
  }

  /** @param {number} i */
  function select(i, scroll = true) {
    if (!entries.length) {
      selected = -1;
      return;
    }
    selected = Math.max(0, Math.min(entries.length - 1, i));
    list.querySelectorAll('.row.selected').forEach((r) => r.classList.remove('selected'));
    const row = list.querySelector(`.row[data-index="${selected}"]`);
    row?.classList.add('selected');
    if (scroll) row?.scrollIntoView({ block: 'nearest' });
  }

  function search() {
    const query = input.value;
    clearBtn.hidden = !query;
    vscode.setState({ query });
    vscode.postMessage({ type: 'search', query, seq: ++seq });
  }

  /** @param {number} i @param {boolean} source */
  function open(i, source) {
    const e = entries[i];
    if (e) vscode.postMessage({ type: source ? 'openSource' : 'open', uri: e.uri });
  }

  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(search, 80);
  });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown' && entries.length) {
      ev.preventDefault();
      list.focus();
      select(0);
    } else if (ev.key === 'Enter' && entries.length) {
      ev.preventDefault();
      open(selected >= 0 ? selected : 0, ev.ctrlKey || ev.metaKey || ev.altKey);
    } else if (ev.key === 'Escape' && input.value) {
      ev.preventDefault();
      input.value = '';
      search();
    }
  });
  clearBtn.addEventListener('click', () => {
    input.value = '';
    search();
    input.focus();
  });

  list.addEventListener('click', (ev) => {
    const target = /** @type {Element} */ (ev.target);
    const row = target.closest('.row');
    if (!row) return;
    const i = Number(/** @type {HTMLElement} */ (row).dataset.index);
    select(i, false);
    open(i, false);
  });
  list.addEventListener('contextmenu', (ev) => {
    const row = /** @type {Element} */ (ev.target).closest('.row');
    if (row) select(Number(/** @type {HTMLElement} */ (row).dataset.index), false);
  });
  list.addEventListener('keydown', (ev) => {
    const page = Math.max(1, Math.floor(list.clientHeight / 24));
    switch (ev.key) {
      case 'ArrowDown': select(selected + 1); break;
      case 'ArrowUp':
        if (selected <= 0) { input.focus(); selected = -1; render(); break; }
        select(selected - 1); break;
      case 'PageDown': select(selected + page); break;
      case 'PageUp': select(selected - page); break;
      case 'Home': select(0); break;
      case 'End': select(entries.length - 1); break;
      case 'Enter': open(selected, ev.ctrlKey || ev.metaKey || ev.altKey); break;
      case 'Escape':
        if (input.value) { input.value = ''; search(); }
        break;
      default:
        // Typing a character jumps to the search box.
        if (ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
          input.focus();
          return;
        }
        return;
    }
    ev.preventDefault();
  });

  document.addEventListener('keydown', (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'f') {
      ev.preventDefault();
      input.focus();
      input.select();
    }
  });

  window.addEventListener('message', (event) => {
    const msg = event.data;
    switch (msg.type) {
      case 'results': {
        if (msg.seq !== seq) return; // stale
        const selectedUri = entries[selected]?.uri;
        entries = msg.entries;
        activeUri = msg.active;
        selected = selectedUri ? entries.findIndex((e) => e.uri === selectedUri) : -1;
        render();
        if (!msg.total && !msg.query) {
          status.textContent = 'No Markdown or Mermaid files found in this workspace.';
        } else if (msg.query && !entries.length) {
          status.textContent = `No docs match "${msg.query}".`;
        } else {
          status.textContent = '';
        }
        status.hidden = !status.textContent;
        break;
      }
      case 'active':
        activeUri = msg.uri;
        list.querySelectorAll('.row').forEach((r) => {
          const e = entries[Number(/** @type {HTMLElement} */ (r).dataset.index)];
          r.classList.toggle('active', !!e && e.uri === activeUri);
        });
        break;
      case 'focusSearch':
        input.focus();
        input.select();
        break;
      case 'setQuery':
        input.value = msg.query;
        search();
        break;
    }
  });

  // Restore the last query (e.g. after the view was hidden or the window reloaded).
  const state = vscode.getState();
  input.value = (state && state.query) || '';
  clearBtn.hidden = !input.value;
  vscode.postMessage({ type: 'search', query: input.value, seq: ++seq });
})();
