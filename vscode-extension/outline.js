'use strict';

// "Application" side bar view: the app's screens and controls. A webview rather than a tree view so it can
// carry a summary, an inline filter with highlighting, type glyphs, error counts, hover actions and empty
// states with real buttons. Right-click menus still come from package.json (menus › webview/context).

const vscode = require('vscode');
const crypto = require('crypto');
const { typeIconScript, escapeHtml: esc, uiLanguage, l10nScript } = require('./ui-icons');

class Outline {
  /**
   * @param {object} deps
   *   state() -> payload (see extension.js outlineState), select(name)
   */
  constructor(deps) {
    this.deps = deps;
    this.view = null;
    this.timer = null;
    this.badge = undefined;
  }

  get visible() {
    return !!this.view && this.view.visible;
  }

  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [] };
    this.defaultTitle = view.title;
    view.webview.html = this.page();
    view.badge = this.badge;
    view.webview.onDidReceiveMessage((m) => this.onMessage(m));
    view.onDidChangeVisibility(() => this.visible && this.post());
    view.onDidDispose(() => (this.view = null));
  }

  setBadge(badge) {
    this.badge = badge;
    if (this.view) this.view.badge = badge;
  }

  onMessage(m) {
    switch (m.type) {
      case 'ready':
        if (m.tab) this.setTab(m.tab);
        return this.flush();
      case 'tab':
        return this.setTab(m.tab);
      case 'select':
        return this.deps.select(m.name);
      case 'command':
        return vscode.commands.executeCommand(m.command, ...(m.args || []));
      case 'open':
        return vscode.env.openExternal(vscode.Uri.parse(m.url));
    }
  }

  /** "Power Apps" or "Power Automate" tab: the Control view and the title buttons follow it. */
  setTab(tab) {
    this.tab = tab === 'flow' ? 'flow' : 'apps';
    vscode.commands.executeCommand('setContext', 'powerappsBridge.tab', this.tab);
    if (this.view) this.view.title = this.tab === 'flow' ? 'Power Automate' : this.defaultTitle;
    if (this.deps.onTab) this.deps.onTab(this.tab); // the status bar follows the tab when both are connected
    this.flush();
  }

  post() {
    if (!this.view) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 60);
  }

  flush() {
    if (!this.view || !this.view.visible) return;
    const s = this.deps.state();
    this.view.description = (this.tab === 'flow' ? s.flow && s.flow.name : s.screen) || undefined;
    this.view.webview.postMessage({ type: 'state', ...s });
  }

  focusFilter() {
    if (this.view) {
      this.view.show(false);
      this.view.webview.postMessage({ type: 'focusFilter' });
    }
  }

  page() {
    const nonce = crypto.randomBytes(16).toString('base64');
    const csp = ["default-src 'none'", "style-src 'unsafe-inline'", 'img-src data:', `script-src 'nonce-${nonce}'`].join('; ');
    const lang = uiLanguage(vscode);
    const T = {
      search: vscode.l10n.t('Search for a control'),
      filterTitle: vscode.l10n.t('Filter by name or type (shortcut: /)'),
      reveal: vscode.l10n.t('Show the selected control'),
      collapse: vscode.l10n.t('Collapse all'),
      tree: vscode.l10n.t('Screens and controls'),
      stopped: vscode.l10n.t('Server stopped'),
      stoppedText: vscode.l10n.t('The port may already be in use by another VS Code window.'),
      restart: vscode.l10n.t('Restart the server'),
      showLog: vscode.l10n.t('Show the log'),
      waiting: vscode.l10n.t('Waiting for Power Apps Studio'),
      openPowerApps: vscode.l10n.t('Open Power Apps'),
      gettingStarted: vscode.l10n.t('Getting started'),
      log: vscode.l10n.t('Log'),
      step1: vscode.l10n.t('Install the "Power Apps X VS Code" browser extension.'),
      step2: vscode.l10n.t('Open your canvas app for editing in Studio.'),
      step3: vscode.l10n.t('Select a control: its formula opens here.'),
      loading: vscode.l10n.t('Loading the app…'),
      loadingText: vscode.l10n.t('Reading screens and controls from Studio.'),
      emptyTree: vscode.l10n.t('Empty tree view'),
      emptyTreeText: vscode.l10n.t(
        'Studio is connected but its Tree view panel is not shown. Open it in Studio, then reload.'
      ),
      reload: vscode.l10n.t('Reload'),
      screen: vscode.l10n.t('{0} screen'),
      screens: vscode.l10n.t('{0} screens'),
      control: vscode.l10n.t('{0} control'),
      controls: vscode.l10n.t('{0} controls'),
      offline: vscode.l10n.t('offline'),
      error: vscode.l10n.t('{0} error'),
      errors: vscode.l10n.t('{0} errors'),
      problems: vscode.l10n.t('Open the Problems view'),
      openProperty: vscode.l10n.t('Open a property…'),
      showInPreview: vscode.l10n.t('Show in the preview'),
      groupTitle: vscode.l10n.t('Controls opened during the session but missing from the loaded tree view'),
      formulaErrors: vscode.l10n.t('{0} formula(s) with errors'),
      defaultName: vscode.l10n.t('Default name: right-click › Rename'),
      noMatch: vscode.l10n.t('No control matches "{0}".'),
      tabs: vscode.l10n.t('Power Apps or Power Automate'),
      flowSearch: vscode.l10n.t('Search for an action'),
      flowWaiting: vscode.l10n.t('Waiting for Power Automate'),
      flowStep1: vscode.l10n.t('Open a cloud flow in the Power Automate designer (browser extension active).'),
      flowStep2: vscode.l10n.t('Select an action: its parameters open here, and edits go back live.'),
      flowStep3: vscode.l10n.t('The whole flow is written to .powerautomate/: saving flow.json saves the flow.'),
      openPowerAutomate: vscode.l10n.t('Open Power Automate'),
      newFlowFile: vscode.l10n.t('New flow file'),
      action: vscode.l10n.t('{0} action'),
      actions: vscode.l10n.t('{0} actions'),
      openFlowFile: vscode.l10n.t('Open flow.json'),
      noAction: vscode.l10n.t('No action matches "{0}".'),
      trigger: vscode.l10n.t('trigger'),
      runFlow: vscode.l10n.t('Test run (asks for confirmation)'),
      runHistory: vscode.l10n.t('Run history'),
      lastRun: vscode.l10n.t('last run: {0}'),
      runStatus: {
        Succeeded: vscode.l10n.t('succeeded'),
        Failed: vscode.l10n.t('failed'),
        Running: vscode.l10n.t('running'),
        Waiting: vscode.l10n.t('waiting'),
        Cancelled: vscode.l10n.t('cancelled'),
        TimedOut: vscode.l10n.t('timed out'),
        Skipped: vscode.l10n.t('skipped'),
      },
      runShown: vscode.l10n.t('Run of {0}'),
      runShownTitle: vscode.l10n.t('Status of each action in this run'),
      pickRun: vscode.l10n.t('Show another run'),
      resubmit: vscode.l10n.t('Run again with the same trigger data'),
      cancelRun: vscode.l10n.t('Cancel the run'),
      clearRun: vscode.l10n.t('Hide the run'),
      runDetails: vscode.l10n.t('Inputs and outputs in this run'),
      openInspector: vscode.l10n.t('Open the run inspector (variables, inputs and outputs)'),
      testAction: vscode.l10n.t('Test this action alone (asks before changing anything)'),
      failedCount: vscode.l10n.t('{0} failed'),
      justNow: vscode.l10n.t('just now'),
      minutesAgo: vscode.l10n.t('{0} min ago'),
      hoursAgo: vscode.l10n.t('{0} h ago'),
      daysAgo: vscode.l10n.t('{0} d ago'),
      triggerTitle: vscode.l10n.t('Trigger'),
      flowOff: vscode.l10n.t('turned off'),
      flowOffTitle: vscode.l10n.t('The flow is turned off: "state": "Started" in flow.json turns it on'),
      runAfterTitle: vscode.l10n.t('Runs only when the previous action ends this way'),
      off: vscode.l10n.t('Turned off'),
      offText: vscode.l10n.t('Nothing is loaded: the local server is stopped, nothing is received from the browser extension and nothing is sent to it.'),
      turnOn: vscode.l10n.t('Turn on'),
      powerTitle: vscode.l10n.t('On: linked to the browser extension. Off: nothing is loaded, received or sent.'),
    };
    return /* html */ `<!doctype html>
<html lang="${esc(lang)}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root {
    --muted: var(--vscode-descriptionForeground);
    --line: var(--vscode-sideBarSectionHeader-border, var(--vscode-widget-border, #8883));
    --accent: var(--vscode-focusBorder);
    --err: var(--vscode-errorForeground);
    --guide: var(--vscode-tree-indentGuidesStroke, #8885);
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { font: var(--vscode-font-size) var(--vscode-font-family); color: var(--vscode-foreground); background: transparent; user-select: none; }
  svg { width: 16px; height: 16px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
  button { font: inherit; color: inherit; }
  [hidden] { display: none !important; }

  .top { position: sticky; top: 0; z-index: 2; display: grid; gap: 6px; padding: 8px 12px; background: var(--vscode-sideBar-background); border-bottom: 1px solid var(--line); }
  .sum { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--muted); min-height: 18px; }
  .pill { display: inline-flex; align-items: center; gap: 4px; padding: 0 7px; border-radius: 999px; font-size: 11px; line-height: 16px; border: 0; cursor: pointer;
    background: color-mix(in srgb, var(--err) 18%, transparent); color: var(--err); }
  .pill:hover { background: color-mix(in srgb, var(--err) 28%, transparent); }
  .pill i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
  .spin { width: 12px; height: 12px; border-radius: 50%; border: 1.5px solid var(--muted); border-right-color: transparent; animation: spin .8s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .bar { display: flex; gap: 4px; align-items: center; }
  .search { position: relative; flex: 1; min-width: 0; display: flex; align-items: center; height: 24px; border-radius: 4px;
    background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, transparent); }
  .search:focus-within { outline: 1px solid var(--accent); outline-offset: -1px; }
  .search svg { position: absolute; left: 6px; width: 14px; height: 14px; color: var(--muted); }
  .search input { width: 100%; height: 100%; border: 0; outline: 0; padding: 0 6px 0 25px; background: transparent; color: inherit; font: inherit; }
  .search input::placeholder { color: var(--vscode-input-placeholderForeground); }
  .ib { display: inline-grid; place-items: center; width: 24px; height: 24px; flex: none; border: 0; border-radius: 4px; background: transparent; cursor: pointer; color: var(--vscode-icon-foreground, var(--vscode-foreground)); }
  .ib:hover { background: var(--vscode-toolbar-hoverBackground); }
  .ib:focus-visible { outline: 1px solid var(--accent); }

  /* Tree */
  #tree { padding: 4px 0 12px; }
  .row { position: relative; display: flex; align-items: center; gap: 5px; height: 22px; padding-right: 8px; cursor: pointer; white-space: nowrap; outline: none; }
  .row:hover { background: var(--vscode-list-hoverBackground); }
  .row:focus { outline: 1px solid var(--vscode-list-focusOutline, var(--accent)); outline-offset: -1px; }
  .row.cur { background: var(--vscode-list-inactiveSelectionBackground); color: var(--vscode-list-inactiveSelectionForeground, inherit); }
  .row.cur:focus, body.focused .row.cur { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground, inherit); }
  .row.anc .nm { font-weight: 600; }
  .indent { display: flex; align-self: stretch; flex: none; }
  .indent span { width: 12px; flex: none; }
  .indent span.g { border-left: 1px solid transparent; margin-left: 7px; width: 5px; }
  #tree:hover .indent span.g, .row.cur .indent span.g { border-left-color: var(--guide); }
  .tw { display: inline-grid; place-items: center; width: 16px; height: 16px; flex: none; color: var(--muted); }
  .tw svg { width: 12px; height: 12px; transition: transform .1s; }
  .row.closed .tw svg { transform: rotate(-90deg); }
  .ty { color: var(--muted); display: inline-grid; }
  .row.cur .ty, .row.anc .ty { color: var(--accent); }
  .row.bad .ty { color: var(--err); }
  .row.screen .ty { color: var(--vscode-symbolIcon-classForeground, var(--accent)); }
  .nm { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .row.bad .nm { color: var(--err); }
  .row.def .nm { font-style: italic; }
  .meta { margin-left: auto; display: flex; align-items: center; gap: 6px; padding-left: 8px; font-size: 11px; color: var(--muted); }
  .meta .e { color: var(--err); font-weight: 600; }
  .acts { display: none; gap: 2px; }
  .row:hover .acts, .row:focus .acts { display: flex; }
  .row:hover .cnt, .row:focus .cnt { display: none; }
  .acts button { display: inline-grid; place-items: center; width: 20px; height: 20px; border: 0; border-radius: 3px; background: transparent; cursor: pointer; color: var(--vscode-icon-foreground, var(--vscode-foreground)); }
  .acts button:hover { background: var(--vscode-toolbar-hoverBackground); }
  .acts svg { width: 14px; height: 14px; }
  mark { background: var(--vscode-editor-findMatchHighlightBackground, #ea5c0055); color: inherit; border-radius: 2px; }
  .none { padding: 14px 12px; color: var(--muted); font-size: 12px; }

  /* Empty states */
  .empty { padding: 22px 16px; display: grid; gap: 12px; color: var(--muted); line-height: 1.5; }
  .empty .ico { width: 40px; height: 40px; display: grid; place-items: center; border-radius: 10px; background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--accent); }
  .empty b { color: var(--vscode-foreground); font-size: 13px; }
  .steps { margin: 0; padding: 0; list-style: none; display: grid; gap: 8px; counter-reset: s; }
  .steps li { display: flex; gap: 8px; counter-increment: s; }
  .steps li::before { content: counter(s); flex: none; width: 18px; height: 18px; display: grid; place-items: center; border-radius: 50%; font-size: 11px;
    background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
  .btns { display: flex; flex-wrap: wrap; gap: 6px; }
  .btn { height: 26px; padding: 0 12px; border: 0; border-radius: 4px; cursor: pointer; background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  .btn:hover { background: var(--vscode-button-secondaryHoverBackground); }
  .btn.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  .btn.primary:hover { background: var(--vscode-button-hoverBackground); }
  /* Tabs */
  .tabs { position: sticky; top: 0; z-index: 3; display: flex; gap: 2px; padding: 6px 12px 0; background: var(--vscode-sideBar-background); border-bottom: 1px solid var(--line); }
  .tab { border: 0; background: none; cursor: pointer; padding: 4px 8px 6px; font-size: 12px; color: var(--muted); border-bottom: 2px solid transparent; margin-bottom: -1px; }
  .tab:hover { color: var(--vscode-foreground); }
  .tab[aria-selected="true"] { color: var(--vscode-foreground); border-bottom-color: var(--vscode-panelTitle-activeBorder, var(--accent)); }
  .tab:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
  #main .top, #flowPane .top { top: 31px; }
  /* On/off switch */
  .sw { margin-left: auto; align-self: center; display: inline-flex; align-items: center; gap: 6px; border: 0; background: none; cursor: pointer; padding: 0 0 3px; font-size: 11px; color: var(--muted); }
  .sw:hover { color: var(--vscode-foreground); }
  .sw:focus-visible { outline: 1px solid var(--accent); outline-offset: 2px; }
  .sw i { position: relative; width: 26px; height: 14px; border-radius: 999px; background: color-mix(in srgb, var(--muted) 55%, transparent); transition: background .12s; }
  .sw i::after { content: ''; position: absolute; top: 2px; left: 2px; width: 10px; height: 10px; border-radius: 50%; background: #fff; transition: transform .12s; }
  .sw[aria-checked="true"] i { background: var(--vscode-testing-iconPassed, #73c991); }
  .sw[aria-checked="true"] i::after { transform: translateX(12px); }
  .row .ty.trig { color: var(--vscode-charts-yellow, #cca700); }
  .br { font-style: italic; }
  .fname { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #fsum { flex-wrap: wrap; row-gap: 2px; }
  .run { display: inline-flex; align-items: center; gap: 5px; border: 0; padding: 0; background: none; color: var(--muted); cursor: pointer; font: inherit; font-size: 11.5px; }
  .run:hover { color: var(--vscode-foreground); }
  .off { padding: 0 6px; border-radius: 999px; font-size: 10.5px; line-height: 15px; background: color-mix(in srgb, var(--muted) 22%, transparent); color: var(--vscode-foreground); }
  .row.grp .nm { color: var(--muted); font-size: 11.5px; letter-spacing: .02em; }
  .row.grp.k-yes .ty { color: var(--vscode-testing-iconPassed, #73c991); }
  .row.grp.k-no .ty { color: var(--vscode-testing-iconFailed, var(--err)); }
  .row.grp.k-parallel .ty, .row.grp.k-lane .ty, .row.grp.k-case .ty, .row.grp.k-default .ty { color: var(--vscode-charts-purple, #b180d7); }
  .when { font-style: italic; color: var(--vscode-editorWarning-foreground, #cca700); }
  .row .ty.k-connector { color: var(--vscode-symbolIcon-interfaceForeground, var(--accent)); }
  .row .ty.k-loop, .row .ty.k-condition, .row .ty.k-scope { color: var(--vscode-symbolIcon-namespaceForeground, var(--muted)); }
  .row .ty.k-data, .row .ty.k-variable { color: var(--vscode-symbolIcon-variableForeground, var(--muted)); }
  .row .ty.k-clock, .row .ty.k-manual { color: var(--vscode-charts-yellow, #cca700); }
  .run i { width: 7px; height: 7px; border-radius: 50%; background: var(--muted); }
  .run.ok i { background: var(--vscode-testing-iconPassed, #73c991); }
  .run.ko i { background: var(--err); }
  .run.busy i { background: var(--vscode-charts-blue, #3794ff); }
  .ty img.logo { width: 14px; height: 14px; min-width: 14px; border-radius: 3px; object-fit: contain; }
  #ftree .ty, #ftree .tw, #ftree .indent { flex: none; }
  #ftree .row.cur .acts { display: flex; }
  #ftree .row.cur .cnt { display: none; }
  #ftree .nm { flex: 0 1 auto; min-width: 4em; }
  #ftree .meta { flex: 0 12 auto; min-width: 0; overflow: hidden; }
  #ftree .meta > span { flex: none; }
  #ftree .meta > .lbl { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #frunbar { display: flex; align-items: center; gap: 6px; margin-top: 4px; padding: 3px 4px 3px 8px; border-radius: 4px; font-size: 11.5px;
    background: color-mix(in srgb, var(--vscode-charts-blue, #3794ff) 12%, transparent); }
  #frunbar.ok { background: color-mix(in srgb, var(--vscode-testing-iconPassed, #73c991) 13%, transparent); }
  #frunbar.ko { background: color-mix(in srgb, var(--err) 14%, transparent); }
  #frunbar .lbl { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #frunbar .lbl b { font-weight: 600; }
  #frunbar button { display: inline-grid; place-items: center; width: 20px; height: 20px; border: 0; border-radius: 3px; background: transparent; cursor: pointer; color: var(--vscode-icon-foreground, var(--vscode-foreground)); }
  #frunbar button:hover { background: var(--vscode-toolbar-hoverBackground); }
  #frunbar svg { width: 14px; height: 14px; }
  .rs { display: inline-grid; }
  .rs svg { width: 13px; height: 13px; stroke-width: 1.8; }
  .rs.s-Succeeded { color: var(--vscode-testing-iconPassed, #73c991); }
  .rs.s-Failed, .rs.s-TimedOut { color: var(--err); }
  .rs.s-Running, .rs.s-Waiting { color: var(--vscode-charts-blue, #3794ff); }
  .rs.s-Skipped, .rs.s-Cancelled { color: var(--muted); }
  .row.rfail .nm { color: var(--err); }
  .row.rskip .nm, .row.rskip .ty { opacity: .55; }
  .link { border: 0; background: none; padding: 0; color: var(--vscode-textLink-foreground); cursor: pointer; font-size: 12px; }
</style>
</head>
<body data-vscode-context='{"preventDefaultContextMenuItems": true}'>
  <nav class="tabs" role="tablist" aria-label="${esc(T.tabs)}">
    <button class="tab" id="tabApps" role="tab">Power Apps</button>
    <button class="tab" id="tabFlow" role="tab">Power Automate</button>
    <button class="sw" id="power" role="switch" aria-checked="true" title="${esc(T.powerTitle)}"><span id="powerLabel">On</span><i></i></button>
  </nav>
  <div id="empty" class="empty" hidden></div>
  <div id="flowPane" hidden>
    <div class="top">
      <div class="fname" id="fname"></div>
      <div class="sum" id="fsum"></div>
      <div id="frunbar" hidden></div>
      <div class="bar">
        <label class="search">
          <svg viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg>
          <input id="ffilter" type="search" placeholder="${esc(T.flowSearch)}" aria-label="${esc(T.flowSearch)}" spellcheck="false">
        </label>
        <button class="ib" id="frun" title="${esc(T.runFlow)}" aria-label="${esc(T.runFlow)}">
          <svg viewBox="0 0 16 16"><path d="M5 3.5v9l7-4.5z"/></svg></button>
        <button class="ib" id="fruns" title="${esc(T.runHistory)}" aria-label="${esc(T.runHistory)}">
          <svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.2l2 1.3"/></svg></button>
        <button class="ib" id="fopen" title="${esc(T.openFlowFile)}" aria-label="${esc(T.openFlowFile)}">
          <svg viewBox="0 0 16 16"><path d="M4 1.5h5l3 3v10H4z"/><path d="M9 1.5v3h3M6 8.5h4M6 11h4"/></svg></button>
        <button class="ib" id="fcollapse" title="${esc(T.collapse)}" aria-label="${esc(T.collapse)}">
          <svg viewBox="0 0 16 16"><path d="m4.5 9.5 3.5-3 3.5 3"/><path d="M3 13h10"/></svg></button>
      </div>
    </div>
    <div id="ftree" role="tree"></div>
  </div>
  <div id="main" hidden>
    <div class="top">
      <div class="sum" id="sum"></div>
      <div class="bar">
        <label class="search">
          <svg viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg>
          <input id="filter" type="search" placeholder="${esc(T.search)}" aria-label="${esc(T.search)}" spellcheck="false" title="${esc(T.filterTitle)}">
        </label>
        <button class="ib" id="reveal" title="${esc(T.reveal)}" aria-label="${esc(T.reveal)}">
          <svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5"/><circle cx="8" cy="8" r="1.5"/><path d="M8 1v2M8 13v2M1 8h2M13 8h2"/></svg></button>
        <button class="ib" id="collapse" title="${esc(T.collapse)}" aria-label="${esc(T.collapse)}">
          <svg viewBox="0 0 16 16"><path d="m4.5 9.5 3.5-3 3.5 3"/><path d="M3 13h10"/></svg></button>
      </div>
    </div>
    <div id="tree" role="tree" aria-label="${esc(T.tree)}"></div>
  </div>
<script nonce="${nonce}">
(() => {
  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);
  ${typeIconScript()}
  ${l10nScript(T, lang)}
  const ui = Object.assign({ open: {} }, vscode.getState() || {});
  const save = () => vscode.setState(ui);
  let s = null;
  let filter = '';
  let lastCurrent = null;
  let nodes = [];
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const svg = (inner) => '<svg viewBox="0 0 16 16">' + inner + '</svg>';
  const CHEVRON = svg('<path d="m4 6 4 4 4-4"/>');
  const EYE = svg('<path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>');
  const PROPS = svg('<path d="M3 4h10M3 8h10M3 12h6"/>');
  const cmd = (command, args) => vscode.postMessage({ type: 'command', command, args });
  $('power').onclick = () => cmd('powerappsBridge.toggleEnabled');
  ui.fclosed = ui.fclosed || {};
  let ffilter = '';
  const ZAP = svg('<path d="M9 1.5 3.5 9h4L7 14.5 12.5 7h-4z"/>');
  const BRACES = svg('<path d="M6 2.5c-1.5 0-2 .7-2 2v1.5c0 1-.5 1.8-1.5 2 1 .2 1.5 1 1.5 2V11.5c0 1.3.5 2 2 2M10 2.5c1.5 0 2 .7 2 2v1.5c0 1 .5 1.8 1.5 2-1 .2-1.5 1-1.5 2V11.5c0 1.3-.5 2-2 2"/>');
  const RUN_ICONS = {
    Succeeded: svg('<path d="m3.5 8.5 3 3 6-7"/>'),
    Failed: svg('<path d="m4.5 4.5 7 7M11.5 4.5l-7 7"/>'),
    TimedOut: svg('<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.2l2 1.3"/>'),
    Cancelled: svg('<circle cx="8" cy="8" r="5.5"/><path d="m4.2 11.8 7.6-7.6"/>'),
    Running: svg('<path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v2.5h-2.5"/>'),
    Waiting: svg('<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.2l2 1.3"/>'),
    Skipped: svg('<path d="M3 8h8M8.5 5l3 3-3 3M13 4v8"/>'),
  };
  const FLASK = svg('<path d="M6 1.5h4M6.5 1.5v4.2L2.8 12.4A1.4 1.4 0 0 0 4 14.5h8a1.4 1.4 0 0 0 1.2-2.1L9.5 5.7V1.5"/><path d="M4.5 10h7"/>');
  const IO = svg('<path d="M2 5h8M7.5 2.5 10 5 7.5 7.5M14 11H6M8.5 8.5 6 11l2.5 2.5"/>');
  const REDO = svg('<path d="M12.5 6A5 5 0 1 0 13 9.5M12.5 2.5V6H9"/>');
  const STOP = svg('<rect x="4" y="4" width="8" height="8" rx="1"/>');
  const CLOSE = svg('<path d="m4.5 4.5 7 7M11.5 4.5l-7 7"/>');
  const PANEL = svg('<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M6 2.5v11M8 6h4.5M8 9h3"/>');
  const LIST = svg('<path d="M5.5 4h8M5.5 8h8M5.5 12h8"/><circle cx="2.8" cy="4" r=".6"/><circle cx="2.8" cy="8" r=".6"/><circle cx="2.8" cy="12" r=".6"/>');
  const STEP = svg('<rect x="2.5" y="4" width="11" height="8" rx="2"/><path d="M5.5 8h5"/>');
  const KIND_ICONS = {
    clock: svg('<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.2l2 1.3"/>'),
    manual: svg('<path d="M5.5 8V3.5a1 1 0 0 1 2 0V7m0-1a1 1 0 0 1 2 0v1m0-.5a1 1 0 0 1 2 0V10a4 4 0 0 1-4 4h-.5a4 4 0 0 1-3.3-1.7L2.8 10a1 1 0 0 1 1.6-1.2L5.5 10"/>'),
    connector: svg('<path d="M6 2.5v3M10 2.5v3M4.5 5.5h7v2.5a3.5 3.5 0 0 1-7 0zM8 11.5v2"/>'),
    loop: svg('<path d="M3 7a4.5 4.5 0 0 1 8-2.5M13 9a4.5 4.5 0 0 1-8 2.5"/><path d="M11 2.5v2h-2M5 13.5v-2h2"/>'),
    condition: svg('<path d="M8 2.5v3M8 5.5 4 10v3.5M8 5.5l4 4.5v3.5"/>'),
    scope: BRACES,
    data: svg('<path d="M3 4.5h10M3 8h10M3 11.5h6"/>'),
    variable: svg('<path d="M5 3.5c-1.5 1.5-1.5 7.5 0 9M11 3.5c1.5 1.5 1.5 7.5 0 9M6.5 6l3 4M9.5 6l-3 4"/>'),
    http: svg('<circle cx="8" cy="8" r="5.5"/><path d="M2.5 8h11M8 2.5c1.7 1.7 1.7 9.3 0 11M8 2.5c-1.7 1.7-1.7 9.3 0 11"/>'),
    control: svg('<rect x="4" y="4" width="8" height="8" rx="1.5"/>'),
    other: STEP,
    yes: svg('<path d="m3.5 8.5 3 3 6-7"/>'),
    no: svg('<path d="m4.5 4.5 7 7M11.5 4.5l-7 7"/>'),
    case: svg('<path d="M3 4h10M3 8h7M3 12h4"/>'),
    default: svg('<path d="M3 4h10M3 8h7M3 12h4"/><circle cx="12" cy="11.5" r="1.5"/>'),
    parallel: svg('<path d="M8 2v3M8 5 4 8.5V14M8 5l4 3.5V14M8 5v9"/>'),
    lane: svg('<path d="M5 2.5v11M5 8h6"/><circle cx="11.5" cy="8" r="1.3"/>'),
  };
  function ago(iso) {
    const t = Date.parse(iso || '');
    if (!t) return '';
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return T.justNow;
    if (m < 60) return fmt(T.minutesAgo, m);
    if (m < 60 * 24) return fmt(T.hoursAgo, Math.round(m / 60));
    return fmt(T.daysAgo, Math.round(m / 1440));
  }
  /** The tab: chosen by the user, else Power Automate when only a flow is connected. */
  const tab = () => ui.tab || (s && s.flow && s.flow.connected && !s.rows.length ? 'flow' : 'apps');
  let sentTab = null;
  function setTab(t) { ui.tab = t; save(); render(); }
  $('tabApps').onclick = () => setTab('apps');
  $('tabFlow').onclick = () => setTab('flow');
  $('ffilter').oninput = (e) => { ffilter = e.target.value.trim().toLowerCase(); render(); };
  $('ffilter').onkeydown = (e) => { if (e.key === 'Escape') { e.target.value = ''; ffilter = ''; render(); } };
  $('fcollapse').onclick = () => { for (const r of (s && s.flow && s.flow.rows) || []) if (r.kids) ui.fclosed[r.id] = true; save(); render(); };
  $('fopen').onclick = () => cmd('powerappsBridge.flowOpenFile');
  $('frun').onclick = () => cmd('powerappsBridge.flowRun');
  $('fruns').onclick = () => cmd('powerappsBridge.flowPickRun');

  window.addEventListener('focus', () => document.body.classList.add('focused'));
  window.addEventListener('blur', () => document.body.classList.remove('focused'));
  $('filter').oninput = (e) => { filter = e.target.value.trim().toLowerCase(); render(); };
  $('filter').onkeydown = (e) => {
    if (e.key === 'Escape') { e.target.value = ''; filter = ''; render(); }
    if (e.key === 'ArrowDown') { const r = document.querySelector('.row'); if (r) { e.preventDefault(); r.focus(); } }
    if (e.key === 'Enter') { const r = document.querySelector('.row.hit') || document.querySelector('.row'); if (r) select(r.dataset.name); }
  };
  $('collapse').onclick = () => { ui.open = {}; save(); render(); };
  $('reveal').onclick = () => { if (s && s.current) { openPath(s.current); render(); scrollToCurrent(true); } };

  // Keyboard navigation, like a native tree.
  document.addEventListener('keydown', (e) => {
    const row = e.target.closest && e.target.closest('.row');
    if (e.key === '/' && document.activeElement !== $('filter')) { e.preventDefault(); $('filter').focus(); return; }
    if (!row) return;
    const rows = [...document.querySelectorAll('.row')];
    const i = rows.indexOf(row);
    const n = nodes[row.dataset.i];
    const go = (r) => { if (r) { e.preventDefault(); r.focus(); } };
    if (e.key === 'ArrowDown') go(rows[i + 1]);
    else if (e.key === 'ArrowUp') rows[i - 1] ? go(rows[i - 1]) : (e.preventDefault(), $('filter').focus());
    else if (e.key === 'Home') go(rows[0]);
    else if (e.key === 'End') go(rows[rows.length - 1]);
    else if (e.key === 'ArrowRight' && n.kids) { e.preventDefault(); if (!isOpen(n)) toggle(n, true); else go(rows[i + 1]); }
    else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (n.kids && isOpen(n)) toggle(n, false);
      else if (n.parent != null) go(document.querySelector('.row[data-i="' + n.parent + '"]'));
    }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (!n.group) select(n.name); }
    else if (e.key === 'F2' && !n.group) { e.preventDefault(); cmd('powerappsBridge.renameControl', [{ name: n.name }]); }
  });

  window.addEventListener('message', (e) => {
    const m = e.data || {};
    if (m.type === 'focusFilter') { $('filter').focus(); $('filter').select(); }
    if (m.type !== 'state') return;
    s = m;
    build();
    if (s.current && s.current !== lastCurrent) { openPath(s.current); lastCurrent = s.current; render(); scrollToCurrent(false); }
    else render();
  });

  /** Flat rows (depth-first, with levels) -> nodes with parent indexes. */
  function build() {
    nodes = [];
    const stack = [];
    for (const r of s.rows) {
      while (stack.length && nodes[stack[stack.length - 1]].level >= r.level) stack.pop();
      const parent = stack.length ? stack[stack.length - 1] : null;
      const n = Object.assign({}, r, { i: nodes.length, parent, kids: 0 });
      if (parent != null) nodes[parent].kids++;
      nodes.push(n);
      stack.push(n.i);
    }
  }
  const key = (n) => (n.group ? 'group:' : '') + n.name;
  // Everything starts closed except the path to the selected control (openPath); what the user opens or
  // closes is kept.
  const isOpen = (n) => !!ui.open[key(n)];
  function toggle(n, open) { ui.open[key(n)] = open; save(); render(); focusRow(n.i); }
  function focusRow(i) { const r = document.querySelector('.row[data-i="' + i + '"]'); if (r) r.focus(); }
  function ancestors(n) { const out = []; for (let p = n.parent; p != null; p = nodes[p].parent) out.push(nodes[p]); return out; }
  function openPath(name) {
    const n = nodes.find((x) => x.name === name && !x.group);
    if (!n) return;
    for (const a of ancestors(n)) ui.open[key(a)] = true;
    save();
  }
  function scrollToCurrent(focus) {
    const r = document.querySelector('.row.cur');
    if (!r) return;
    r.scrollIntoView({ block: 'nearest' });
    if (focus) r.focus();
  }
  function select(name) { vscode.postMessage({ type: 'select', name }); }

  function highlight(parent, text) {
    const i = filter ? text.toLowerCase().indexOf(filter) : -1;
    if (i < 0) return parent.append(text);
    parent.append(text.slice(0, i), el('mark', null, text.slice(i, i + filter.length)), text.slice(i + filter.length));
  }

  function empty(icon, title, body, buttons, steps) {
    $('main').hidden = true;
    const box = $('empty');
    box.hidden = false;
    box.textContent = '';
    const ico = el('div', 'ico');
    ico.innerHTML = svg(icon);
    const head = el('div');
    head.append(el('b', null, title));
    if (body) head.append(el('div', null, body));
    box.append(ico, head);
    if (steps) { const ol = el('ol', 'steps'); for (const t of steps) ol.append(el('li', null, t)); box.append(ol); }
    const btns = el('div', 'btns');
    for (const [label, msg, primary] of buttons || []) {
      const b = el('button', 'btn' + (primary ? ' primary' : ''), label);
      b.onclick = () => vscode.postMessage(msg);
      btns.append(b);
    }
    box.append(btns);
  }

  function render() {
    if (!s) return;
    const t = tab();
    $('tabApps').setAttribute('aria-selected', String(t === 'apps'));
    $('tabFlow').setAttribute('aria-selected', String(t === 'flow'));
    if (t !== sentTab) { sentTab = t; vscode.postMessage({ type: 'tab', tab: t }); }
    $('flowPane').hidden = true;
    const command = (c) => ({ type: 'command', command: c });
    const on = s.enabled !== false;
    $('power').setAttribute('aria-checked', String(on));
    $('powerLabel').textContent = on ? 'On' : 'Off';
    if (!on) {
      return empty('<path d="M8 2v5.5"/><path d="M4.6 4.4a5 5 0 1 0 6.8 0"/>', T.off, T.offText,
        [[T.turnOn, command('powerappsBridge.toggleEnabled'), true]]);
    }
    if (t === 'flow') return renderFlow();
    if (!s.server) {
      return empty('<circle cx="8" cy="8" r="6"/><path d="M4 12 12 4"/>', T.stopped, T.stoppedText,
        [[T.restart, command('powerappsBridge.restart'), true], [T.showLog, command('powerappsBridge.showLog')]]);
    }
    if (!s.connected && !s.rows.length) {
      return empty('<path d="M6 2v3M10 2v3M4.5 5h7v3a3.5 3.5 0 0 1-7 0zM8 11.5V14"/>', T.waiting, null,
        [[T.openPowerApps, { type: 'open', url: 'https://make.powerapps.com/' }, true], [T.gettingStarted, command('powerappsBridge.openWalkthrough')], [T.log, command('powerappsBridge.showLog')]],
        [T.step1, T.step2, T.step3]);
    }
    if (!s.rows.length) {
      return s.loading
        ? empty('<path d="M8 2a6 6 0 1 0 6 6"/>', T.loading, T.loadingText)
        : empty('<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M2 5.5h12"/>', T.emptyTree,
            T.emptyTreeText,
            [[T.reload, command('powerappsBridge.refreshTree'), true]]);
    }
    $('empty').hidden = true;
    $('main').hidden = false;

    // Summary
    const sum = $('sum');
    sum.textContent = '';
    if (s.loading) sum.append(el('span', 'spin'));
    sum.append(plural(s.screens, T.screen, T.screens) + ' · ' + plural(s.controls, T.control, T.controls));
    if (!s.connected) sum.append(' · ' + T.offline);
    if (s.errors) {
      const p = el('button', 'pill');
      p.append(el('i'), plural(s.errors, T.error, T.errors));
      p.title = T.problems;
      p.onclick = () => cmd('workbench.actions.view.problems');
      sum.append(p);
    }

    // Which rows show: everything under open nodes, or, when filtering, the hits and their ancestors.
    let show;
    const hits = new Set();
    if (filter) {
      show = new Set();
      for (const n of nodes) {
        if (n.name.toLowerCase().includes(filter) || (n.typeLabel || '').toLowerCase().includes(filter)) {
          hits.add(n.i);
          show.add(n.i);
          for (const a of ancestors(n)) show.add(a.i);
        }
      }
    }
    const curNode = s.current ? nodes.find((n) => n.name === s.current && !n.group) : null;
    const anc = new Set(curNode ? ancestors(curNode).map((a) => a.i) : []);

    const tree = $('tree');
    const focusedName = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.i : null;
    tree.textContent = '';
    let hiddenUnder = Infinity; // level under which rows are inside a closed node
    for (const n of nodes) {
      if (filter) { if (!show.has(n.i)) continue; }
      else {
        if (n.level > hiddenUnder) continue;
        hiddenUnder = n.kids && !isOpen(n) ? n.level : Infinity;
      }
      const open = filter ? true : isOpen(n);
      const row = el('div', 'row');
      row.tabIndex = 0;
      row.dataset.i = n.i;
      row.dataset.name = n.name;
      row.setAttribute('role', 'treeitem');
      row.setAttribute('aria-level', n.level);
      if (n.kids) { row.setAttribute('aria-expanded', String(open)); if (!open) row.classList.add('closed'); }
      if (n.level === 1) row.classList.add('screen');
      if (curNode && n.i === curNode.i) { row.classList.add('cur'); row.setAttribute('aria-selected', 'true'); }
      if (anc.has(n.i)) row.classList.add('anc');
      if (n.errors) row.classList.add('bad');
      if (n.def) row.classList.add('def');
      if (hits.has(n.i)) row.classList.add('hit');

      const indent = el('span', 'indent');
      indent.append(el('span'));
      for (let l = 1; l < n.level; l++) indent.append(el('span', 'g'));
      const tw = el('span', 'tw');
      if (n.kids) {
        tw.innerHTML = CHEVRON;
        tw.onclick = (e) => { e.stopPropagation(); toggle(n, !isOpen(n)); };
      }
      const ty = el('span', 'ty');
      ty.innerHTML = typeIcon(n.group ? 'hidden' : n.typeKey);
      const nm = el('span', 'nm');
      highlight(nm, n.name);
      const meta = el('span', 'meta');
      if (n.errors) meta.append(el('span', 'e', '⚠ ' + n.errors));
      if (n.kids && !n.group) meta.append(el('span', 'cnt', String(n.count)));
      if (!n.group) {
        const acts = el('span', 'acts');
        const a1 = el('button'); a1.innerHTML = PROPS; a1.title = T.openProperty;
        a1.onclick = (e) => { e.stopPropagation(); cmd('powerappsBridge.pickProperty', [n.name]); };
        const a2 = el('button'); a2.innerHTML = EYE; a2.title = T.showInPreview;
        a2.onclick = (e) => { e.stopPropagation(); cmd('powerappsBridge.revealInPreview', [{ name: n.name }]); };
        acts.append(a1, a2);
        meta.append(acts);
      }
      row.append(indent, tw, ty, nm, meta);
      row.title = n.group ? T.groupTitle
        : n.name + ' · ' + n.typeLabel + (n.path ? '\\n' + n.path : '') + (n.errors ? '\\n⚠ ' + fmt(T.formulaErrors, n.errors) : '') + (n.def ? '\\n' + T.defaultName : '');
      if (!n.group) {
        row.dataset.vscodeContext = JSON.stringify({ webviewSection: 'control', name: n.name, preventDefaultContextMenuItems: true });
        row.onclick = () => { if (n.kids && curNode && n.i === curNode.i) toggle(n, !isOpen(n)); else select(n.name); };
        row.ondblclick = () => n.kids && toggle(n, !isOpen(n));
      } else {
        row.onclick = () => toggle(n, !isOpen(n));
      }
      tree.append(row);
    }
    if (filter && !hits.size) tree.append(el('div', 'none', fmt(T.noMatch, filter)));
    if (focusedName != null) focusRow(focusedName);
  }

  function renderFlow() {
    const f = s.flow || { rows: [] };
    const command = (c) => ({ type: 'command', command: c });
    $('main').hidden = true;
    if (!f.connected || !f.rows.length) {
      return empty('<path d="M9 1.5 3.5 9h4L7 14.5 12.5 7h-4z"/>', T.flowWaiting, null,
        [[T.openPowerAutomate, { type: 'open', url: 'https://make.powerautomate.com/' }, true], [T.newFlowFile, command('powerappsBridge.flowNewFile')], [T.log, command('powerappsBridge.showLog')]],
        [T.flowStep1, T.flowStep2, T.flowStep3]);
    }
    $('empty').hidden = true;
    $('flowPane').hidden = false;
    $('fopen').hidden = !f.hasFile;
    $('frun').hidden = $('fruns').hidden = !f.saved;
    $('fname').textContent = f.name || '';
    $('fname').title = f.name || '';
    const sum = $('fsum');
    sum.textContent = '';
    sum.append(plural(f.rows.filter((r) => !r.trigger && !r.group).length, T.action, T.actions));
    if (f.state === 'Stopped') {
      const off = el('span', 'off', T.flowOff);
      off.title = T.flowOffTitle;
      sum.append(el('span', null, '·'), off);
    }
    if (f.lastRun && f.lastRun.status) {
      const st = f.lastRun.status;
      const run = el('button', 'run ' + (st === 'Succeeded' ? 'ok' : /Running|Waiting/.test(st) ? 'busy' : 'ko'));
      const when = ago(f.lastRun.startTime);
      run.append(el('i'), fmt(T.lastRun, T.runStatus[st] || st) + (when ? ' · ' + when : ''));
      run.title = T.runHistory + (f.lastRun.startTime ? ' — ' + new Date(f.lastRun.startTime).toLocaleString() : '');
      run.onclick = () => cmd('powerappsBridge.flowPickRun');
      sum.append(el('span', null, '·'), run);
    }

    // The run shown in the tree (status of each action).
    const bar = $('frunbar');
    bar.textContent = '';
    bar.hidden = !f.run;
    if (f.run) {
      const st = f.run.status;
      bar.className = st === 'Succeeded' ? 'ok' : /Running|Waiting/.test(st) ? '' : 'ko';
      const lbl = el('span', 'lbl');
      const rs = el('span', 'rs s-' + st);
      rs.innerHTML = RUN_ICONS[st] || '';
      const when = f.run.startTime ? new Date(f.run.startTime).toLocaleString() : f.run.id;
      lbl.append(fmt(T.runShown, when) + ' · ', el('b', null, T.runStatus[st] || st));
      if (f.run.failed) lbl.append(' · ' + fmt(T.failedCount, f.run.failed));
      lbl.title = T.runShownTitle + (f.run.error ? '\\n' + f.run.error : '');
      const button = (icon, title, c) => { const b = el('button'); b.innerHTML = icon; b.title = title; b.setAttribute('aria-label', title); b.onclick = () => cmd(c); return b; };
      lbl.style.cursor = 'pointer';
      lbl.onclick = () => cmd('powerappsBridge.flowRunDetails');
      bar.append(rs, lbl, button(PANEL, T.openInspector, 'powerappsBridge.flowRunDetails'), button(LIST, T.pickRun, 'powerappsBridge.flowPickRun'));
      if (/Running|Waiting/.test(st)) bar.append(button(STOP, T.cancelRun, 'powerappsBridge.flowCancelRun'));
      else bar.append(button(REDO, T.resubmit, 'powerappsBridge.flowResubmitRun'));
      bar.append(button(CLOSE, T.clearRun, 'powerappsBridge.flowClearRun'));
    }

    // Rows: all of them under open containers, or the hits and their ancestors when filtering.
    const parents = [];
    const show = new Set();
    const hits = new Set();
    f.rows.forEach((r, i) => {
      parents.length = r.level - 1;
      const anc = parents.slice();
      parents.push(i);
      if (ffilter && !r.group && (r.name.toLowerCase().includes(ffilter) || (r.label || r.type || '').toLowerCase().includes(ffilter))) { hits.add(i); show.add(i); anc.forEach((a) => show.add(a)); }
    });
    const tree = $('ftree');
    tree.textContent = '';
    let hiddenUnder = Infinity;
    f.rows.forEach((r, i) => {
      if (ffilter) { if (!show.has(i)) return; }
      else {
        if (r.level > hiddenUnder) return;
        hiddenUnder = r.kids && ui.fclosed[r.id] ? r.level : Infinity;
      }
      const open = ffilter ? true : !ui.fclosed[r.id];
      const row = el('div', 'row');
      row.tabIndex = 0;
      row.setAttribute('role', 'treeitem');
      if (r.kids && !open) row.classList.add('closed');
      if (r.id === f.current) { row.classList.add('cur'); row.setAttribute('aria-selected', 'true'); }
      const indent = el('span', 'indent');
      indent.append(el('span'));
      for (let l = 1; l < r.level; l++) indent.append(el('span', 'g'));
      const tw = el('span', 'tw');
      if (r.kids) {
        tw.innerHTML = CHEVRON;
        tw.onclick = (e) => { e.stopPropagation(); ui.fclosed[r.id] = open; save(); render(); };
      }
      if (r.group) row.classList.add('grp', 'k-' + r.kind);
      const ty = el('span', 'ty k-' + (r.kind || 'other'));
      const logo = r.api && f.icons && f.icons[r.api];
      if (logo) {
        const img = el('img', 'logo');
        img.src = logo;
        img.alt = '';
        ty.append(img);
      } else ty.innerHTML = KIND_ICONS[r.kind] || (r.trigger ? ZAP : r.kids ? BRACES : STEP);
      if (r.run === 'Failed' || r.run === 'TimedOut') row.classList.add('rfail');
      if (r.run === 'Skipped') row.classList.add('rskip');
      const nm = el('span', 'nm');
      const i0 = ffilter ? r.name.toLowerCase().indexOf(ffilter) : -1;
      if (i0 < 0) nm.append(r.name);
      else nm.append(r.name.slice(0, i0), el('mark', null, r.name.slice(i0, i0 + ffilter.length)), r.name.slice(i0 + ffilter.length));
      const meta = el('span', 'meta');
      if (r.when) { const w = el('span', 'when', r.when); w.title = T.runAfterTitle; meta.append(w); }
      if (r.branch) meta.append(el('span', 'br', r.branch));
      if (!r.group) meta.append(el('span', f.run || (r.api && !r.trigger) ? 'lbl cnt' : 'lbl', r.label || r.type));
      if (r.run) {
        const rs = el('span', 'rs s-' + r.run);
        rs.innerHTML = RUN_ICONS[r.run] || '';
        rs.title = T.runStatus[r.run] || r.run;
        meta.append(rs);
      }
      const canTest = r.api && !r.trigger && r.kind === 'connector';
      if ((f.run || canTest) && !r.group) {
        const acts = el('span', 'acts');
        const button = (icon, title, c) => { const b = el('button'); b.innerHTML = icon; b.title = title; b.onclick = (e) => { e.stopPropagation(); cmd(c, [r.id]); }; acts.append(b); };
        if (canTest) button(FLASK, T.testAction, 'powerappsBridge.flowTestAction');
        if (f.run) button(IO, T.runDetails, 'powerappsBridge.flowRunDetails');
        meta.append(acts);
      }
      row.append(indent, tw, ty, nm, meta);
      row.title = (r.trigger ? T.triggerTitle + ' · ' : '') + r.name + '\\n' + (r.connector && r.connector !== r.label ? r.connector + ' · ' : '') + (r.label || '') + (r.type && r.type !== r.label ? ' (' + r.type + ')' : '') + (r.branch ? ' · ' + r.branch : '') + (r.run ? '\\n' + (T.runStatus[r.run] || r.run) : '');
      row.onclick = r.group
        ? () => { ui.fclosed[r.id] = open; save(); render(); }
        : () => cmd('powerappsBridge.flowOpenAction', [r.id]);
      if (r.group) row.title = r.name;
      row.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); row.click(); }
        if (e.key === 'ArrowDown' && row.nextElementSibling) { e.preventDefault(); row.nextElementSibling.focus(); }
        if (e.key === 'ArrowUp' && row.previousElementSibling) { e.preventDefault(); row.previousElementSibling.focus(); }
      };
      tree.append(row);
    });
    if (ffilter && !hits.size) tree.append(el('div', 'none', fmt(T.noAction, ffilter)));
  }

  vscode.postMessage({ type: 'ready', tab: ui.tab });
})();
</script>
</body>
</html>`;
  }
}

module.exports = { Outline };
