'use strict';

// Run inspector beside the editor, like the run page of Power Automate: the flow's actions with their status in
// this run, the values of the variables, and the inputs / outputs of the action clicked. Updated live while
// the run goes on.

const vscode = require('vscode');
const crypto = require('crypto');
const { valueHtml, esc, short } = require('./flow-result');

const STATUS = {
  Succeeded: ['ok', '<path d="m3.5 8.5 3 3 6-7"/>'],
  Failed: ['ko', '<path d="m4.5 4.5 7 7M11.5 4.5l-7 7"/>'],
  TimedOut: ['ko', '<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.2l2 1.3"/>'],
  Cancelled: ['off', '<circle cx="8" cy="8" r="5.5"/><path d="m4.2 11.8 7.6-7.6"/>'],
  Skipped: ['off', '<path d="M3 8h8M8.5 5l3 3-3 3M13 4v8"/>'],
  Running: ['busy', '<path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v2.5h-2.5"/>'],
  Waiting: ['busy', '<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.2l2 1.3"/>'],
};
const icon = (st) => {
  const s = STATUS[st];
  return s ? `<svg class="st ${s[0]}" viewBox="0 0 16 16">${s[1]}</svg>` : '<svg class="st" viewBox="0 0 16 16"></svg>';
};
const secs = (a, b) => (a && b ? Math.max(0, Math.round((new Date(b) - new Date(a)) / 100) / 10) : null);

class RunPanel {
  /** handlers: action(name), pick(), resubmit(), cancel(), json(name), test(name) */
  constructor(handlers) {
    this.handlers = handlers;
    this.panel = null;
    this.model = null;
  }

  get open() {
    return !!this.panel;
  }

  show(model, { preserveFocus = false } = {}) {
    this.model = model;
    if (!this.panel) {
      this.panel = vscode.window.createWebviewPanel('powerappsBridge.flowRun', vscode.l10n.t('Run inspector'), { viewColumn: vscode.ViewColumn.Beside, preserveFocus }, { enableScripts: true });
      this.panel.onDidDispose(() => (this.panel = null));
      this.panel.webview.onDidReceiveMessage((m) => {
        const h = this.handlers[m.type];
        if (h) h(m.name);
      });
    } else if (!preserveFocus) this.panel.reveal(undefined, true);
    this.render();
  }

  update(patch) {
    if (!this.panel || !this.model) return;
    Object.assign(this.model, patch);
    this.render();
  }

  render() {
    const m = this.model;
    const T = (s, ...a) => esc(vscode.l10n.t(s, ...a));
    const st = (x) => esc(m.statusText(x));
    const run = m.run || {};
    const nonce = crypto.randomBytes(16).toString('base64');
    this.panel.title = vscode.l10n.t('Run: {0}', m.flowName || '');

    // Left: the actions, as in the tab (logos, branches), with their status in this run.
    const rows = (m.rows || [])
      .map((r) => {
        const pad = 6 + (r.level - 1) * 14;
        if (r.group) return `<div class="row grp" style="padding-left:${pad}px">${esc(r.name)}</div>`;
        const logo = r.api && m.icons && m.icons[r.api] ? `<img class="logo" src="${m.icons[r.api]}" alt="">` : '<span class="dot"></span>';
        const cls = ['row', r.id === m.selected ? 'sel' : '', /Failed|TimedOut/.test(r.run || '') ? 'fail' : '', r.run === 'Skipped' ? 'skip' : ''].join(' ');
        return `<div class="${cls}" data-name="${esc(r.id)}" style="padding-left:${pad}px" title="${esc(r.label || '')}">${icon(r.run)}${logo}<span class="nm">${esc(r.name)}</span></div>`;
      })
      .join('');

    // Variables.
    let vars;
    if (m.variables === undefined) vars = `<div class="muted">${T('Reading…')}</div>`;
    else if (!m.variables || !m.variables.length) vars = `<div class="muted">${T('No variable in this flow.')}</div>`;
    else {
      vars = `<table><thead><tr><th>${T('Variable')}</th><th>${T('Value')}</th><th>${T('Last set by')}</th></tr></thead><tbody>${m.variables
        .map((v) => {
          const text = v.value === undefined ? '' : typeof v.value === 'string' ? v.value : JSON.stringify(v.value);
          return `<tr><td><b>${esc(v.name)}</b> <span class="muted">${esc(v.type || '')}</span></td><td class="val" title="${esc(short(text, 2000))}">${esc(short(text, 160))}</td><td class="muted">${esc((v.setBy || '').replace(/_/g, ' '))}${v.changes > 1 ? ` ×${v.changes}` : ''}</td></tr>`;
        })
        .join('')}</tbody></table>`;
    }

    // Parameters (environment variables): same in every run.
    let params = '';
    if (m.parameters && m.parameters.length) {
      params = `<h4>${T('Parameters')}</h4><table><thead><tr><th>${T('Parameter')}</th><th>${T('Value')}</th><th>${T('Source')}</th></tr></thead><tbody>${m.parameters
        .map((p) => {
          const text = p.value === undefined ? '' : typeof p.value === 'string' ? p.value : JSON.stringify(p.value);
          return `<tr><td title="${esc(p.description || '')}"><b>${esc(p.name)}</b></td><td class="val" title="${esc(short(text, 2000))}">${esc(short(text, 160))}</td><td class="muted">${p.source === 'environment' ? T('environment') : T('default')}</td></tr>`;
        })
        .join('')}</tbody></table>`;
    }

    // Right: the action clicked.
    let detail = `<div class="muted hint">${T('Click an action on the left to see its inputs and outputs in this run.')}</div>`;
    if (m.selected) {
      const d = m.detail;
      const head = (m.rows || []).find((r) => r.id === m.selected) || { name: m.selected };
      let inner;
      if (!d) inner = `<div class="muted">${T('Reading…')}</div>`;
      else if (d.error && !d.status) inner = `<div class="err">${esc(d.error)}</div>`;
      else {
        const errMsg = d.error && (d.error.message || d.error.code || (typeof d.error === 'string' ? d.error : ''));
        const dur = secs(d.startTime, d.endTime);
        inner = `<div class="meta">${icon(d.status)} <b>${st(d.status)}</b>${d.code && d.code !== d.status ? ` · ${esc(d.code)}` : ''}${dur != null ? ` · ${dur} s` : ''}${d.repetitions ? ` · ${T('{0} repetitions', d.repetitions)}` : ''}</div>
${errMsg ? `<div class="err">${esc(errMsg)}</div>` : ''}
<details open><summary>${T('Outputs')}</summary>${valueHtml(d.outputs && d.outputs.body !== undefined && Object.keys(d.outputs).length <= 3 ? d.outputs.body : d.outputs, { empty: vscode.l10n.t('empty list'), countLabel: (n) => vscode.l10n.t('{0} item(s)', n) }) || `<div class="muted">${T('none')}</div>`}</details>
<details${errMsg ? ' open' : ''}><summary>${T('Inputs')}</summary>${valueHtml(d.inputs, { countLabel: (n) => vscode.l10n.t('{0} item(s)', n) }) || `<div class="muted">${T('none')}</div>`}</details>`;
      }
      detail = `<div class="dhead"><h3>${esc(head.name)}</h3><span class="muted">${esc(head.label || '')}</span><span class="sp"></span>
<button data-do="json" data-name="${esc(m.selected)}">${T('Open the JSON')}</button>${head.api && !head.trigger ? `<button data-do="test" data-name="${esc(m.selected)}">${T('Test alone')}</button>` : ''}</div>${inner}`;
    }

    const live = /Running|Waiting/.test(run.status || '');
    const dur = secs(run.startTime, run.endTime);
    this.panel.webview.html = `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'">
<style>
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 0; margin: 0; }
  .top { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 8px 12px; border-bottom: 1px solid var(--vscode-panel-border, #8884); position: sticky; top: 0; background: var(--vscode-editor-background); z-index: 2; }
  .badge { padding: 2px 9px; border-radius: 999px; font-weight: 600; font-size: 12px; color: #fff; background: var(--muted-bg, #888); }
  .badge.ok { background: var(--vscode-testing-iconPassed, #388a34); } .badge.ko { background: var(--vscode-errorForeground, #d33); } .badge.busy { background: var(--vscode-charts-blue, #3794ff); }
  .muted { color: var(--vscode-descriptionForeground); font-size: 12px; }
  .sp { flex: 1; }
  button { border: 0; border-radius: 2px; padding: 3px 9px; cursor: pointer; color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); font: inherit; font-size: 12px; }
  button:hover { filter: brightness(1.15); }
  .grid { display: grid; grid-template-columns: minmax(180px, 32%) 1fr; min-height: calc(100vh - 42px); }
  .left { border-right: 1px solid var(--vscode-panel-border, #8884); overflow: auto; padding: 4px 0; max-height: calc(100vh - 42px); position: sticky; top: 42px; }
  .row { display: flex; align-items: center; gap: 5px; height: 22px; padding-right: 8px; cursor: pointer; white-space: nowrap; }
  .row:hover { background: var(--vscode-list-hoverBackground); }
  .row.sel { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); }
  .row.grp { color: var(--vscode-descriptionForeground); font-size: 11.5px; cursor: default; }
  .row.grp:hover { background: none; }
  .row.fail .nm { color: var(--vscode-errorForeground); }
  .row.skip { opacity: .55; }
  .nm { overflow: hidden; text-overflow: ellipsis; }
  .logo { width: 14px; height: 14px; border-radius: 3px; flex: none; }
  .dot { width: 6px; height: 6px; margin: 0 4px; border-radius: 50%; background: var(--vscode-descriptionForeground); flex: none; opacity: .6; }
  svg.st { width: 13px; height: 13px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  svg.st.ok { color: var(--vscode-testing-iconPassed, #73c991); } svg.st.ko { color: var(--vscode-errorForeground); }
  svg.st.off { color: var(--vscode-descriptionForeground); } svg.st.busy { color: var(--vscode-charts-blue, #3794ff); }
  .right { padding: 8px 14px; min-width: 0; }
  h3 { margin: 0; font-size: 14px; } h4 { margin: 14px 0 6px; font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--vscode-descriptionForeground); }
  .dhead { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 4px; }
  .meta { display: flex; align-items: center; gap: 6px; margin: 8px 0; }
  details { margin: 6px 0; } summary { cursor: pointer; font-weight: 600; padding: 3px 0; }
  table { border-collapse: collapse; width: 100%; font-size: 12px; }
  th, td { text-align: left; padding: 3px 8px; border-bottom: 1px solid var(--vscode-panel-border, #8883); white-space: nowrap; }
  td.val { white-space: normal; word-break: break-word; font-family: var(--vscode-editor-font-family); }
  th { background: var(--vscode-editor-background); font-weight: 600; }
  .wrap { overflow: auto; max-height: 50vh; border: 1px solid var(--vscode-panel-border, #8884); }
  .count { font-size: 11px; color: var(--vscode-descriptionForeground); margin: 2px 0; }
  pre { font-family: var(--vscode-editor-font-family); font-size: 12px; background: var(--vscode-textCodeBlock-background); padding: 8px; overflow: auto; max-height: 50vh; margin: 4px 0; white-space: pre-wrap; word-break: break-word; }
  .err { border-left: 3px solid var(--vscode-errorForeground); background: color-mix(in srgb, var(--vscode-errorForeground) 12%, transparent); padding: 6px 10px; margin: 6px 0; white-space: pre-wrap; }
  .hint { margin-top: 10px; }
</style></head><body>
<div class="top">
  <span class="badge ${run.status === 'Succeeded' ? 'ok' : live ? 'busy' : 'ko'}">${st(run.status)}</span>
  <b>${esc(m.flowName || '')}</b>
  <span class="muted">${run.startTime ? esc(new Date(run.startTime).toLocaleString()) : ''}${dur != null ? ` · ${dur} s` : ''}${live ? ' · ' + T('updated live') : ''}</span>
  <span class="sp"></span>
  <button data-do="pick">${T('Other run…')}</button>
  ${live ? `<button data-do="cancel">${T('Cancel the run')}</button>` : `<button data-do="resubmit">${T('Resubmit')}</button>`}
</div>
<div class="grid">
  <div class="left" id="left">${rows}</div>
  <div class="right">
    ${run.error ? `<div class="err">${esc(typeof run.error === 'string' ? run.error : run.error.message || '')}</div>` : ''}
    <h4>${T('Variables')}</h4>${vars}
    ${params}
    <h4>${T('Action')}</h4>${detail}
  </div>
</div>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const left = document.getElementById('left');
  const st = vscode.getState() || {};
  if (st.scroll) left.scrollTop = st.scroll;
  left.addEventListener('scroll', () => vscode.setState({ scroll: left.scrollTop }));
  document.querySelectorAll('.row[data-name]').forEach((r) => (r.onclick = () => vscode.postMessage({ type: 'action', name: r.dataset.name })));
  document.querySelectorAll('button[data-do]').forEach((b) => (b.onclick = () => vscode.postMessage({ type: b.dataset.do, name: b.dataset.name })));
</script></body></html>`;
  }
}

module.exports = { RunPanel };
