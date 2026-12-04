// Runs in the page's MAIN world on Power Automate's cloud flow designer (the Logic Apps designer, React + Redux).
// Finds the designer's Redux store through React internals, reports the selected action and its parameters
// to VS Code, and applies parameter values sent back by VS Code. It also reads, saves and creates whole flows
// through the Power Automate API, with the session the designer itself uses.
// Everything here relies on undocumented internals: the popup "Diagnostic" button shows what was found.
(() => {
  'use strict';
  if (window.__paFlowBridge) return;

  const OUT = 'pa-bridge:out'; // page -> extension (same relay as page.js: bridge.js)
  const IN = 'pa-bridge:in'; // extension -> page
  const FIND_MS = 1500; // looking for the designer
  const THROTTLE_MS = 200; // state changes -> report
  const ECHO_MS = 1500; // after an edit from VS Code, the designer's own updates of that action are not sent back

  // Action type of the designer's parameter update. Learned from the designer's own dispatches when possible.
  const DEFAULT_UPDATE_TYPES = ['operationMetadata/updateNodeParameters'];
  const DIRTY_ACTIONS = [{ type: 'workflow/setIsWorkflowDirty', payload: true }];

  const safe = (fn) => {
    try {
      return fn();
    } catch {
      return null;
    }
  };
  const post = (msg) => window.postMessage({ channel: OUT, msg }, '*');
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const safeAsync = async (fn) => {
    try {
      return await fn();
    } catch {
      return undefined;
    }
  };
  // Parts that can be turned off to find what disturbs the designer (browser console, then reload):
  //   localStorage.setItem('pa-bridge-flow-off', 'hooks')   // or 'live', 'store', several with commas
  //   localStorage.removeItem('pa-bridge-flow-off')
  const OFF = new Set(
    String(safe(() => localStorage.getItem('pa-bridge-flow-off')) || '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
  );
  const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  // ---------------------------------------------------------------------------
  // Session token: seen on the designer's own API calls (this script runs at document_start).
  // It stays in this page: VS Code never receives it, it only asks for flow reads/saves.
  // ---------------------------------------------------------------------------
  const API_HOST = /(^|\.)(api\.flow\.microsoft\.com|api\.powerautomate\.com|api\.powerapps\.com)$/i;
  const tokens = new Map(); // host -> { auth, at }
  let flowApiBase = null; // e.g. https://emea.api.flow.microsoft.com
  const origFetch = window.fetch;

  const designerCalls = []; // connector calls of the designer (host + path, no query, no token): routes to learn
  let apimToken = null; // { auth, at } seen on the designer's calls to connectors (azure-apim.net)
  // The connector runtime the designer calls (Power Platform API): base up to "/shards/<n>", and its session.
  let dataverse = null; // { origin, auth, at }: the environment's Dataverse, as the designer calls it
  let runtimeBase = null;
  let runtimeToken = null;
  const runtimeHints = { methods: [], headers: [] }; // what the designer sends there (names only, no values)
  const RUNTIME = /^\/connectors\/runtime\/invoke\/scalegroups\/[^/]+\/shards\/[^/]+(?=\/apis\/)/i;
  const seenApiHosts = new Set(); // hosts called with a bearer token (no token kept): what to support next

  function noteAuth(url, auth, method, headerNames) {
    if (!auth || !/^Bearer\s/i.test(auth)) return;
    let u;
    try {
      u = new URL(url, location.href);
    } catch {
      return;
    }
    if (u.protocol === 'https:' && /\.dynamics\.com$/i.test(u.hostname) && /^\/api\/data\//i.test(u.pathname)) dataverse = { origin: u.origin, auth, at: Date.now() };
    const rt = u.protocol === 'https:' && /\.api\.powerplatform\.com$/i.test(u.hostname) && u.pathname.match(RUNTIME);
    if (rt) {
      runtimeBase = u.origin + rt[0];
      runtimeToken = { auth, at: Date.now() };
      const m = String(method || 'GET').toUpperCase();
      if (!runtimeHints.methods.includes(m)) runtimeHints.methods.push(m);
      for (const h of headerNames || []) if (!runtimeHints.headers.includes(h) && runtimeHints.headers.length < 30) runtimeHints.headers.push(h);
    }
    if (seenApiHosts.size < 30) seenApiHosts.add(`${u.hostname}${u.pathname.split('/').slice(0, 3).join('/')}`); // diagnostics only
    if (/\/connections\/|dynamic|\/apim\//i.test(u.pathname)) {
      const route = `${u.hostname}${u.pathname}`.slice(0, 220);
      if (!designerCalls.includes(route)) designerCalls.push(route);
      if (designerCalls.length > 15) designerCalls.shift();
    }
    if (u.protocol === 'https:' && /\.azure-apim\.net$/i.test(u.hostname)) apimToken = { auth, at: Date.now() };
    if (u.protocol !== 'https:' || !API_HOST.test(u.hostname)) return;
    tokens.set(u.hostname.toLowerCase(), { auth, at: Date.now() });
    if (/api\.flow\.microsoft\.com$/i.test(u.hostname) && /\/providers\/Microsoft\.ProcessSimple\//i.test(u.pathname)) flowApiBase = u.origin;
  }

  function headerOf(h, name) {
    if (!h) return null;
    if (typeof Headers !== 'undefined' && h instanceof Headers) return h.get(name);
    if (Array.isArray(h)) return (h.find(([k]) => String(k).toLowerCase() === name) || [])[1] || null;
    for (const k of Object.keys(h)) if (k.toLowerCase() === name) return h[k];
    return null;
  }

  // Read-only observers of the designer's own requests: Proxies keep the native functions' name, length and
  // toString, nothing is added to the request objects, and the call itself is passed through untouched.
  if (!OFF.has('hooks')) {
    window.fetch = new Proxy(origFetch, {
      apply(target, thisArg, args) {
        safe(() => {
          const [input, init] = args;
          const url = typeof input === 'string' ? input : input && input.url ? input.url : String(input);
          const auth = headerOf(init && init.headers, 'authorization') || (input && typeof input === 'object' && input.headers && headerOf(input.headers, 'authorization'));
          const method = (init && init.method) || (input && typeof input === 'object' && input.method);
          const names = safe(() => {
            const h = (init && init.headers) || (input && typeof input === 'object' && input.headers);
            if (!h) return [];
            if (typeof Headers !== 'undefined' && h instanceof Headers) return [...h.keys()];
            return Array.isArray(h) ? h.map(([k]) => String(k).toLowerCase()) : Object.keys(h).map((k) => k.toLowerCase());
          });
          noteAuth(url, auth, method, (names || []).filter((k) => k !== 'authorization'));
        });
        return Reflect.apply(target, thisArg, args);
      },
    });
    const xhrUrls = new WeakMap();
    const proto = XMLHttpRequest.prototype;
    proto.open = new Proxy(proto.open, {
      apply(target, thisArg, args) {
        safe(() => xhrUrls.set(thisArg, { url: args[1], method: args[0] }));
        return Reflect.apply(target, thisArg, args);
      },
    });
    proto.setRequestHeader = new Proxy(proto.setRequestHeader, {
      apply(target, thisArg, args) {
        safe(() => {
          const x = xhrUrls.get(thisArg) || {};
          if (String(args[0]).toLowerCase() === 'authorization') noteAuth(x.url, args[1], x.method);
        });
        return Reflect.apply(target, thisArg, args);
      },
    });
  }

  function flowToken() {
    const base = flowApiBase ? new URL(flowApiBase).hostname.toLowerCase() : null;
    if (base && tokens.has(base)) return tokens.get(base);
    let best = null;
    for (const [host, t] of tokens) if (/api\.flow\.microsoft\.com$/i.test(host) && (!best || t.at > best.at)) best = t;
    return best;
  }

  // ---------------------------------------------------------------------------
  // Flow API (the calls the designer makes itself). URLs are built here from the page's own environment.
  // ---------------------------------------------------------------------------
  function codedError(code, message) {
    return Object.assign(new Error(`${code}: ${message}`), { code });
  }

  async function api(method, path, body, { host } = {}) {
    const env = flowInfo().environment;
    if (!env) throw new Error('No Power Automate environment in this page');
    let url;
    let tok;
    if (host === 'powerapps') {
      const found = [...tokens].find(([h]) => /api\.powerapps\.com$/i.test(h));
      tok = found && found[1];
      url = `https://api.powerapps.com/providers/Microsoft.PowerApps/${path}`;
    } else {
      tok = flowToken();
      url = `${flowApiBase || 'https://api.flow.microsoft.com'}/providers/Microsoft.ProcessSimple/environments/${encodeURIComponent(env)}/${path}`;
    }
    if (!tok) throw codedError('notoken', 'no Power Automate session seen yet in this page: wait for the designer to load, or reload the page');
    url += `${url.includes('?') ? '&' : '?'}api-version=2016-11-01`;
    const r = await origFetch.call(window, url, {
      method,
      headers: { Authorization: tok.auth, Accept: 'application/json', 'Accept-Language': navigator.language || 'en', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    const data = safe(() => (text ? JSON.parse(text) : null));
    if (!r.ok) {
      const msg = (data && data.error && (data.error.message || data.error.code)) || `HTTP ${r.status}`;
      if (r.status === 401) throw codedError('expired', `session expired (${msg}): reload the page`);
      throw Object.assign(codedError('api', msg), { status: r.status });
    }
    return data;
  }

  function checkId(id) {
    if (!GUID.test(String(id || ''))) throw new Error(`Not a flow id: "${id}"`);
    return id;
  }

  function flowOut(f) {
    const p = (f && f.properties) || {};
    return {
      id: f && f.name,
      environment: flowInfo().environment,
      displayName: p.displayName,
      state: p.state,
      createdTime: p.createdTime,
      lastModifiedTime: p.lastModifiedTime,
      definition: p.definition,
      connectionReferences: p.connectionReferences || {},
    };
  }

  async function getFlow(id) {
    const out = flowOut(await api('GET', `flows/${checkId(id)}`));
    if (id === flowInfo().id && out.displayName) knownName = out.displayName;
    return out;
  }

  async function saveFlow(id, props, { expectedModified, force } = {}) {
    checkId(id);
    if (!props || typeof props.definition !== 'object' || !props.definition) throw new Error('"definition" is missing');
    const cur = await getFlow(id);
    if (!force && expectedModified && cur.lastModifiedTime && cur.lastModifiedTime !== expectedModified) {
      throw codedError('conflict', `the flow was changed elsewhere since it was read (${cur.lastModifiedTime})`);
    }
    const isOpen = id === flowInfo().id;
    if (!force && isOpen && safe(() => state().workflow.isDirty)) {
      throw codedError('dirty', 'the designer has unsaved changes: they would be lost');
    }
    const properties = {
      displayName: props.displayName || cur.displayName,
      definition: props.definition,
      connectionReferences: props.connectionReferences || cur.connectionReferences || {},
    };
    const saved = flowOut(await api('PATCH', `flows/${id}`, { properties }));
    // Turning the flow on or off is its own call (the PATCH does not change it).
    let stateError = null;
    if ((props.state === 'Started' || props.state === 'Stopped') && props.state !== (saved.state || cur.state)) {
      try {
        await setFlowState(id, props.state);
        saved.state = props.state;
      } catch (e) {
        stateError = e.message;
      }
    }
    if (isOpen) setTimeout(() => location.reload(), 500); // the designer shows the saved flow
    return { previous: cur, saved: { ...saved, definition: undefined, connectionReferences: undefined }, stateError, reloading: isOpen };
  }

  async function setFlowState(id, wanted) {
    await api('POST', `flows/${checkId(id)}/${wanted === 'Started' ? 'start' : 'stop'}`);
  }

  // ---------------------------------------------------------------------------
  // Runs: start a test run, read the run history and the actions of a run.
  // ---------------------------------------------------------------------------
  async function runFlow(id, body) {
    const f = await getFlow(id);
    const triggers = Object.entries((f.definition && f.definition.triggers) || {});
    if (!triggers.length) throw new Error('The flow has no trigger');
    const [name, trig] = triggers[0];
    if (trig.type !== 'Request') {
      throw codedError('trigger', `only flows with a manual trigger can be started from here (this one: ${trig.type}${trig.kind ? '/' + trig.kind : ''})`);
    }
    if (f.state !== 'Started') throw codedError('stopped', 'the flow is turned off: set "state": "Started" in flow.json first');
    // The designer's "Test > Manually": the trigger's callback URL, called with the user's session.
    const cb = await api('POST', `flows/${id}/triggers/${encodeURIComponent(name)}/listCallbackUrl`);
    const url = cb && (cb.response ? cb.response.value : cb.value);
    if (!url || !/^https:\/\/[^/]+\.(logic\.azure\.com|azure-apim\.net|api\.powerplatform\.com|flow\.microsoft\.com)(:\d+)?\//i.test(url)) {
      throw new Error('No callback URL for the trigger');
    }
    const tok = flowToken();
    const r = await origFetch.call(window, url, {
      method: 'POST',
      // A signed URL (sig=) authenticates by itself: Logic Apps refuses a second credential.
      headers: { 'Content-Type': 'application/json', ...(tok && !/[?&]sig=/.test(url) ? { Authorization: tok.auth } : {}) },
      body: JSON.stringify(body || {}),
    });
    if (!r.ok && r.status !== 202) {
      const text = await r.text();
      throw codedError('run', `HTTP ${r.status} ${text.slice(0, 300)}`);
    }
    return { trigger: name, status: r.status, runId: r.headers.get('x-ms-workflow-run-id') || null, at: new Date().toISOString() };
  }

  const errorOf = (p) => {
    const e = p && (p.error || (p.outputs && p.outputs.body && p.outputs.body.error));
    return e ? { code: e.code, message: String(e.message || '').slice(0, 1500) } : undefined;
  };

  async function listRuns(id, top = 10) {
    const r = await api('GET', `flows/${checkId(id)}/runs?$top=${Math.min(50, Math.max(1, top | 0))}`);
    return ((r && r.value) || []).map((x) => {
      const p = x.properties || {};
      return { id: x.name, status: p.status, startTime: p.startTime, endTime: p.endTime, trigger: p.trigger && p.trigger.name, code: p.code, error: errorOf(p) };
    });
  }

  async function runActions(id, runId) {
    if (!/^[0-9A-Za-z]+$/.test(String(runId || ''))) throw new Error(`Not a run id: "${runId}"`);
    const r = await api('GET', `flows/${checkId(id)}/runs/${runId}/actions`);
    return ((r && r.value) || []).map((x) => {
      const p = x.properties || {};
      return { name: x.name, status: p.status, code: p.code, startTime: p.startTime, endTime: p.endTime, error: errorOf(p) };
    });
  }

  /** Inputs and outputs of one action in a run (the designer's run view): fetched here from their signed links. */
  const CONTENT_HOST = /^https:\/\/[^/]+\.(logic\.azure\.com|azure-apim\.net|flow\.microsoft\.com|api\.powerplatform\.com|logic\.azure\.us)(:\d+)?\//i;
  const MAX_CONTENT = 512 * 1024;
  async function fetchContent(link) {
    const uri = link && link.uri;
    if (!uri) return undefined;
    if (!CONTENT_HOST.test(uri)) return { unavailable: 'unexpected content host' };
    const tok = flowToken();
    const r = await origFetch.call(window, uri, { headers: tok && !/[?&]sig=/.test(uri) ? { Authorization: tok.auth } : {} });
    if (!r.ok) return { unavailable: `HTTP ${r.status}` };
    const text = await r.text();
    const cut = text.length > MAX_CONTENT;
    const body = cut ? text.slice(0, MAX_CONTENT) : text;
    const parsed = cut ? null : safe(() => JSON.parse(body));
    return parsed != null ? parsed : { truncated: cut, size: text.length, text: body };
  }

  async function runActionIO(id, runId, action) {
    if (!/^[0-9A-Za-z]+$/.test(String(runId || ''))) throw new Error(`Not a run id: "${runId}"`);
    // "@trigger": the trigger of the run (its outputs are triggerBody() / triggerOutputs()).
    const r = action === '@trigger' ? await api('GET', `flows/${checkId(id)}/runs/${runId}`) : await api('GET', `flows/${checkId(id)}/runs/${runId}/actions/${encodeURIComponent(action)}`);
    const p = (action === '@trigger' ? r && r.properties && r.properties.trigger : r && r.properties) || {};
    const [inputs, outputs] = await Promise.all([safeAsync(() => fetchContent(p.inputsLink)), safeAsync(() => fetchContent(p.outputsLink))]);
    return {
      action,
      status: p.status,
      code: p.code,
      startTime: p.startTime,
      endTime: p.endTime,
      error: errorOf(p),
      repetitions: p.repetitionCount,
      inputs,
      outputs,
    };
  }

  async function cancelRun(id, runId) {
    if (!/^[0-9A-Za-z]+$/.test(String(runId || ''))) throw new Error(`Not a run id: "${runId}"`);
    await api('POST', `flows/${checkId(id)}/runs/${runId}/cancel`);
    return { cancelled: runId };
  }

  async function resubmitRun(id, runId) {
    if (!/^[0-9A-Za-z]+$/.test(String(runId || ''))) throw new Error(`Not a run id: "${runId}"`);
    const f = await getFlow(id);
    const trigger = Object.keys((f.definition && f.definition.triggers) || {})[0];
    if (!trigger) throw new Error('The flow has no trigger');
    await api('POST', `flows/${checkId(id)}/triggers/${encodeURIComponent(trigger)}/histories/${runId}/resubmit`);
    return { resubmitted: runId, at: new Date().toISOString() };
  }

  /** A connector's OpenAPI description (operations and their parameters), as the designer reads it. */
  async function getConnector(apiName) {
    if (!/^[A-Za-z0-9_-]+$/.test(String(apiName || ''))) throw new Error(`Not a connector name: "${apiName}"`);
    const env = flowInfo().environment;
    const attempts = [
      () => api('GET', `apis/${apiName}?$expand=swagger`),
      () => api('GET', `apis/${apiName}?export=true`),
      () => api('GET', `apis/${apiName}?$filter=${encodeURIComponent(`environment eq '${env}'`)}&export=true`, null, { host: 'powerapps' }),
    ];
    const errors = [];
    for (const [i, attempt] of attempts.entries()) {
      try {
        const r = await attempt();
        const p = (r && r.properties) || {};
        if (p.swagger && p.swagger.paths) return { api: apiName, lang: navigator.language, displayName: p.displayName, iconUri: p.iconUri, brandColor: p.iconBrandColor, source: i, swagger: p.swagger };
        errors.push(`#${i}: no swagger`);
      } catch (e) {
        errors.push(`#${i}: ${e.message}`);
      }
    }
    throw new Error(`description of ${apiName} not found (${errors.join('; ')})`);
  }

  /**
   * Calls one operation of a connector through a connection of the environment, as the designer does to
   * list the columns of a SharePoint list or a Dataverse table, or to test one action (VS Code asked the user
   * first when the operation changes something). With test: the connector's answer is returned whatever its
   * status. An operation that is not a GET is never sent twice: the second route is tried only when the first
   * one does not exist.
   */
  /**
   * Current values of solution environment variables (parameters('Name (schema)') in a flow), read in the
   * environment's Dataverse with the designer's session. Secrets are never read.
   */
  const ENV_TYPES = { 100000000: 'String', 100000001: 'Number', 100000002: 'Boolean', 100000003: 'JSON', 100000004: 'Data source', 100000005: 'Secret' };
  async function environmentVariables(names) {
    const list = (Array.isArray(names) ? names : []).filter((n) => /^[A-Za-z0-9_]+$/.test(String(n))).slice(0, 100);
    if (!list.length) return [];
    if (!dataverse) throw codedError('notoken', 'no Dataverse session seen yet in this page (the designer calls it while loading): wait or reload the page');
    const filter = list.map((n) => `schemaname eq '${n}'`).join(' or ');
    const url =
      `${dataverse.origin}/api/data/v9.2/environmentvariabledefinitions?$select=schemaname,displayname,type,defaultvalue` +
      `&$expand=environmentvariabledefinition_environmentvariablevalue($select=value)&$filter=${encodeURIComponent(filter)}`;
    const r = await origFetch.call(window, url, { headers: { Authorization: dataverse.auth, Accept: 'application/json', 'OData-Version': '4.0', 'OData-MaxVersion': '4.0' } });
    const text = await r.text();
    const data = safe(() => JSON.parse(text));
    if (!r.ok) throw codedError('api', (data && data.error && data.error.message) || `HTTP ${r.status}`);
    return ((data && data.value) || []).map((d) => {
      const type = ENV_TYPES[d.type] || String(d.type);
      const values = d.environmentvariabledefinition_environmentvariablevalue || [];
      const secret = type === 'Secret';
      return {
        schemaName: d.schemaname,
        displayName: d.displayname,
        type,
        defaultValue: secret ? undefined : d.defaultvalue,
        currentValue: secret || !values.length ? undefined : values[0].value,
        secret: secret || undefined,
      };
    });
  }

  const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
  async function invokeConnector({ api: apiName, connection, method = 'GET', path: opPath, queries, headers, body, test }) {
    if (!/^[A-Za-z0-9_-]+$/.test(String(apiName || '')) || !/^[A-Za-z0-9_.-]+$/.test(String(connection || ''))) throw new Error('bad connector or connection name');
    if (typeof opPath !== 'string' || !opPath.startsWith('/') || /\.\.|[?#]/.test(opPath)) throw new Error('bad operation path');
    method = String(method).toUpperCase();
    if (!METHODS.has(method)) throw new Error(`bad method ${method}`);
    const env = flowInfo().environment;
    const qs = Object.entries(queries || {}).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
    const hdrs = Object.fromEntries(Object.entries(headers || {}).filter(([k]) => !/^(authorization|cookie|host)$/i.test(k)).map(([k, v]) => [k, String(v)]));
    const errors = [];
    const ok = (code) => !code || /^(2\d\d|OK|Accepted|Created|NoContent)$/i.test(String(code));
    // 0. The connector runtime, as the designer calls it: <base>/apis/<api>/connections/<connection><operation path>.
    if (runtimeBase && runtimeToken) {
      const short = apiName.replace(/^shared_/, '');
      const url = `${runtimeBase}/apis/${short}/connections/${encodeURIComponent(connection)}${opPath}${qs ? `?${qs}` : ''}`;
      let r;
      try {
        r = await origFetch.call(window, url, {
          method,
          headers: { ...hdrs, Authorization: runtimeToken.auth, Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
      } catch (e) {
        errors.push(`runtime: ${e.message}`);
      }
      if (r) {
        const text = await r.text();
        const parsed = safe(() => JSON.parse(text));
        const out = { via: 'runtime', status: r.status, body: parsed != null ? parsed : text.slice(0, MAX_CONTENT) };
        if (r.ok || (test && r.status !== 401 && r.status !== 404)) return out;
        const msg = (parsed && parsed.error && (parsed.error.message || parsed.error.code)) || text.slice(0, 300);
        errors.push(`runtime: HTTP ${r.status} ${msg}`);
        if (method !== 'GET') throw new Error(`${errors.join('; ')} (designer: ${JSON.stringify(runtimeHints)})`);
      }
    } else errors.push('runtime: not seen yet (open an action of this connector in the designer once)');
    // 1. The flow service runs the call on the connection.
    try {
      const r = await api('POST', `apis/${apiName}/connections/${connection}/dynamicInvoke`, { request: { method, path: opPath, queries: queries || {}, headers: hdrs, body } });
      const res = r && (r.response || r);
      const code = res && (res.statusCode || res.status);
      const out = { via: 'dynamicInvoke', status: code, body: res && res.body !== undefined ? res.body : r };
      if (test || ok(code)) return out;
      throw Object.assign(new Error(`HTTP ${code}`), { answered: true });
    } catch (e) {
      errors.push(`dynamicInvoke: ${e.message}`);
      if (method !== 'GET' && (e.answered || ![404, 405].includes(e.status))) throw new Error(errors.join('; '));
    }
    // 2. The connection's own endpoint (API Management), with the session the designer uses there.
    try {
      const c = await api('GET', `apis/${apiName}/connections/${connection}?$filter=${encodeURIComponent(`environment eq '${env}'`)}`, null, { host: 'powerapps' });
      const runtime = c && c.properties && c.properties.connectionRuntimeUrl;
      if (!runtime || !/^https:\/\/[^/]+\.azure-apim\.net\//i.test(runtime)) throw new Error('no runtime URL');
      const tok = apimToken || flowToken();
      const r = await origFetch.call(window, `${runtime}${opPath}${qs ? `?${qs}` : ''}`, {
        method,
        headers: { ...hdrs, Authorization: tok.auth, Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await r.text();
      const parsed = safe(() => JSON.parse(text));
      if (test && (r.ok || r.status !== 401)) return { via: 'apim', status: r.status, body: parsed != null ? parsed : text.slice(0, MAX_CONTENT) };
      if (!r.ok) throw new Error(`HTTP ${r.status}${apimToken ? '' : ' (no connector session seen)'}`);
      return { via: 'apim', status: r.status, body: parsed };
    } catch (e) {
      errors.push(`apim: ${e.message}`);
    }
    throw new Error(`${errors.join('; ')}. Designer runtime: ${JSON.stringify(runtimeHints)}. Designer routes seen: ${designerCalls.slice(-6).join(' , ') || 'none (open the action in the designer once)'}`);
  }

  async function createFlow(props) {
    if (!props || typeof props.definition !== 'object' || !props.definition) throw new Error('"definition" is missing');
    const properties = {
      displayName: props.displayName || 'New flow',
      definition: props.definition,
      connectionReferences: props.connectionReferences || {},
      state: props.state === 'Started' ? 'Started' : 'Stopped',
    };
    const created = flowOut(await api('POST', 'flows', { properties }));
    if (properties.state === 'Started' && created.state !== 'Started' && created.id) {
      await safeAsync(() => setFlowState(created.id, 'Started'));
      created.state = 'Started';
    }
    const info = flowInfo();
    if (created.id && GUID.test(created.id)) {
      const next = GUID.test(info.id)
        ? location.href.replace(info.id, created.id)
        : `${location.origin}/environments/${encodeURIComponent(info.environment)}/flows/${created.id}`;
      setTimeout(() => location.assign(next), 500);
    }
    return { id: created.id, displayName: created.displayName, state: created.state };
  }

  async function listConnections() {
    const shape = (c) => ({
      name: c.name,
      apiId: c.properties && c.properties.apiId,
      api: c.properties && c.properties.apiId && c.properties.apiId.split('/').pop(),
      displayName: c.properties && c.properties.displayName,
      iconUri: c.properties && c.properties.iconUri,
      status: safe(() => c.properties.statuses.map((s) => s.status).join(',')),
    });
    try {
      return ((await api('GET', 'connections')) || {}).value.map(shape);
    } catch {
      const env = flowInfo().environment;
      const r = await api('GET', `connections?$filter=${encodeURIComponent(`environment eq '${env}'`)}`, null, { host: 'powerapps' });
      return ((r && r.value) || []).map(shape);
    }
  }

  // ---------------------------------------------------------------------------
  // Store discovery
  // ---------------------------------------------------------------------------
  let store = null;
  let unsubscribe = null;
  let learnedUpdateType = null;
  const recentActions = []; // diagnostics: what the designer dispatches (type + payload keys)

  function fiberOf(el) {
    for (const k of Object.keys(el)) {
      if (k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')) return el[k];
    }
    return null;
  }

  function isDesignerStore(s) {
    if (!s || typeof s.getState !== 'function' || typeof s.dispatch !== 'function' || typeof s.subscribe !== 'function') return false;
    const st = safe(() => s.getState());
    return !!(st && typeof st === 'object' && st.operations && st.workflow);
  }

  /** Walks up from an element inside the designer to the react-redux Provider holding the designer's store. */
  function storeAbove(el) {
    let fiber = null;
    for (let up = 0; el && !fiber && up < 15; up++, el = el.parentElement) fiber = fiberOf(el);
    for (let d = 0; fiber && d < 400; d++, fiber = fiber.return) {
      const p = fiber.memoizedProps;
      if (!p || typeof p !== 'object') continue;
      for (const s of [p.store, p.value && p.value.store, p.value]) if (isDesignerStore(s)) return s;
    }
    return null;
  }

  function findStore() {
    const anchors = [
      document.querySelector('.react-flow__node'),
      document.querySelector('.react-flow'),
      document.querySelector('[class*="msla-designer"]'),
      document.querySelector('[class*="msla-panel"]'),
    ].filter(Boolean);
    for (const a of anchors) {
      const s = safe(() => storeAbove(a));
      if (s) return s;
    }
    return null;
  }

  function attach(s) {
    store = s;
    // Read-only: the store is never modified, only listened to (and written by an edit from VS Code).
    if (!OFF.has('live')) unsubscribe = s.subscribe(scheduleReport);
    hello();
    scheduleReport();
  }

  function record(action) {
    if (!action || typeof action !== 'object' || typeof action.type !== 'string') return;
    const p = action.payload;
    recentActions.push({ type: action.type, payload: p && typeof p === 'object' ? Object.keys(p).slice(0, 10) : typeof p });
    if (recentActions.length > 40) recentActions.shift();
    const first = p && Array.isArray(p.parameters) && p.parameters[0];
    if (p && p.nodeId && first && first.propertiesToUpdate && 'value' in first.propertiesToUpdate) learnedUpdateType = action.type;
  }

  // VS Code learns about the flow as soon as this page can read it (token seen) or shows its designer.
  let helloFor = '';
  function hello(forced) {
    const info = flowInfo();
    const key = `${info.id}|${!!store}|${!!flowToken()}`;
    if (!forced && key === helloFor) return;
    if (!store && !(GUID.test(info.id) && flowToken())) return;
    helloFor = key;
    post({ type: 'flowHello', flow: info, designer: !!store, api: !!flowToken() });
  }

  // Once per page, a short report in VS Code's log (Power Apps X VS Code output) when nothing was found.
  let reportedFor = '';
  const startedAt = Date.now();
  function selfReport() {
    if (!/flows/i.test(location.pathname) || reportedFor === location.href || Date.now() - startedAt < 12000) return;
    reportedFor = location.href;
    const info = flowInfo();
    post({
      type: 'log',
      message: `flow.js${OFF.size ? ` (off: ${[...OFF].join(',')})` : ''} ${window === window.top ? 'top' : 'frame'} ${location.pathname}: flowId=${info.id} env=${info.environment} store=${!!store} reactFlow=${!!document.querySelector('.react-flow')} rfNodes=${document.querySelectorAll('.react-flow__node').length} token=${!!flowToken()} apiBase=${flowApiBase} bearerHosts=${[...seenApiHosts].join(' ') || 'none'}`,
    });
  }

  setInterval(() => {
    safe(() => hello());
    safe(selfReport);
    if (store && isDesignerStore(store) && document.querySelector('.react-flow')) return;
    if (store) {
      // Designer closed or replaced (another flow opened in the same tab).
      safe(() => unsubscribe && unsubscribe());
      store = null;
      lastNodeKey = '';
      lastOutlineKey = '';
    }
    const s = OFF.has('store') ? null : findStore();
    if (s) attach(s);
  }, FIND_MS);

  // ---------------------------------------------------------------------------
  // Reading the designer's state
  // ---------------------------------------------------------------------------
  const state = () => (store ? store.getState() : null);

  let knownName = null; // display name read from the API (the tab title is generic: "Edit your flow")

  function flowInfo() {
    const env = location.pathname.match(/environments\/([^/]+)/i);
    const id = location.pathname.match(/flows\/(?:shared\/)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
    return {
      id: id ? id[1] : 'new',
      environment: env ? decodeURIComponent(env[1]) : null,
      name: knownName || (id ? id[1] : 'Flow'),
      url: location.href,
    };
  }

  function nodeExists(st, id) {
    return !!(id && st && st.operations && st.operations.inputParameters && st.operations.inputParameters[id]);
  }

  /** The action open in the designer's panel (state first, then the selected card on the canvas). */
  function selectedNodeId(st) {
    const p = (st && st.panel) || {};
    const candidates = [
      safe(() => p.operationContent.selectedNodeId),
      p.selectedNodeId,
      safe(() => p.selectedNodes[0]),
      typeof p.selectedNode === 'string' ? p.selectedNode : null,
      safe(() => document.querySelector('.react-flow__node.selected').getAttribute('data-id')),
    ];
    return candidates.find((id) => nodeExists(st, id)) || null;
  }

  function segmentsToText(value) {
    if (!Array.isArray(value)) return value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value);
    return value
      .map((s) => {
        if (!s) return '';
        if (s.type === 'token') return `@{${s.value || (s.token && (s.token.value || s.token.expression)) || ''}}`;
        return s.value == null ? '' : String(s.value);
      })
      .join('');
  }

  function paramsOf(st, nodeId) {
    const groups = safe(() => st.operations.inputParameters[nodeId].parameterGroups) || {};
    const out = [];
    for (const [groupId, g] of Object.entries(groups)) {
      for (const p of (g && g.parameters) || []) {
        if (!p || !p.id) continue;
        const text = segmentsToText(p.value);
        if (p.hideInUI && !text) continue;
        out.push({
          groupId,
          id: p.id,
          key: p.parameterKey || p.parameterName || p.id,
          name: p.parameterName || null,
          label: p.label || p.parameterName || p.id,
          type: p.type || null,
          required: !!p.required,
          text,
        });
      }
    }
    return out;
  }

  function nodeType(st, id) {
    return safe(() => st.workflow.operations[id].type) || safe(() => st.operations.operationInfo[id].type) || null;
  }

  /** Every action with its parent (scope, condition, loop) and the branch it sits in. */
  function outline(st) {
    const ops = safe(() => st.workflow.operations) || {};
    const meta = safe(() => st.workflow.nodesMetadata) || {};
    const ids = [...new Set([...Object.keys(meta), ...Object.keys(ops)])].filter((id) => ops[id] || nodeExists(st, id));
    return ids.map((id) => {
      const m = meta[id] || {};
      let parent = m.graphId && m.graphId !== 'root' ? m.graphId : null;
      const branch = parent && !ops[parent] ? parent : null;
      for (let i = 0; parent && !ops[parent] && i < 10; i++) {
        const pm = meta[parent];
        parent = (pm && (pm.parentNodeId || (pm.graphId !== 'root' ? pm.graphId : null))) || null;
      }
      return { id, type: nodeType(st, id), parent, branch, trigger: !!m.isTrigger };
    });
  }

  // ---------------------------------------------------------------------------
  // Reporting
  // ---------------------------------------------------------------------------
  let reportTimer = null;
  let lastNodeKey = '';
  let lastOutlineKey = '';
  const echoUntil = new Map(); // nodeId -> timestamp

  function scheduleReport() {
    if (reportTimer) return;
    reportTimer = setTimeout(() => {
      reportTimer = null;
      safe(report);
    }, THROTTLE_MS);
  }

  function report() {
    const st = state();
    if (!st) return;
    const nodes = outline(st);
    const okey = JSON.stringify(nodes);
    if (okey !== lastOutlineKey) {
      lastOutlineKey = okey;
      post({ type: 'flowOutline', flow: flowInfo(), nodes });
    }
    const nodeId = selectedNodeId(st);
    if (!nodeId) return;
    const params = paramsOf(st, nodeId);
    const key = JSON.stringify([nodeId, params.map((p) => [p.id, p.text])]);
    if (key === lastNodeKey) return;
    const sameNode = lastNodeKey.startsWith(JSON.stringify([nodeId]).slice(0, -1));
    lastNodeKey = key;
    if (sameNode && Date.now() < (echoUntil.get(nodeId) || 0)) return; // our own edit coming back
    post({ type: 'flowNode', flow: flowInfo(), nodeId, nodeType: nodeType(st, nodeId), params });
  }

  // ---------------------------------------------------------------------------
  // Writing parameters
  // ---------------------------------------------------------------------------

  /** Splits "text @{expr} text" into literal and expression parts; quotes inside expressions are honoured. */
  function splitExpressions(text) {
    const parts = [];
    let i = 0;
    let lit = '';
    while (i < text.length) {
      if (text[i] === '@' && text[i + 1] === '{') {
        let depth = 1;
        let j = i + 2;
        let inStr = false;
        for (; j < text.length && depth > 0; j++) {
          const c = text[j];
          if (inStr) {
            if (c === "'") {
              if (text[j + 1] === "'") j++;
              else inStr = false;
            }
          } else if (c === "'") inStr = true;
          else if (c === '{') depth++;
          else if (c === '}') depth--;
        }
        if (depth === 0) {
          if (lit) parts.push({ literal: lit });
          lit = '';
          parts.push({ expr: text.slice(i + 2, j - 1) });
          i = j;
          continue;
        }
      }
      lit += text[i++];
    }
    if (lit) parts.push({ literal: lit });
    return parts;
  }

  /** Same value, spaces around expressions aside (a reused token keeps its own spelling). */
  const normalize = (t) => JSON.stringify(splitExpressions(t).map((p) => ('expr' in p ? { expr: p.expr.trim() } : p)));
  const sameText = (a, b) => a === b || normalize(a) === normalize(b);

  function anyFxToken(st) {
    const groups = safe(() => Object.values(st.operations.inputParameters)) || [];
    for (const ip of groups) {
      for (const g of Object.values((ip && ip.parameterGroups) || {})) {
        for (const p of (g && g.parameters) || []) {
          for (const s of Array.isArray(p.value) ? p.value : []) {
            if (s && s.type === 'token' && s.token && s.token.tokenType === 'fx') return s.token;
          }
        }
      }
    }
    return null;
  }

  /** Text -> designer value segments. Expressions already present keep their token (dynamic content chips). */
  function textToSegments(st, text, current) {
    const existing = new Map();
    for (const s of Array.isArray(current) ? current : []) {
      if (s && s.type === 'token') existing.set(String(s.value || '').trim(), s);
    }
    const tpl = anyFxToken(st);
    const used = new Set();
    const segs = splitExpressions(text).map((part) => {
      if ('literal' in part) return { id: uid(), type: 'literal', value: part.literal };
      const prev = existing.get(part.expr.trim());
      if (prev) {
        const seg = used.has(prev) ? { ...prev, id: uid() } : prev;
        used.add(prev);
        return seg;
      }
      return {
        id: uid(),
        type: 'token',
        value: part.expr,
        token: {
          ...(tpl ? { brandColor: tpl.brandColor, icon: tpl.icon } : { brandColor: '#AD008C' }),
          key: 'inapplicable',
          tokenType: 'fx',
          title: part.expr,
          value: part.expr,
        },
      };
    });
    return segs.length ? segs : [{ id: uid(), type: 'literal', value: '' }];
  }

  function findParam(st, nodeId, groupId, id) {
    const g = safe(() => st.operations.inputParameters[nodeId].parameterGroups[groupId]);
    return g && (g.parameters || []).find((p) => p.id === id);
  }

  function setParams(nodeId, edits) {
    let st = state();
    if (!st) throw new Error('Power Automate designer not found');
    if (!nodeExists(st, nodeId)) throw new Error(`Action "${nodeId}" not found in the flow`);
    const parameters = edits.map((e) => {
      const p = findParam(st, nodeId, e.groupId, e.id);
      if (!p) throw new Error(`Parameter "${e.id}" not found on "${nodeId}"`);
      return { groupId: e.groupId, parameterId: e.id, propertiesToUpdate: { value: textToSegments(st, e.text, p.value), preservedValue: undefined } };
    });
    const applied = () => {
      const now = state();
      return edits.every((e) => sameText(segmentsToText(safe(() => findParam(now, nodeId, e.groupId, e.id).value)), e.text));
    };
    echoUntil.set(nodeId, Date.now() + ECHO_MS);
    const types = [...new Set([learnedUpdateType, ...DEFAULT_UPDATE_TYPES].filter(Boolean))];
    for (const type of types) {
      store.dispatch({ type, payload: { nodeId, parameters, isUserAction: true } });
      if (applied()) {
        for (const a of DIRTY_ACTIONS) safe(() => store.dispatch(a)); // unknown types are ignored by Redux
        return { type };
      }
    }
    throw new Error('The designer did not take the change (designer version not supported: use the Diagnostic button)');
  }

  /** Selects an action on the canvas, as a click would (opens its panel). */
  function selectNode(nodeId) {
    const el = document.querySelector(`.react-flow__node[data-id="${CSS.escape(nodeId)}"]`);
    if (!el) throw new Error(`Action "${nodeId}" is not on the canvas (collapsed scope?)`);
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const target = el.querySelector('[role="button"], button, [class*="msla-card"]') || el;
    target.click();
    return true;
  }

  // ---------------------------------------------------------------------------
  // Messages from VS Code
  // ---------------------------------------------------------------------------
  const API_REQUESTS = ['flowGet', 'flowSave', 'flowCreate', 'flowConnections', 'flowRun', 'flowRuns', 'flowRunActions', 'flowSetState', 'flowRunActionIO', 'flowCancelRun', 'flowResubmitRun', 'flowConnector', 'flowInvoke', 'flowEnvVars'];

  window.addEventListener('message', async (e) => {
    if (e.source !== window || !e.data || e.data.channel !== IN) return;
    const m = e.data.msg || {};
    if (m.type === 'resync') {
      lastNodeKey = '';
      lastOutlineKey = '';
      safe(() => hello(true));
      return scheduleReport();
    }
    // Flow API requests: the frame that holds a session for this environment. Designer requests: the frame with the store.
    const isApi = API_REQUESTS.includes(m.type);
    if (isApi ? !(flowInfo().environment && flowToken()) : !store) return;
    const respond = (ok, data, error) => post({ type: 'response', id: m.id, ok, data, error });
    try {
      switch (m.type) {
        case 'flowGet':
          return respond(true, await getFlow(m.flowId || flowInfo().id));
        case 'flowSave':
          return respond(true, await saveFlow(m.flowId, m.properties, { expectedModified: m.expectedModified, force: !!m.force }));
        case 'flowCreate':
          return respond(true, await createFlow(m.properties));
        case 'flowConnections':
          return respond(true, await listConnections());
        case 'flowRun':
          return respond(true, await runFlow(m.flowId, m.body));
        case 'flowRuns':
          return respond(true, await listRuns(m.flowId, m.top));
        case 'flowRunActions':
          return respond(true, await runActions(m.flowId, m.runId));
        case 'flowRunActionIO':
          return respond(true, await runActionIO(m.flowId, m.runId, m.action));
        case 'flowCancelRun':
          return respond(true, await cancelRun(m.flowId, m.runId));
        case 'flowResubmitRun':
          return respond(true, await resubmitRun(m.flowId, m.runId));
        case 'flowConnector':
          return respond(true, await getConnector(m.api));
        case 'flowEnvVars':
          return respond(true, await environmentVariables(m.names));
        case 'flowInvoke':
          return respond(true, await invokeConnector(m));
        case 'flowSetState':
          await setFlowState(m.flowId, m.state);
          return respond(true, { state: m.state });
        case 'flowSetParams':
          return respond(true, setParams(m.nodeId, m.edits || []));
        case 'flowSelect':
          return respond(true, selectNode(m.nodeId));
        case 'flowNodeParams': {
          const st = state();
          return respond(true, { nodeId: m.nodeId, nodeType: nodeType(st, m.nodeId), params: paramsOf(st, m.nodeId) });
        }
        case 'flowDefinition':
          // The definition as loaded/last saved (the designer rebuilds it from its state on save).
          return respond(true, { flow: flowInfo(), operations: safe(() => state().workflow.operations) || {} });
        default:
          return undefined; // not a flow message
      }
    } catch (err) {
      respond(false, null, String(err && err.message ? err.message : err));
    }
  });

  function diagnose() {
    const st = safe(state);
    const nodeId = st && selectedNodeId(st);
    const sample = nodeId && safe(() => Object.values(st.operations.inputParameters[nodeId].parameterGroups)[0].parameters[0]);
    return {
      url: location.href,
      reactFlow: !!document.querySelector('.react-flow'),
      storeFound: !!store,
      stateKeys: st ? Object.keys(st) : null,
      panelKeys: st && st.panel ? Object.keys(st.panel) : null,
      operationsKeys: st && st.operations ? Object.keys(st.operations) : null,
      workflowKeys: st && st.workflow ? Object.keys(st.workflow) : null,
      selected: nodeId,
      actions: st ? outline(st).length : 0,
      sampleParam: sample ? { keys: Object.keys(sample), value: safe(() => JSON.parse(JSON.stringify(sample.value)).slice(0, 3)) } : null,
      learnedUpdateType,
      off: [...OFF],
      api: { base: flowApiBase, hosts: [...tokens.keys()], flow: flowInfo(), apim: !!apimToken, runtimeBase, runtimeHints, designerCalls },
      recentActions: recentActions.slice(-25),
    };
  }

  window.__paFlowBridge = { diagnose };
})();
