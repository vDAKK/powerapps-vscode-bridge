'use strict';

// Checks of a flow (flow.json: { displayName, state, definition, connectionReferences }) before it is sent
// to Power Automate. Pure functions, no VS Code API: the problems found carry a path and a name to locate.
//   check(flow) -> [{ severity: 'error' | 'warning', message, name? }]

const RUN_AFTER_STATUSES = new Set(['Succeeded', 'Failed', 'Skipped', 'TimedOut']);
const { checkParams } = require('./flow-schema');
const CONNECTOR_TYPES = new Set(['OpenApiConnection', 'OpenApiConnectionWebhook', 'OpenApiConnectionNotification']);
const ACTION_REF = /\b(body|outputs|actions|result)\(\s*'((?:[^']|'')*)'\s*\)/g;
const LOOP_REF = /\b(items|iterationIndexes)\(\s*'((?:[^']|'')*)'\s*\)/g;

/** Every container of actions: [{ owner, path, actions }] (owner null for the top level). */
function containers(definition) {
  const out = [];
  const visit = (actions, owner, path) => {
    if (!actions || typeof actions !== 'object') return;
    out.push({ owner, path, actions });
    for (const [name, a] of Object.entries(actions)) {
      if (!a || typeof a !== 'object') continue;
      const p = `${path}.${name}`;
      if (a.actions) visit(a.actions, name, `${p}.actions`);
      if (a.else && a.else.actions) visit(a.else.actions, name, `${p}.else.actions`);
      if (a.cases && typeof a.cases === 'object') {
        for (const [c, v] of Object.entries(a.cases)) if (v && v.actions) visit(v.actions, name, `${p}.cases.${c}.actions`);
      }
      if (a.default && a.default.actions) visit(a.default.actions, name, `${p}.default.actions`);
    }
  };
  visit(definition.actions, null, 'actions');
  return out;
}

function strings(value, cb, path = '') {
  if (typeof value === 'string') cb(value, path);
  else if (Array.isArray(value)) value.forEach((v, i) => strings(v, cb, `${path}[${i}]`));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) strings(v, cb, path ? `${path}.${k}` : k);
}

/** Unbalanced @{ … } in a string (quotes inside expressions honoured). */
function unbalanced(text) {
  for (let i = text.indexOf('@{'); i >= 0; i = text.indexOf('@{', i + 2)) {
    if (text[i - 1] === '@') continue; // @@{ is an escaped literal
    let depth = 1;
    let inStr = false;
    let j = i + 2;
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
    if (depth > 0) return true;
    i = j - 2;
  }
  return false;
}

/**
 * @param {object} flow   flow.json ({ definition, connectionReferences, state })
 * @param {object} [opts] schemaFor(api) -> { operations } of a connector, when known: parameter checks
 */
function check(flow, opts = {}) {
  const problems = [];
  const err = (message, name) => problems.push({ severity: 'error', message, name });
  const warn = (message, name) => problems.push({ severity: 'warning', message, name });

  if (!flow || typeof flow !== 'object' || Array.isArray(flow)) return [{ severity: 'error', message: 'flow.json must be an object' }];
  const def = flow.definition;
  if (!def || typeof def !== 'object') return [{ severity: 'error', message: '"definition" is missing' }];
  if (flow.state != null && flow.state !== 'Started' && flow.state !== 'Stopped') err(`"state" must be "Started" or "Stopped" (not "${flow.state}")`);
  const triggers = def.triggers && typeof def.triggers === 'object' ? Object.keys(def.triggers) : [];
  if (!triggers.length) err('"definition.triggers" needs one trigger');
  if (triggers.length > 1) warn('Power Automate flows have a single trigger');
  if (!def.actions || typeof def.actions !== 'object') err('"definition.actions" is missing (use {} for none)');

  const all = containers(def);
  const owner = new Map(); // action name -> container owner
  const typeOf = new Map();
  for (const c of all) {
    for (const [name, a] of Object.entries(c.actions)) {
      if (owner.has(name) || triggers.includes(name)) err(`The name "${name}" is used twice: action names must be unique in the whole flow`, name);
      owner.set(name, c.owner);
      typeOf.set(name, a && a.type);
      if (!a || typeof a !== 'object' || typeof a.type !== 'string') err(`Action "${name}" has no "type"`, name);
    }
  }

  // runAfter: same container only, known statuses, no cycle.
  for (const c of all) {
    const names = Object.keys(c.actions);
    const edges = new Map();
    for (const name of names) {
      const ra = c.actions[name] && c.actions[name].runAfter;
      if (ra == null) continue;
      if (typeof ra !== 'object' || Array.isArray(ra)) {
        err(`"runAfter" of "${name}" must be an object`, name);
        continue;
      }
      edges.set(name, Object.keys(ra));
      for (const [dep, statuses] of Object.entries(ra)) {
        if (!c.actions[dep]) {
          err(
            owner.has(dep)
              ? `"${name}" runs after "${dep}", which is in another scope: runAfter only links actions of the same block`
              : `"${name}" runs after "${dep}", which does not exist`,
            name
          );
        }
        if (!Array.isArray(statuses) || !statuses.length) err(`"runAfter.${dep}" of "${name}" must list statuses, e.g. ["Succeeded"]`, name);
        else for (const st of statuses) if (!RUN_AFTER_STATUSES.has(st)) err(`Unknown runAfter status "${st}" in "${name}" (Succeeded, Failed, Skipped or TimedOut)`, name);
      }
    }
    const firsts = names.filter((n) => !edges.get(n) || !edges.get(n).length);
    if (names.length && !firsts.length) err(`No action of ${c.owner ? `"${c.owner}"` : 'the flow'} starts first: every one has a runAfter`, c.owner || undefined);
    // Cycle detection (DFS).
    const state = new Map();
    const dfs = (n, trail) => {
      if (state.get(n) === 2) return false;
      if (state.get(n) === 1) {
        err(`runAfter cycle: ${[...trail, n].join(' → ')}`, n);
        return true;
      }
      state.set(n, 1);
      for (const d of edges.get(n) || []) if (c.actions[d] && dfs(d, [...trail, n])) return true;
      state.set(n, 2);
      return false;
    };
    for (const n of names) if (dfs(n, [])) break;
  }

  // Connector actions need their connection reference.
  const refs = flow.connectionReferences && typeof flow.connectionReferences === 'object' ? flow.connectionReferences : {};
  const visitConnectors = (actions) => {
    for (const [name, a] of Object.entries(actions || {})) {
      if (!a || typeof a !== 'object') continue;
      if (CONNECTOR_TYPES.has(a.type)) {
        const host = (a.inputs && a.inputs.host) || {};
        const ref = typeof host.connectionName === 'string' ? host.connectionName : host.connection && host.connection.referenceName;
        if (!ref) err(`Connector action "${name}" has no inputs.host.connectionName`, name);
        else if (!String(ref).startsWith('@') && !refs[ref]) err(`"${name}" uses the connection "${ref}", missing from "connectionReferences"`, name);
        if (!host.operationId) err(`Connector action "${name}" has no inputs.host.operationId`, name);
      }
    }
  };
  for (const c of all) visitConnectors(c.actions);
  for (const [name, t] of Object.entries(def.triggers || {})) {
    if (t && CONNECTOR_TYPES.has(t.type)) visitConnectors({ [name]: t });
  }
  for (const [key, r] of Object.entries(refs)) {
    if (!r || typeof r !== 'object' || !(r.connectionName || r.connection || r.connectionReferenceLogicalName)) {
      err(`connectionReferences["${key}"] needs a "connectionName" (see _connections.json)`);
    }
  }

  // Expressions: references to actions and loops that exist; balanced @{ }.
  const declared = new Set(Object.keys(def.parameters || {}));
  const loops = new Set([...typeOf].filter(([, t]) => t === 'Foreach' || t === 'Until').map(([n]) => n));
  const seen = new Set();
  strings(def, (text, path) => {
    const where = path.split('.').find((p) => owner.has(p)) || undefined;
    for (const m of text.matchAll(ACTION_REF)) {
      const n = m[2].replace(/''/g, "'");
      if (!owner.has(n) && !triggers.includes(n) && !seen.has(`a:${n}`)) {
        seen.add(`a:${n}`);
        err(`${m[1]}('${n}') refers to an action that does not exist`, where);
      }
    }
    for (const m of text.matchAll(LOOP_REF)) {
      const n = m[2].replace(/''/g, "'");
      if (!loops.has(n) && !seen.has(`l:${n}`)) {
        seen.add(`l:${n}`);
        err(`${m[1]}('${n}') needs a loop (Apply to each / Until) named "${n}"`, where);
      }
    }
    for (const m of text.matchAll(/\bparameters\(\s*'((?:[^']|'')*)'\s*\)/g)) {
      const n = m[1].replace(/''/g, "'");
      if (!declared.has(n) && !seen.has(`p:${n}`)) {
        seen.add(`p:${n}`);
        err(`parameters('${n}') is not declared in "definition.parameters" (see _parameters.json)`, where);
      }
    }
    if (unbalanced(text) && !seen.has(`u:${path}`)) {
      seen.add(`u:${path}`);
      warn(`Unclosed @{ in ${path}`, where);
    }
  });

  // Connector parameters, against the connector's description (when VS Code has it).
  if (typeof opts.schemaFor === 'function') {
    const visit = (fn) => {
      for (const c of all) for (const [name, a] of Object.entries(c.actions)) if (a && CONNECTOR_TYPES.has(a.type)) fn(name, a);
      for (const [name, t] of Object.entries(def.triggers || {})) if (t && CONNECTOR_TYPES.has(t.type)) fn(name, t);
    };
    problems.push(...checkParams(flow, opts.schemaFor, visit, opts.columnsFor));
  }
  return problems;
}

module.exports = { check, containers };
