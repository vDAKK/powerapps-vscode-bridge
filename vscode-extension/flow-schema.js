'use strict';

// Connector operations and their parameters, from the connector's OpenAPI (swagger) description, in the
// names a flow uses: path / query / header parameters as they are, body properties joined with "/"
// (e.g. "emailMessage/To"). Pure: no VS Code API.

const MAX_DEPTH = 4;
const DYNAMIC_KEYS = ['x-ms-dynamic-values', 'x-ms-dynamic-list', 'x-ms-dynamic-schema', 'x-ms-dynamic-properties', 'x-ms-dynamic-tree'];
const isDynamic = (o) => !!o && DYNAMIC_KEYS.some((k) => o[k]);

/** The operation that gives the properties of a dynamic body (columns of a list…), and where they are in its answer. */
function dynamicSource(s) {
  const d = s['x-ms-dynamic-properties'] || s['x-ms-dynamic-schema'];
  if (!d || !d.operationId) return undefined;
  const params = {};
  for (const [k, v] of Object.entries(d.parameters || {})) {
    if (typeof v === 'string') params[k] = { from: v };
    else if (v && (v.parameter || v.parameterReference)) params[k] = { from: v.parameter || v.parameterReference };
    else if (v && v.value !== undefined) params[k] = { value: v.value };
  }
  return { operationId: d.operationId, params, valuePath: d.itemValuePath || d['value-path'] || '' };
}

/**
 * The request that reads the dynamic properties of an action's parameter (e.g. the columns of the list
 * named by "dataset" and "table"), or null when a value it needs is not a plain value (an expression).
 */
function dynamicRequest(operations, source, given) {
  const op = source && operations[source.operationId];
  if (!op || op.method !== 'GET') return null;
  const args = {};
  for (const [k, spec] of Object.entries(source.params)) {
    const v = spec.value !== undefined ? spec.value : given[spec.from];
    if (v == null || (typeof v === 'string' && (v.startsWith('@') || !v.trim())) || typeof v === 'object') return null;
    args[k] = String(v);
  }
  const queries = {};
  let p = op.path.replace(/^\/\{connectionId\}/, '');
  for (const prm of op.params) {
    const v = args[prm.name];
    if (prm.in === 'path') {
      if (v == null) return null;
      const enc = prm.encoding === 'double' ? encodeURIComponent(encodeURIComponent(v)) : encodeURIComponent(v);
      p = p.split(`{${prm.name}}`).join(enc);
    } else if (prm.in === 'query' && v != null) queries[prm.name] = v;
    else if (prm.in === 'query' && prm.required && prm.default !== undefined) queries[prm.name] = String(prm.default);
  }
  if (/\{[^}]+\}/.test(p)) return null;
  return { path: p, queries, key: `${source.operationId}|${JSON.stringify(args)}` };
}

/** An expression Power Automate would compute at run time (not a plain value): "@x" or "...@{x}...". */
const isExpression = (v) => typeof v === 'string' && ((v.startsWith('@') && !v.startsWith('@@')) || v.includes('@{'));

/**
 * The HTTP request of a connector action, from its operation and parameter values (as in flow.json:
 * body properties joined with "/"). unresolved: parameters holding expressions (need test values).
 */
function operationRequest(op, values) {
  const given = { ...(values || {}) };
  for (const p of op.params) if (given[p.name] === undefined && p.default !== undefined && (p.required || p.visibility === 'internal')) given[p.name] = p.default;
  const unresolved = [];
  const missing = [];
  const walk = (v, name) => {
    if (isExpression(v)) unresolved.push(name);
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${name}[${i}]`));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${name}/${k}`);
  };
  for (const [k, v] of Object.entries(given)) walk(v, k);
  const bodyRoot = (op.params.find((p) => p.in === 'body') || {}).name;
  const root = bodyRoot ? bodyRoot.split('/')[0] : null;
  let p = op.path.replace(/^\/\{connectionId\}/, '');
  const queries = {};
  const headers = {};
  let body;
  for (const prm of op.params) {
    if (prm.in === 'body') continue;
    const v = given[prm.name];
    if (v === undefined) {
      if (prm.required) missing.push(prm.name);
      continue;
    }
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    if (prm.in === 'path') p = p.split(`{${prm.name}}`).join(prm.encoding === 'double' ? encodeURIComponent(encodeURIComponent(s)) : encodeURIComponent(s));
    else if (prm.in === 'query') queries[prm.name] = s;
    else if (prm.in === 'header') headers[prm.name] = s;
  }
  if (root) {
    for (const [k, v] of Object.entries(given)) {
      if (k === root) body = v;
      else if (k.startsWith(root + '/')) {
        if (!body || typeof body !== 'object') body = {};
        const parts = k.slice(root.length + 1).split('/');
        let o = body;
        parts.slice(0, -1).forEach((x) => (o = o[x] && typeof o[x] === 'object' ? o[x] : (o[x] = {})));
        o[parts[parts.length - 1]] = v;
      }
    }
    if (body === undefined && op.params.some((x) => x.in === 'body' && x.required)) missing.push(root);
  }
  const pathLeft = p.match(/\{([^}]+)\}/g);
  if (pathLeft) missing.push(...pathLeft.map((x) => x.slice(1, -1)).filter((x) => !missing.includes(x)));
  return { method: op.method, path: p, queries, headers, body, unresolved, missing };
}

/** The properties (columns) described by an answer of that request: [{ name, title, type, required, readOnly, enum }]. */
function columnsFrom(body, valuePath) {
  let s = body;
  for (const seg of String(valuePath || '').split('/').filter(Boolean)) {
    if (!s || typeof s !== 'object') return [];
    const k = Object.keys(s).find((x) => x.toLowerCase() === seg.toLowerCase());
    s = k ? s[k] : undefined;
  }
  if (s && s.schema && !s.properties) s = s.schema;
  if (s && s.items && s.items.properties && !s.properties) s = s.items;
  const props = (s && s.properties) || {};
  const req = new Set(Array.isArray(s && s.required) ? s.required : []);
  return Object.entries(props).map(([name, v]) => ({
    name,
    title: (v && (v['x-ms-summary'] || v.title)) || undefined,
    type: (v && v.type) || undefined,
    required: req.has(name) || undefined,
    readOnly: (v && (v.readOnly || v['x-ms-permission'] === 'read-only')) || undefined,
    enum: v && Array.isArray(v.enum) ? v.enum.slice(0, 50) : undefined,
  }));
}

function flatten(swagger) {
  const sw = swagger || {};
  const resolve = (o, depth = 0) => {
    let cur = o;
    while (cur && typeof cur.$ref === 'string' && depth++ < 20) {
      const m = cur.$ref.match(/^#\/(definitions|parameters|responses)\/(.+)$/);
      const next = m && sw[m[1]] && sw[m[1]][decodeURIComponent(m[2]).replace(/~1/g, '/').replace(/~0/g, '~')];
      if (!next) return { ...cur, $ref: undefined };
      cur = { ...next, ...Object.fromEntries(Object.entries(cur).filter(([k]) => k !== '$ref')) };
    }
    return cur || {};
  };
  const text = (s, max = 200) => (typeof s === 'string' && s.trim() ? (s.length > max ? s.slice(0, max - 1) + '…' : s.trim()) : undefined);

  const operations = {};
  for (const [p, item] of Object.entries(sw.paths || {})) {
    if (!item || typeof item !== 'object') continue;
    const common = item.parameters || [];
    for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
      const op = item[method];
      if (!op || !op.operationId) continue;
      const params = [];
      const leaf = (name, s, required, inside) => {
        params.push({
          name,
          in: inside,
          required: !!required || undefined,
          type: s.type || (s.properties ? 'object' : undefined),
          summary: text(s['x-ms-summary'] || s.title),
          description: text(s.description),
          enum: Array.isArray(s.enum) ? s.enum.slice(0, 50) : undefined,
          default: s.default,
          visibility: s['x-ms-visibility'],
          dynamic: isDynamic(s) || undefined,
          encoding: s['x-ms-url-encoding'],
        });
      };
      const body = (prefix, schema, required, depth) => {
        const s = resolve(schema);
        if (isDynamic(s)) {
          // Properties known only at design time (e.g. the columns of a SharePoint list): any name under prefix.
          params.push({ name: prefix, in: 'body', required: !!required || undefined, type: s.type || 'object', summary: text(s['x-ms-summary'] || s.title), dynamic: true, open: true, source: dynamicSource(s) });
          return;
        }
        const props = s.properties && typeof s.properties === 'object' ? Object.entries(s.properties) : [];
        if (!props.length || depth >= MAX_DEPTH) return leaf(prefix, s, required, 'body');
        const req = new Set(Array.isArray(s.required) ? s.required : []);
        for (const [k, v] of props) {
          const rv = resolve(v);
          if (rv['x-ms-visibility'] === 'internal' && rv.default === undefined && !req.has(k)) continue;
          body(`${prefix}/${k}`, rv, required && req.has(k), depth + 1);
        }
      };
      for (const raw of [...common, ...(op.parameters || [])]) {
        const prm = resolve(raw);
        if (!prm.name || prm.name === 'connectionId') continue;
        if (prm.in === 'body') body(prm.name, prm.schema || {}, prm.required, 0);
        else leaf(prm.name, prm, prm.required, prm.in);
      }
      // A parameter defined twice (path item and operation): keep the operation's.
      const byName = new Map();
      for (const x of params) byName.set(x.name, JSON.parse(JSON.stringify(x)));
      operations[op.operationId] = {
        summary: text(op.summary, 120),
        description: text(op.description, 300),
        deprecated: op.deprecated || undefined,
        visibility: op['x-ms-visibility'],
        trigger: op['x-ms-trigger'] || undefined,
        method: method.toUpperCase(),
        path: p,
        params: [...byName.values()],
      };
    }
  }
  return operations;
}

/** The connector name of a connector action or trigger (e.g. "shared_office365"). */
function apiOf(a, refs) {
  const host = (a && a.inputs && a.inputs.host) || {};
  if (typeof host.apiId === 'string' && host.apiId) return host.apiId.split('/').pop();
  const name = typeof host.connectionName === 'string' ? host.connectionName : host.connection && host.connection.referenceName;
  const ref = name && refs && refs[name];
  const id = ref && ((ref.api && ref.api.name) || ref.id);
  return id ? String(id).split('/').pop() : name || null;
}

/** Problems of connector parameters, given the connectors known (api -> { operations }). Warnings only. */
function checkParams(flow, schemaFor, visit, columnsFor) {
  const problems = [];
  const warn = (message, name) => problems.push({ severity: 'warning', message, name });
  const refs = (flow && flow.connectionReferences) || {};
  visit((name, a) => {
    const api = apiOf(a, refs);
    const conn = api && schemaFor(api);
    if (!conn || !conn.operations) return;
    const opId = a.inputs && a.inputs.host && a.inputs.host.operationId;
    if (!opId) return;
    const op = conn.operations[opId];
    if (!op) {
      warn(`"${name}": the connector ${conn.displayName || api} has no operation "${opId}" (see _connectors/${api}.json)`, name);
      return;
    }
    if (op.deprecated) warn(`"${name}": the operation ${opId} is deprecated${op.summary ? ` (${op.summary})` : ''}`, name);
    const given = (a.inputs && a.inputs.parameters) || {};
    if (typeof given !== 'object') return;
    const keys = Object.keys(given);
    const known = new Set(op.params.map((p) => p.name));
    const open = op.params.filter((p) => p.open).map((p) => p.name);
    // Dynamic parameters whose properties are known (columns of the list / table named by the action).
    const columns = new Map();
    if (typeof columnsFor === 'function') {
      for (const p of op.params) {
        if (!p.open || !p.source) continue;
        const cols = columnsFor(api, conn, p, given);
        if (cols && cols.length) columns.set(p.name, cols);
      }
    }
    for (const [o, cols] of columns) {
      const names = new Set(cols.map((c) => c.name));
      for (const k of keys) {
        if (!k.startsWith(o + '/')) continue;
        const col = k.slice(o.length + 1).split('/')[0];
        if (!names.has(col)) {
          const byTitle = cols.find((c) => c.title && c.title.toLowerCase() === col.toLowerCase());
          warn(`"${name}": no column "${col}"${byTitle ? ` (its internal name is "${byTitle.name}")` : ''} (see _columns.json)`, name);
        }
      }
      for (const c of cols) {
        if (!c.required || c.readOnly) continue;
        if (!keys.some((k) => k === `${o}/${c.name}` || k.startsWith(`${o}/${c.name}/`))) warn(`"${name}": the required column "${c.name}"${c.title ? ` (${c.title})` : ''} is missing`, name);
      }
    }
    for (const k of keys) {
      if (known.has(k)) continue;
      if (open.some((o) => k === o || k.startsWith(o + '/'))) continue;
      if (op.params.some((p) => p.name.startsWith(k + '/'))) continue; // a whole object given at once
      warn(`"${name}": ${opId} has no parameter "${k}" (see _connectors/${api}.json)`, name);
    }
    for (const p of op.params) {
      if (!p.required || p.default !== undefined || p.visibility === 'internal' || p.open) continue;
      const parts = p.name.split('/');
      const has = keys.some((k) => k === p.name || parts.some((_, i) => i && parts.slice(0, i).join('/') === k));
      if (!has) warn(`"${name}": the required parameter "${p.name}" of ${opId} is missing`, name);
    }
  });
  return problems;
}

module.exports = { flatten, apiOf, checkParams, dynamicRequest, columnsFrom, operationRequest, isExpression };
