'use strict';

// Panel beside the editor that shows the result of testing one action: status, request, and the answer
// as a table (lists such as SharePoint items) or as formatted JSON.

const vscode = require('vscode');
const crypto = require('crypto');

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const MAX_ROWS = 200;
const MAX_COLS = 12;

/** The list inside an answer: the answer itself, or its "value" / "d.results" / single array property. */
function listOf(body) {
  if (Array.isArray(body)) return body;
  if (!body || typeof body !== 'object') return null;
  if (Array.isArray(body.value)) return body.value;
  if (body.d && Array.isArray(body.d.results)) return body.d.results;
  const arrays = Object.values(body).filter(Array.isArray);
  return arrays.length === 1 ? arrays[0] : null;
}

/** Columns worth showing: keys of the first items, without OData / internal ones, most filled first. */
function columnsOf(items) {
  const count = new Map();
  for (const it of items.slice(0, 50)) {
    if (!it || typeof it !== 'object') continue;
    for (const [k, v] of Object.entries(it)) {
      if (/^(@odata|odata\.|\{|__)/i.test(k) || /@odata\./i.test(k)) continue;
      if (v === null || v === '' || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length)) continue;
      count.set(k, (count.get(k) || 0) + 1);
    }
  }
  const first = ['ID', 'Id', 'id', 'Title', 'Subject', 'Name', 'name', 'DisplayName', 'displayName'];
  return [...count.keys()]
    .sort((a, b) => (first.includes(b) ? 1 : 0) - (first.includes(a) ? 1 : 0) || count.get(b) - count.get(a))
    .slice(0, MAX_COLS);
}

/** A cell: plain values as they are, people / choices / lookups by their readable field. */
function cell(v) {
  if (v === null || v === undefined) return '';
  if (typeof v !== 'object') return String(v);
  if (Array.isArray(v)) return v.map(cell).join(', ');
  for (const k of ['Value', 'DisplayName', 'displayName', 'Title', 'Email', 'Name', 'name', 'address']) if (v[k] != null && typeof v[k] !== 'object') return String(v[k]);
  return JSON.stringify(v);
}

function decodePath(p) {
  try {
    return decodeURIComponent(decodeURIComponent(p));
  } catch {
    return p;
  }
}

function short(s, n) {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

class ResultPanel {
  constructor({ onRerun, onOpenJson }) {
    this.panel = null;
    this.onRerun = onRerun;
    this.onOpenJson = onOpenJson;
    this.result = null;
  }

  show(result, { preserveFocus = false } = {}) {
    this.result = result;
    if (!this.panel) {
      this.panel = vscode.window.createWebviewPanel('powerappsBridge.flowTest', vscode.l10n.t('Test'), { viewColumn: vscode.ViewColumn.Beside, preserveFocus }, { enableScripts: true, retainContextWhenHidden: false });
      this.panel.onDidDispose(() => (this.panel = null));
      this.panel.webview.onDidReceiveMessage((m) => {
        if (!this.result) return;
        if (m.type === 'rerun') this.onRerun(this.result.action);
        if (m.type === 'json') this.onOpenJson(this.result);
      });
    } else if (!preserveFocus) this.panel.reveal(undefined, false);
    this.panel.title = vscode.l10n.t('Test: {0}', (result.action || '').replace(/_/g, ' '));
    this.panel.webview.html = this.html(result);
  }

  busy(action) {
    if (this.panel) this.panel.webview.postMessage({ type: 'busy', text: vscode.l10n.t('Testing {0}…', action.replace(/_/g, ' ')) });
  }

  html(r) {
    const nonce = crypto.randomBytes(16).toString('base64');
    const T = (s, ...a) => esc(vscode.l10n.t(s, ...a));
    const ok = r.ok;
    const status = r.error && !r.status ? T('error') : `HTTP ${esc(r.status)}`;
    const req = r.request || {};
    const q = Object.entries(req.queries || {});
    let body = '';
    if (r.error && r.response === undefined) {
      body = `<div class="err">${esc(r.error)}</div>`;
    } else {
      const items = listOf(r.response);
      if (!ok) {
        const msg = r.response && r.response.error ? r.response.error.message || r.response.error.code : r.response && r.response.message;
        if (msg) body += `<div class="err">${esc(msg)}</div>`;
      }
      if (items) {
        if (!items.length) {
          body += `<div class="empty"><b>${T('No item')}</b><br>${T('The operation answered with an empty list.')}${
            q.length ? `<br>${T('Parameters used:')}<ul>${q.map(([k, v]) => `<li><code>${esc(k)}</code> = <code>${esc(v)}</code></li>`).join('')}</ul>` : ''
          }</div>`;
        } else if (items.every((x) => x === null || typeof x !== 'object')) {
          body += `<div class="count">${T('{0} item(s)', items.length)}</div><ul>${items.slice(0, MAX_ROWS).map((x) => `<li>${esc(String(x))}</li>`).join('')}</ul>`;
        } else {
          const cols = columnsOf(items);
          body += `<div class="count">${T('{0} item(s)', items.length)}${items.length > MAX_ROWS ? ' · ' + T('first {0} shown', MAX_ROWS) : ''}</div>
<div class="wrap"><table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${items
            .slice(0, MAX_ROWS)
            .map((it, i) => `<tr data-i="${i}">${cols.map((c) => { const v = cell(it && it[c]); return `<td title="${esc(short(v, 500))}">${esc(short(v, 80))}</td>`; }).join('')}</tr>`)
            .join('')}</tbody></table></div>
<details id="one"><summary>${T('Selected item (all fields)')}</summary><pre id="onepre">${T('Click a row.')}</pre></details>`;
        }
      }
      if (!items || !ok) {
        const text = r.response === undefined ? '' : typeof r.response === 'string' ? r.response : JSON.stringify(r.response, null, 2);
        if (text) body += `<pre>${esc(text.length > 200000 ? text.slice(0, 200000) + '\n…' : text)}</pre>`;
      }
    }
    const items = listOf(r.response) || [];
    const data = JSON.stringify(items.slice(0, MAX_ROWS)).replace(/</g, '\\u003c');
    const when = r.at ? new Date(r.at).toLocaleTimeString() : '';
    return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'">
<style>
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 10px 14px; }
  .head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 8px; }
  .badge { padding: 2px 9px; border-radius: 999px; font-weight: 600; font-size: 12px; color: #fff; background: ${ok ? 'var(--vscode-testing-iconPassed, #388a34)' : 'var(--vscode-errorForeground, #d33)'}; }
  h2 { font-size: 14px; margin: 0; }
  .muted { color: var(--vscode-descriptionForeground); font-size: 12px; }
  .bar { margin-left: auto; display: flex; gap: 6px; }
  button { border: 0; border-radius: 2px; padding: 4px 10px; cursor: pointer; color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); font: inherit; }
  button.primary { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
  button:hover { filter: brightness(1.15); }
  .req { font-family: var(--vscode-editor-font-family); font-size: 12px; color: var(--vscode-descriptionForeground); word-break: break-all; margin-bottom: 10px; }
  .count { font-weight: 600; margin: 6px 0; }
  .wrap { overflow: auto; max-height: 60vh; border: 1px solid var(--vscode-panel-border, #8884); }
  table { border-collapse: collapse; width: 100%; font-size: 12px; }
  th, td { text-align: left; padding: 3px 8px; border-bottom: 1px solid var(--vscode-panel-border, #8883); white-space: nowrap; }
  th { position: sticky; top: 0; background: var(--vscode-editor-background); font-weight: 600; }
  tr:hover td { background: var(--vscode-list-hoverBackground); cursor: pointer; }
  tr.sel td { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); }
  pre { font-family: var(--vscode-editor-font-family); font-size: 12px; background: var(--vscode-textCodeBlock-background); padding: 8px; overflow: auto; max-height: 60vh; }
  .err { border-left: 3px solid var(--vscode-errorForeground); background: color-mix(in srgb, var(--vscode-errorForeground) 12%, transparent); padding: 8px 10px; margin: 6px 0; white-space: pre-wrap; }
  .empty { border-left: 3px solid var(--vscode-charts-yellow, #cca700); background: color-mix(in srgb, var(--vscode-charts-yellow, #cca700) 10%, transparent); padding: 8px 10px; }
  code { font-family: var(--vscode-editor-font-family); }
  #busy { display: none; }
  body.busy #busy { display: inline; }
  body.busy .content { opacity: .4; }
</style></head><body>
<div class="head">
  <span class="badge">${ok ? 'OK' : T('Failed')} · ${status}</span>
  <h2>${esc((r.action || '').replace(/_/g, ' '))}</h2>
  <span class="muted">${esc(r.summary || r.operation || '')}${when ? ' · ' + esc(when) : ''}${r.via ? ' · ' + esc(r.via) : ''}</span>
  <span class="muted" id="busy"></span>
  <span class="bar"><button class="primary" id="rerun">${T('Run again')}</button><button id="json">${T('Open the JSON')}</button></span>
</div>
${req.method ? `<div class="req">${esc(req.method)} ${esc(decodePath(req.path || ''))}${q.length ? '?' + esc(q.map(([k, v]) => `${k}=${v}`).join('&')) : ''}</div>` : ''}
<div class="content">${body}</div>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const items = ${data};
  document.getElementById('rerun').onclick = () => vscode.postMessage({ type: 'rerun' });
  document.getElementById('json').onclick = () => vscode.postMessage({ type: 'json' });
  document.querySelectorAll('tbody tr').forEach((tr) => tr.onclick = () => {
    document.querySelectorAll('tr.sel').forEach((x) => x.classList.remove('sel'));
    tr.classList.add('sel');
    document.getElementById('onepre').textContent = JSON.stringify(items[+tr.dataset.i], null, 2);
    document.getElementById('one').open = true;
  });
  window.addEventListener('message', (e) => {
    if (e.data.type === 'busy') { document.body.classList.add('busy'); document.getElementById('busy').textContent = e.data.text; }
  });
</script></body></html>`;
  }
}

/** A value as HTML: a table for a list of records, a list for a list of values, else formatted JSON. */
function valueHtml(value, { maxRows = MAX_ROWS, empty = '', countLabel = (n) => String(n) } = {}) {
  const items = listOf(value);
  if (items && !items.length) return `<div class="muted">${esc(empty || '[ ]')}</div>`;
  if (items && items.every((x) => x && typeof x === 'object' && !Array.isArray(x))) {
    const cols = columnsOf(items);
    if (cols.length) {
      return `<div class="count">${esc(countLabel(items.length))}</div><div class="wrap"><table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${items
        .slice(0, maxRows)
        .map((it) => `<tr>${cols.map((c) => { const v = cell(it[c]); return `<td title="${esc(short(v, 500))}">${esc(short(v, 80))}</td>`; }).join('')}</tr>`)
        .join('')}</tbody></table></div>`;
    }
  }
  if (value === undefined) return '';
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return `<pre>${esc(text.length > 100000 ? text.slice(0, 100000) + '\n…' : text)}</pre>`;
}

module.exports = { ResultPanel, listOf, columnsOf, cell, valueHtml, esc, short };
