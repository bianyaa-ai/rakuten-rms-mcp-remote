/**
 * In-page, read-only scripts for the Playwright adapter (run as strings so this
 * package needs no DOM typings). They only READ the DOM: no click, no input,
 * no storage/cookie access, no network. The history DOM and download target
 * lookup were checked on the live RMS page; actual downloads are separate.
 *
 * Structure collected: tables (table / role=table / role=grid) -> header rows
 * and data rows -> cell texts and the button/link controls inside each row,
 * with accessible name, visibility and enabled state.
 */
const COLLECT = `
const CTRL = 'button, a[href], [role="button"], [role="link"], input[type="button"], input[type="submit"]';
const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
const roleOf = (el) => {
  const r = (el.getAttribute('role') || '').toLowerCase();
  if (r === 'button' || r === 'link') return r;
  const t = el.tagName.toLowerCase();
  return t === 'a' ? 'link' : (t === 'button' || t === 'input') ? 'button' : 'other';
};
const nameOf = (el) => {
  const al = el.getAttribute('aria-label'); if (al && clean(al)) return clean(al);
  const lb = el.getAttribute('aria-labelledby');
  if (lb) { const t = lb.split(/\\s+/).map((id) => { const e = document.getElementById(id); return e ? e.textContent : ''; }).join(' '); if (clean(t)) return clean(t); }
  if (el.tagName.toLowerCase() === 'input') return clean(el.getAttribute('value'));
  return clean(el.textContent) || clean(el.getAttribute('title'));
};
// RMS renders the history download as an <a> with a click handler and no href.
const rowActions = (row) => Array.from(row.querySelectorAll(CTRL + ', a:not([href])'))
  .filter((el) => el.matches(CTRL) || nameOf(el).normalize('NFKC') === 'ダウンロード')
  .slice(0, 20);
const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
const enabled = (el) => !el.matches(':disabled') && el.getAttribute('aria-disabled') !== 'true';
const info = (el) => ({ role: roleOf(el), name: nameOf(el), visible: visible(el), enabled: enabled(el) });
const TABLE = 'table, [role="table"], [role="grid"]';
const own = (t, el) => el.closest(TABLE) === t;
const collect = () => Array.from(document.querySelectorAll(TABLE)).slice(0, 20).map((t) => {
  const headerRows = []; const rows = [];
  for (const tr of Array.from(t.querySelectorAll('tr, [role="row"]')).filter((e) => own(t, e)).slice(0, 500)) {
    const cells = Array.from(tr.children).filter((c) => /^(td|th)$/i.test(c.tagName) || /^(cell|gridcell|columnheader|rowheader)$/.test(c.getAttribute('role') || ''));
    if (cells.length === 0) continue;
    const isHead = !!tr.closest('thead') || cells.every((c) => c.tagName.toLowerCase() === 'th' || c.getAttribute('role') === 'columnheader');
    if (isHead) headerRows.push({ cells: cells.map((c) => clean(c.innerText || c.textContent)), el: tr });
    else rows.push({ cells: cells.map((c) => clean(c.innerText || c.textContent)), el: tr, actions: rowActions(tr) });
  }
  return { headerRows, rows };
});
`;

export const SNAPSHOT_JS = `(() => { ${COLLECT}
  return {
    url: location.href,
    controls: Array.from(document.querySelectorAll(CTRL)).slice(0, 300).map(info),
    tables: collect().map((t) => ({
      headerRows: t.headerRows.map((h) => h.cells),
      rows: t.rows.map((r) => ({ cells: r.cells, actions: r.actions.map(info) }))
    }))
  };
})()`;

/** Returns the one control element for a RowRef, or null if the row no longer matches. */
export const resolveJs = (ref: { table: number; row: number; action: number; expectedCells: string[] }) => `(() => { ${COLLECT}
  const ref = ${JSON.stringify(ref)};
  const t = collect()[ref.table]; const r = t && t.rows[ref.row];
  if (!r || JSON.stringify(r.cells) !== JSON.stringify(ref.expectedCells)) return null;
  const actions = r.actions.filter((el) => nameOf(el).normalize('NFKC') === 'ダウンロード');
  const target = r.actions[ref.action];
  if (actions.length !== 1 || actions[0] !== target) return null;
  const control = info(target);
  return control.role !== 'other' && control.visible && control.enabled ? target : null;
})()`;

/**
 * READ-ONLY form inspection (static labels only). Never reads input values, option values, hrefs, HTML,
 * cookies or storage; never clicks or types. Returns control tag/type/role, an accessible label, visibility,
 * enabled state, and for <select> the option LABELS. password / hidden / file inputs are skipped entirely.
 * Not verified against the live page.
 */
export const INSPECT_JS = `(() => { ${COLLECT}
  const SKIP = ['password', 'hidden', 'file'];
  const ITEMS = 'button, a, input, select, textarea, [role="button"], [role="tab"], [role="radio"], [role="checkbox"], [role="combobox"], [role="listbox"], [role="option"], [role="switch"], [role="menuitem"]';
  const labelOf = (el) => {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    const al = el.getAttribute('aria-label'); if (al && clean(al)) return clean(al);
    const lb = el.getAttribute('aria-labelledby');
    if (lb) { const t = lb.split(/\\s+/).map((id) => { const e = document.getElementById(id); return e ? e.textContent : ''; }).join(' '); if (clean(t)) return clean(t); }
    if (el.id) { const l = document.querySelector('label[for="' + el.id.replace(/"/g, '') + '"]'); if (l && clean(l.textContent)) return clean(l.textContent); }
    const wrap = el.closest('label'); if (wrap && tag === 'input' && clean(wrap.textContent)) return clean(wrap.textContent);
    if (tag === 'input' && (type === 'button' || type === 'submit' || type === 'reset')) return clean(el.getAttribute('value'));
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return clean(el.getAttribute('placeholder')) || clean(el.getAttribute('title')) || clean(el.getAttribute('name'));
    return clean(el.textContent) || clean(el.getAttribute('title'));
  };
  const items = [];
  for (const el of Array.from(document.querySelectorAll(ITEMS)).slice(0, 400)) {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (tag === 'input' && SKIP.includes(type)) continue;
    const item = { tag, type, role: (el.getAttribute('role') || '').toLowerCase(), label: labelOf(el), visible: visible(el), enabled: enabled(el) };
    if (tag === 'select') item.options = Array.from(el.options).slice(0, 100).map((o) => clean(o.textContent));
    items.push(item);
  }
  return { url: location.origin + location.pathname, controls: Array.from(document.querySelectorAll(CTRL)).slice(0, 300).map(info), items };
})()`;
