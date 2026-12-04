'use strict';

// References to run data in flow expressions: body('X')?['a']?['b'], outputs('X'), actions('X'),
// items('Loop'), triggerBody(), triggerOutputs(). Finds them in a line and computes their value from a
// run (inputs / outputs of its actions). Pure: the run data comes from the caller.

const FN = '(body|outputs|actions|items|triggerBody|triggerOutputs|variables|parameters)';
const VARIABLE_TYPES = new Set(['InitializeVariable', 'SetVariable', 'IncrementVariable', 'DecrementVariable', 'AppendToArrayVariable', 'AppendToStringVariable']);

/**
 * Values of the flow's variables in a run, from the inputs / outputs of its variable actions.
 * entries: [{ action, type, inputs, outputs, endTime }] of the variable actions that ran.
 * -> [{ name, type, value, setBy, changes }] (value after the last change; in a loop: the last repetition)
 */
function variablesFrom(entries) {
  const vars = new Map();
  const sorted = [...entries].sort((a, b) => String(a.endTime || '').localeCompare(String(b.endTime || '')));
  for (const e of sorted) {
    const inp = (e.inputs && typeof e.inputs === 'object' && e.inputs) || {};
    const outVal = e.outputs && e.outputs.body && typeof e.outputs.body === 'object' && 'value' in e.outputs.body ? e.outputs.body.value : undefined;
    if (e.type === 'InitializeVariable') {
      for (const v of Array.isArray(inp.variables) ? inp.variables : []) vars.set(v.name, { name: v.name, type: v.type, value: v.value, setBy: e.action, changes: 0 });
      continue;
    }
    if (!inp.name) continue;
    const cur = vars.get(inp.name) || { name: inp.name, value: undefined, changes: 0 };
    let value = cur.value;
    if (outVal !== undefined) value = outVal;
    else if (e.type === 'SetVariable') value = inp.value;
    else if (e.type === 'IncrementVariable') value = (Number(cur.value) || 0) + (inp.value === undefined ? 1 : Number(inp.value));
    else if (e.type === 'DecrementVariable') value = (Number(cur.value) || 0) - (inp.value === undefined ? 1 : Number(inp.value));
    else if (e.type === 'AppendToArrayVariable') value = [...(Array.isArray(cur.value) ? cur.value : []), inp.value];
    else if (e.type === 'AppendToStringVariable') value = String(cur.value == null ? '' : cur.value) + String(inp.value == null ? '' : inp.value);
    vars.set(inp.name, { ...cur, value, setBy: e.action, changes: cur.changes + 1 });
  }
  return [...vars.values()];
}
const ARG = "\\(\\s*(?:'((?:[^']|'')*)')?\\s*\\)";
const SEG = "\\??\\[\\s*'(?:[^']|'')*'\\s*\\]|\\??\\[\\s*\\d+\\s*\\]|\\??\\.[A-Za-z_]\\w*";
const REF = new RegExp(`\\b${FN}${ARG}((?:${SEG})*)`, 'g');
const PARTIAL = new RegExp(`\\b${FN}${ARG}((?:${SEG})*)\\??\\[\\s*'((?:[^']|'')*)$`);

function segments(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/\[\s*'((?:[^']|'')*)'\s*\]|\[\s*(\d+)\s*\]|\.([A-Za-z_]\w*)/g)) {
    if (m[1] !== undefined) out.push(m[1].replace(/''/g, "'"));
    else if (m[2] !== undefined) out.push(Number(m[2]));
    else out.push(m[3]);
  }
  return out;
}

const unquote = (s) => (s == null ? null : s.replace(/''/g, "'"));

/** The reference under column col of line: { fn, name, segs, start, end }, or null. */
function refAt(line, col) {
  for (const m of line.matchAll(REF)) {
    const start = m.index;
    const end = start + m[0].length;
    if (col >= start && col <= end) return { fn: m[1], name: unquote(m[2]), segs: segments(m[3]), start, end };
  }
  return null;
}

/** All references of a text (e.g. a foreach expression), in order. */
function refsIn(text) {
  return [...String(text || '').matchAll(REF)].map((m) => ({ fn: m[1], name: unquote(m[2]), segs: segments(m[3]) }));
}

/** A reference being typed, up to a field name: body('X')?['a']?['par|  ->  { fn, name, segs, partial }. */
function partialAt(before) {
  const m = before.match(PARTIAL);
  return m ? { fn: m[1], name: unquote(m[2]), segs: segments(m[3]), partial: m[4] } : null;
}

/** Goes down a path; through an array by a field name it takes the first element (as a sample). */
function follow(value, segs) {
  let v = value;
  for (const s of segs) {
    if (v == null) return undefined;
    if (Array.isArray(v) && typeof s === 'string') v = v[0];
    if (v == null || typeof v !== 'object') return undefined;
    v = v[s];
  }
  return v;
}

/**
 * The value of a reference in a run.
 * ctx: io(name) -> Promise<{ inputs, outputs, ... }>   (name "@trigger" for the trigger)
 *      action(name) -> definition of an action (type, foreach)
 */
async function evaluate(ref, ctx, depth = 0) {
  if (!ref || depth > 5) return undefined;
  let base;
  if (ref.fn === 'triggerBody' || ref.fn === 'triggerOutputs') {
    const io = await ctx.io('@trigger');
    const o = io && io.outputs;
    base = ref.fn === 'triggerBody' ? o && o.body : o;
  } else if (ref.fn === 'parameters') {
    const p = ctx.parameter ? await ctx.parameter(ref.name) : undefined;
    base = p ? p.value : undefined;
  } else if (ref.fn === 'variables') {
    const list = ctx.variables ? await ctx.variables() : null;
    const v = list && ref.name != null && list.find((x) => x.name === ref.name);
    base = v ? v.value : undefined;
  } else if (ref.fn === 'items') {
    const loop = ref.name && ctx.action(ref.name);
    const inner = loop && refsIn(loop.foreach)[0];
    const list = inner ? await evaluate(inner, ctx, depth + 1) : undefined;
    base = Array.isArray(list) ? list[0] : undefined;
  } else {
    if (!ref.name) return undefined;
    const io = await ctx.io(ref.name);
    if (!io) return undefined;
    const o = io.outputs;
    const a = ctx.action(ref.name) || {};
    if (ref.fn === 'actions') base = io;
    else if (ref.fn === 'body') base = o && typeof o === 'object' && !Array.isArray(o) && 'body' in o ? o.body : o;
    else base = a.type === 'Compose' && o && typeof o === 'object' && Object.keys(o).length === 1 && 'body' in o ? o.body : o;
  }
  return follow(base, ref.segs);
}

/** Field names offered after ?[' : keys of an object, or of the first element of an array. */
function fieldsOf(value) {
  const v = Array.isArray(value) ? value[0] : value;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return [];
  return Object.keys(v).map((k) => ({ name: k, sample: v[k] }));
}

/** Short text of a value, for a hover or a completion detail. */
function preview(value, max = 1500) {
  if (value === undefined) return 'undefined';
  const s = typeof value === 'string' ? JSON.stringify(value) : JSON.stringify(value, null, 2);
  return s.length > max ? s.slice(0, max) + '\n…' : s;
}

/**
 * Replaces parameters('X') by its value where it is all there is: "@parameters('X')" (any type) or
 * "...@{parameters('X')}..." (as text). lookup(name) -> value, or undefined when unknown (left as is).
 */
function substituteParameters(value, lookup) {
  if (typeof value === 'string') {
    const whole = value.match(/^@parameters\('((?:[^']|'')*)'\)$/);
    if (whole) {
      const v = lookup(whole[1].replace(/''/g, "'"));
      return v === undefined ? value : v;
    }
    return value.replace(/@\{parameters\('((?:[^']|'')*)'\)\}/g, (m, n) => {
      const v = lookup(n.replace(/''/g, "'"));
      return v === undefined ? m : typeof v === 'string' ? v : JSON.stringify(v);
    });
  }
  if (Array.isArray(value)) return value.map((x) => substituteParameters(x, lookup));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, x]) => [k, substituteParameters(x, lookup)]));
  return value;
}

module.exports = { substituteParameters,  refAt, refsIn, partialAt, evaluate, fieldsOf, preview, follow, variablesFrom, VARIABLE_TYPES };
