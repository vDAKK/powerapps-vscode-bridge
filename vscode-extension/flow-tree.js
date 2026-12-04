'use strict';

// Rows of the "Power Automate" tab, built from the flow definition: actions in run order, the Yes / No
// branches of a condition, the cases of a switch, and parallel branches (actions that start from the same
// point) as groups of lanes. Pure: no VS Code API (labels come from the caller).
//
// rows: [{ id, name, level, kids, group?, kind, label?, when?, trigger? }]
//   group rows are virtual (yes, no, case, default, parallel, lane): they only hold other rows.

/**
 * @param {object} def        the flow definition ({ triggers, actions })
 * @param {object} opts
 *   describe(action) -> { kind, label }   label and icon kind of an action
 *   t: { yes, no, otherwise, caseOf(name), parallel, lane(n), when(statuses[]) }
 */
function buildRows(def, { describe, t }) {
  const rows = [];
  const push = (row) => {
    rows.push({ kids: 0, ...row });
    return rows.length - 1;
  };
  const addKid = (parent) => {
    if (parent != null) rows[parent].kids++;
  };

  for (const [name, trig] of Object.entries((def && def.triggers) || {})) {
    const d = describe(trig);
    push({ id: name, name: name.replace(/_/g, ' '), level: 1, kind: d.kind, label: d.label, api: d.api, op: d.op, trigger: true });
  }

  /** Rows of one block of actions (top level, scope, branch, loop body), in run order. */
  function block(actions, level, parent) {
    const names = Object.keys(actions || {});
    if (!names.length) return;
    const preds = new Map(); // name -> predecessors in this block
    const succs = new Map(names.map((n) => [n, []]));
    for (const n of names) {
      const ra = (actions[n] && actions[n].runAfter) || {};
      const p = Object.keys(ra).filter((x) => actions[x]);
      preds.set(n, p);
      for (const x of p) succs.get(x).push(n);
    }
    const order = new Map(names.map((n, i) => [n, i])); // definition order, to keep lanes stable
    const byOrder = (a, b) => order.get(a) - order.get(b);
    const emitted = new Set();
    const ready = (n) => preds.get(n).every((p) => emitted.has(p));

    const actionRow = (n, lvl, par) => {
      const a = actions[n] || {};
      const d = describe(a);
      const statuses = Object.values(a.runAfter || {}).flat();
      const plain = !statuses.length || statuses.every((s) => s === 'Succeeded');
      const i = push({ id: n, name: n.replace(/_/g, ' '), level: lvl, kind: d.kind, label: d.label, api: d.api, op: d.op, when: plain ? undefined : t.when([...new Set(statuses)]) });
      addKid(par);
      emitted.add(n);
      children(a, lvl + 1, i);
    };

    /** A chain from start; stops before a node that also waits for something not emitted yet (a join). */
    function chain(start, lvl, par) {
      let cur = start;
      for (;;) {
        actionRow(cur, lvl, par);
        const next = succs.get(cur).filter((x) => !emitted.has(x)).sort(byOrder);
        if (!next.length) return [];
        if (next.length > 1) {
          const pending = parallel(next, lvl, par);
          const go = pending.filter(ready);
          if (go.length === 1) {
            cur = go[0];
            continue;
          }
          if (go.length > 1) return parallel(go, lvl, par);
          return pending;
        }
        // A join (it waits for several actions): the caller resumes there once every branch is shown.
        if (preds.get(next[0]).length > 1 || !ready(next[0])) return [next[0]];
        cur = next[0];
      }
    }

    /** Several actions starting together: one lane each. Returns the joins still waiting. */
    function parallel(starts, lvl, par) {
      const g = push({ id: `${par == null ? '' : rows[par].id}#parallel:${starts.join('|')}`, name: t.parallel, level: lvl, group: true, kind: 'parallel' });
      addKid(par);
      const joins = new Set();
      starts.forEach((s, k) => {
        const lane = push({ id: `${rows[g].id}#${k + 1}`, name: t.lane(k + 1), level: lvl + 1, group: true, kind: 'lane' });
        addKid(g);
        for (const j of chain(s, lvl + 2, lane)) joins.add(j);
      });
      return [...joins].filter((j) => !emitted.has(j)).sort(byOrder);
    }

    let starts = names.filter((n) => !preds.get(n).length).sort(byOrder);
    while (starts.length) {
      const pending = starts.length > 1 ? parallel(starts, level, parent) : chain(starts[0], level, parent);
      // Joins: continue once everything they wait for is done.
      starts = pending.filter(ready);
      if (!starts.length && pending.length) starts = [pending[0]]; // inconsistent runAfter: show it anyway
    }
    // Anything unreachable (cycle, runAfter on a missing action): at the end of the block.
    for (const n of names) if (!emitted.has(n)) actionRow(n, level, parent);
  }

  /** A branch group (Yes, No, a case…) with its actions; left out when the branch is empty. */
  function branch(actions, id, name, kind, level, parent) {
    if (!actions || !Object.keys(actions).length) return;
    const g = push({ id, name, level, group: true, kind });
    addKid(parent);
    block(actions, level + 1, g);
  }

  /** The inside of a container action: Yes / No, cases, loop body, scope. */
  function children(a, level, parent) {
    if (!a || typeof a !== 'object') return;
    const id = rows[parent].id;
    if (a.type === 'If') {
      branch(a.actions, `${id}#yes`, t.yes, 'yes', level, parent);
      branch(a.else && a.else.actions, `${id}#no`, t.no, 'no', level, parent);
    } else if (a.type === 'Switch') {
      for (const [c, v] of Object.entries(a.cases || {})) {
        branch(v && v.actions, `${id}#case:${c}`, t.caseOf(v && v.case != null ? String(v.case) : c), 'case', level, parent);
      }
      branch(a.default && a.default.actions, `${id}#default`, t.otherwise, 'default', level, parent);
    } else if (a.actions) {
      block(a.actions, level, parent);
    }
  }

  block(def && def.actions, 1, null);
  return rows;
}

module.exports = { buildRows };
