'use strict';

// What changes between two versions of a flow (flow.json): actions added, removed, changed (which parts),
// moved to another block; name, state, connections. Pure: no VS Code API.

const { containers } = require('./flow-check');

const CHILD_KEYS = new Set(['actions', 'else', 'cases', 'default']);

/** JSON with sorted keys: two objects that differ only by key order compare equal. */
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  return JSON.stringify(v === undefined ? null : v);
}

/** Readable name of a block: Condition/no, Switch/case 2, Loop… ('' for the top level). */
function blockName(c) {
  if (!c.owner) return '';
  const m = c.path.match(/\.(else|default|cases\.([^.]+))\.actions$/);
  return m ? `${c.owner}/${m[2] || m[1]}` : c.owner;
}

/** Every action and trigger: name -> { action without its inner actions, block }. */
function index(flow) {
  const def = (flow && flow.definition) || {};
  const out = new Map();
  for (const [name, t] of Object.entries(def.triggers || {})) out.set(name, { a: t, block: '(trigger)', trigger: true });
  for (const c of containers(def)) {
    for (const [name, a] of Object.entries(c.actions)) {
      const own = a && typeof a === 'object' ? Object.fromEntries(Object.entries(a).filter(([k]) => !CHILD_KEYS.has(k))) : a;
      out.set(name, { a: own, block: blockName(c) });
    }
  }
  return out;
}

/** The parts of an action that changed: "inputs" is split into its parameters for connector actions. */
function changedParts(a, b) {
  const parts = [];
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  for (const k of keys) {
    if (stable(a && a[k]) === stable(b && b[k])) continue;
    const pa = a && a.inputs && a.inputs.parameters;
    const pb = b && b.inputs && b.inputs.parameters;
    if (k === 'inputs' && (pa || pb) && stable({ ...a.inputs, parameters: 0 }) === stable({ ...b.inputs, parameters: 0 })) {
      const names = new Set([...Object.keys(pa || {}), ...Object.keys(pb || {})]);
      for (const n of names) if (stable((pa || {})[n]) !== stable((pb || {})[n])) parts.push(n);
    } else parts.push(k);
  }
  return parts;
}

/**
 * @returns {{ changes: { kind: 'added'|'removed'|'changed'|'moved'|'flow', name: string, parts?: string[] }[] }}
 */
function diffFlow(before, after) {
  const changes = [];
  if ((before && before.displayName) !== (after && after.displayName)) changes.push({ kind: 'flow', name: 'displayName' });
  if ((before && before.state) !== (after && after.state)) changes.push({ kind: 'flow', name: 'state' });
  if (stable(before && before.connectionReferences) !== stable(after && after.connectionReferences)) changes.push({ kind: 'flow', name: 'connectionReferences' });
  const pick = (f) => Object.fromEntries(Object.entries((f && f.definition) || {}).filter(([k]) => k !== 'triggers' && k !== 'actions'));
  if (stable(pick(before)) !== stable(pick(after))) changes.push({ kind: 'flow', name: 'definition' });
  const a = index(before);
  const b = index(after);
  for (const [name, x] of b) {
    const y = a.get(name);
    if (!y) changes.push({ kind: 'added', name, trigger: x.trigger || undefined });
    else {
      if (x.block !== y.block) changes.push({ kind: 'moved', name, parts: [`${y.block || '(top)'} → ${x.block || '(top)'}`] });
      const parts = changedParts(y.a, x.a);
      if (parts.length) changes.push({ kind: 'changed', name, parts, trigger: x.trigger || undefined });
    }
  }
  for (const name of a.keys()) if (!b.has(name)) changes.push({ kind: 'removed', name });
  return { changes };
}

/** One line per change, for a dialog or a report. */
function describe(changes, t = {}) {
  const L = { added: '+', removed: '−', changed: '~', moved: '↷', flow: '•', ...t };
  return changes.map((c) => `${L[c.kind] || ''} ${c.name}${c.parts && c.parts.length ? ` (${c.parts.slice(0, 6).join(', ')}${c.parts.length > 6 ? ', …' : ''})` : ''}`);
}

module.exports = { diffFlow, describe, stable };
