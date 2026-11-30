// Report preview: draws the laid-out report as SVG text placed by baseline (the
// same layout the PDF, Word and PowerPoint files are written from), and answers
// right-click on every bound figure with its sources or its formula.
(function () {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const state = { catalog: [], report: null, tab: 'preview', history: [] };
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const fmtDate = (v) => {
    if (!v) return 'n/a';
    const d = new Date(String(v).length <= 10 ? v + 'T00:00:00Z' : v);
    return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', ...(String(v).length > 10 ? { hour: '2-digit', minute: '2-digit' } : {}), timeZone: 'UTC' });
  };
  const params = () => new URLSearchParams(location.search);
  function setParam(k, v) {
    const p = params();
    if (v == null) p.delete(k); else p.set(k, v);
    history.replaceState(null, '', '?' + p.toString());
  }

  async function load() {
    state.catalog = await (await fetch('data/catalog.json')).json();
    drawTree();
    const want = params().get('report') || state.catalog[0].code;
    await open(want);
    const tab = params().get('tab');
    if (tab) selectTab(tab);
  }

  function drawTree() {
    const tree = $('tree');
    const groups = {};
    for (const r of state.catalog) (groups[r.templateName] = groups[r.templateName] || []).push(r);
    for (const [name, items] of Object.entries(groups)) {
      const g = document.createElement('div');
      g.className = 'group';
      g.setAttribute('role', 'treeitem');
      g.setAttribute('aria-expanded', 'true');
      g.innerHTML = `${esc(name)} <small>(${items.length}) · ${esc(items[0].domain)}</small>`;
      tree.appendChild(g);
      for (const r of items) {
        const leaf = document.createElement('div');
        leaf.className = 'leaf';
        leaf.setAttribute('role', 'treeitem');
        leaf.dataset.code = r.code;
        leaf.innerHTML = `${esc(r.subject.name)}<small>${r.pages} ${r.canvas === 'deck' ? 'slides' : 'pages'} · ${r.bindings} bound figures</small>`;
        leaf.onclick = () => open(r.code);
        tree.appendChild(leaf);
      }
    }
  }

  async function open(code) {
    const entry = state.catalog.find((c) => c.code === code) || state.catalog[0];
    state.report = await (await fetch(`data/${entry.code}.json`)).json();
    state.history = [];
    setParam('report', entry.code);
    document.querySelectorAll('.leaf').forEach((l) => l.setAttribute('aria-selected', String(l.dataset.code === entry.code)));
    const r = state.report;
    const ext = r.report.canvas === 'deck' ? 'pptx' : 'docx';
    $('bar').innerHTML = `<h2>${esc(r.templateName)}: ${esc(r.subject.name)}</h2>
      <span class="meta">Belongs to ${esc(r.domain)} · As of ${fmtDate(r.dates.asOfDate)} · Known ${fmtDate(r.dates.knowledgeDate)}</span>
      <span><a href="../files/${r.code}.pdf" target="_blank">PDF</a><a href="../files/${r.code}.${ext}" download>${ext === 'pptx' ? 'PowerPoint' : 'Word'}</a></span>`;
    drawPages();
    drawChecks(entry);
    rail(null);
  }

  /** Zoom draws the vector page at another size; the layout inside it does not change. */
  function zoomFor(page) {
    const z = $('zoom').value;
    if (z !== 'fit') return Number(z);
    const availablePt = ($('pages').clientWidth - 44) * 0.75;
    return Math.max(0.5, Math.min(1.5, availablePt / page.width));
  }

  function drawPages() {
    const host = $('pages');
    host.innerHTML = '';
    const r = state.report;
    r.report.pages.forEach((page, i) => {
      const zoom = zoomFor(page);
      const label = document.createElement('div');
      label.className = 'pagelabel';
      label.textContent = `${r.report.canvas === 'deck' ? 'Slide' : 'Page'} ${i + 1} of ${r.report.pages.length}`;
      host.appendChild(label);
      // One SVG unit is one point; the page is drawn at its size in points.
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('class', 'page');
      svg.setAttribute('width', `${(page.width * zoom).toFixed(2)}pt`);
      svg.setAttribute('height', `${(page.height * zoom).toFixed(2)}pt`);
      svg.setAttribute('viewBox', `0 0 ${page.width} ${page.height}`);
      const marks = document.createElementNS(NS, 'g');
      marks.setAttribute('class', 'marks');
      svg.appendChild(marks);
      for (const box of page.boxes) {
        if (box.kind === 'rect') {
          const rc = document.createElementNS(NS, 'rect');
          rc.setAttribute('x', box.x); rc.setAttribute('y', box.y); rc.setAttribute('width', box.w); rc.setAttribute('height', box.h); rc.setAttribute('fill', '#' + box.fill);
          svg.appendChild(rc);
          continue;
        }
        for (const line of box.lines) {
          if (!line.text) continue;
          const t = document.createElementNS(NS, 'text');
          t.setAttribute('x', line.x.toFixed(3));
          t.setAttribute('y', line.baseline.toFixed(3));
          t.setAttribute('font-size', box.style.size);
          t.setAttribute('font-weight', box.style.font === 'bold' ? '700' : '400');
          if (box.style.font === 'italic') t.setAttribute('font-style', 'italic');
          t.setAttribute('fill', '#' + box.style.color);
          if (box.bind && r.bindings[box.bind]) {
            t.dataset.bind = box.bind;
            t.dataset.box = `${box.x},${box.y},${box.w},${box.h}`;
          }
          t.textContent = line.text;
          svg.appendChild(t);
        }
      }
      host.appendChild(svg);
    });
  }

  // Right-click: sources for a value, formula for a worked-out figure.
  $('pages').addEventListener('contextmenu', (e) => {
    const t = e.target.closest && e.target.closest('text[data-bind]');
    if (!t) return;
    e.preventDefault();
    state.history = [];
    rail(t.dataset.bind);
  });

  function mark(keys, cls) {
    document.querySelectorAll('g.marks').forEach((g) => { if (!cls || g.dataset.cls === cls) g.innerHTML = ''; });
    if (!keys.length) return;
    const want = new Set(keys);
    document.querySelectorAll('text[data-bind]').forEach((t) => {
      if (!want.has(t.dataset.bind)) return;
      const [x, y, w, h] = t.dataset.box.split(',').map(Number);
      const g = t.ownerSVGElement.querySelector('g.marks');
      const rc = document.createElementNS(NS, 'rect');
      rc.setAttribute('class', 'mark');
      rc.setAttribute('x', x - 2); rc.setAttribute('y', y - 1); rc.setAttribute('width', w + 4); rc.setAttribute('height', h + 2);
      rc.setAttribute('fill', cls === 'pick' ? '#fde7d9' : '#d5e6f3');
      g.appendChild(rc);
    });
  }

  function rail(key) {
    const aside = $('rail');
    const r = state.report;
    document.querySelectorAll('g.marks').forEach((g) => (g.innerHTML = ''));
    if (!key) {
      aside.innerHTML = `<p class="hint">Right-click any figure in the report to see where it comes from. A figure read from a record opens its sources; a figure worked out from others opens its formula, and its inputs are marked on the page.</p>
        <p class="hint">${Object.keys(r.bindings).length} figures in this report are bound: ${Object.values(r.bindings).filter((b) => b.kind === 'derived').length} worked out, the rest read from records.</p>`;
      return;
    }
    const b = r.bindings[key];
    const back = state.history.length ? `<p><button class="link" id="back">← Back to ${esc(r.bindings[state.history[state.history.length - 1]].label)}</button></p>` : '';
    if (b.kind === 'attr') {
      mark([key], 'pick');
      const s = b.source;
      aside.innerHTML = `${back}<div class="kind">Sources</div><h3>${esc(b.label)}</h3><div class="value">${esc(b.display)}</div>
        <dl>
          <dt>Record</dt><dd>${esc(b.entityName)}</dd>
          <dt>Attribute</dt><dd>${esc(b.attributeName)} <span class="hint">(${esc(b.attribute)})</span></dd>
          <dt>Stored value</dt><dd>${esc(typeof b.value === 'object' ? JSON.stringify(b.value) : b.value)}</dd>
          ${s ? `<dt>Winning source</dt><dd>${esc(s.source)}${s.manual ? ' (manual override)' : ''}</dd>
          <dt>Precedence</dt><dd>${s.precedence == null ? 'n/a' : esc(s.precedence)}</dd>
          <dt>Valid from</dt><dd>${fmtDate(s.validFrom)}</dd>
          <dt>Known from</dt><dd>${fmtDate(s.knownFrom)}</dd>
          <dt>Other sources</dt><dd>${s.competing ? esc(s.competing) + ' competing values' : 'None competing'}</dd>`
            : b.attribute === 'entity_name' ? "<dt>Source</dt><dd>The record's name. Names are kept on the record, not as sourced values.</dd>"
            : b.value == null ? '<dt>Source</dt><dd>No value is on file at these dates, so the report shows n/a.</dd>'
            : '<dt>Source</dt><dd>Not found for this value.</dd>'}
          <dt>Read at</dt><dd>As of ${fmtDate(r.dates.asOfDate)}, known ${fmtDate(r.dates.knowledgeDate)}</dd>
        </dl>`;
    } else {
      mark([key], 'pick');
      const inputs = b.inputs.filter((k) => r.bindings[k]);
      document.querySelectorAll('g.marks').forEach(() => {});
      markInputs(inputs);
      aside.innerHTML = `${back}<div class="kind">How it is worked out</div><h3>${esc(b.label)}</h3><div class="value">${esc(b.display)}</div>
        <div class="formula">${esc(b.formula)}</div>
        ${b.rows ? `<p class="hint">Over ${b.rows} records.</p>` : ''}
        ${inputs.length ? `<p class="hint">${inputs.length} inputs, marked on the page. Select one to open it.</p><ul>${inputs.slice(0, 60).map((k) => `<li data-key="${k}">${esc(r.bindings[k].kind === 'attr' ? r.bindings[k].entityName : r.bindings[k].label)}<b>${esc(r.bindings[k].display)}</b><br><span class="hint">${esc(r.bindings[k].label)}</span></li>`).join('')}</ul>${inputs.length > 60 ? `<p class="hint">and ${inputs.length - 60} more.</p>` : ''}` : '<p class="hint">Its inputs are not shown separately.</p>'}`;
      aside.querySelectorAll('li[data-key]').forEach((li) => (li.onclick = () => { state.history.push(key); rail(li.dataset.key); }));
    }
    const bk = $('back');
    if (bk) bk.onclick = () => rail(state.history.pop());
  }

  function markInputs(keys) {
    const want = new Set(keys);
    document.querySelectorAll('text[data-bind]').forEach((t) => {
      if (!want.has(t.dataset.bind)) return;
      const [x, y, w, h] = t.dataset.box.split(',').map(Number);
      const g = t.ownerSVGElement.querySelector('g.marks');
      const rc = document.createElementNS(NS, 'rect');
      rc.setAttribute('class', 'mark');
      rc.setAttribute('x', x - 2); rc.setAttribute('y', y - 1); rc.setAttribute('width', w + 4); rc.setAttribute('height', h + 2);
      rc.setAttribute('fill', '#d5e6f3');
      g.appendChild(rc);
    });
  }

  function drawChecks(entry) {
    const r = state.report;
    const ev = r.events || {};
    const derived = Object.values(r.bindings).filter((b) => b.kind === 'derived');
    const ties = derived.filter((b) => b.label.startsWith('Check:'));
    const unsourced = Object.values(r.bindings).filter((b) => b.kind === 'attr' && !b.source).length;
    const rows = [
      ['Bound figures', Object.keys(r.bindings).length, 'Every figure drawn opens its sources or its formula'],
      ['Worked-out figures', derived.length, 'Totals, shares, ratios and the like'],
      ['Values shown as n/a', entry.notAvailable, entry.notAvailable ? 'Fields with no value on file at these dates' : 'None'],
      ['Values with no source recorded', unsourced, unsourced ? 'Shown, but their source row was not found' : 'None'],
      ...ties.map((t) => [t.label, t.display, t.formula]),
      ['Tables continued', ev.tableContinued || 0, 'Header repeated, caption marked (continued)'],
      ['Groups moved to keep with their rows', ev.groupsMoved || 0, ''],
      ['Text shrunk to fit its frame', ev.shrunk || 0, ev.shrunk ? 'Never below 9pt (12px)' : ''],
      ['Frames that overflow', ev.overflow || 0, ev.overflow ? 'Needs a fix: a fixed frame is too small' : 'None'],
      ['Layout time', `${entry.layoutMs} ms`, ''],
    ];
    $('checks').innerHTML = `<table><thead><tr><th>Check</th><th>Result</th><th>What it means</th></tr></thead><tbody>${rows.map((row) => `<tr><td>${esc(row[0])}</td><td>${esc(row[1])}</td><td>${esc(row[2])}</td></tr>`).join('')}</tbody></table>`;
  }

  function selectTab(tab) {
    state.tab = tab === 'checks' ? 'checks' : 'preview';
    setParam('tab', state.tab === 'preview' ? null : state.tab);
    document.querySelectorAll('#tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === state.tab)));
    $('pages').hidden = state.tab !== 'preview';
    $('checks').hidden = state.tab !== 'checks';
  }
  document.querySelectorAll('#tabs button').forEach((b) => (b.onclick = () => selectTab(b.dataset.tab)));
  if (params().get('zoom')) $('zoom').value = params().get('zoom');
  $('zoom').onchange = () => { setParam('zoom', $('zoom').value === '1' ? null : $('zoom').value); if (state.report) drawPages(); };

  load().catch((e) => { $('pages').innerHTML = `<div class="empty">Could not load the reports: ${esc(e.message)}</div>`; });
})();
