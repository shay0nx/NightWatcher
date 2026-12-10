'use strict';
// RL §1.3-1.4. Every condition is exactly true or false; nothing throws.
const missing = (v) => v === null || v === undefined;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const norm = (s) => s.normalize('NFC').toLowerCase();
const sameType = (a, b) => typeof a === typeof b;

function evalLeaf(op, fact, value) {
  if (op === 'is_missing') return missing(fact);
  if (missing(fact)) return false;
  switch (op) {
    case 'eq': return !missing(value) && sameType(fact, value) && fact === value;
    case 'neq': return !missing(value) && sameType(fact, value) && fact !== value;
    case 'gt': return isNum(fact) && isNum(value) && fact > value;
    case 'gte': return isNum(fact) && isNum(value) && fact >= value;
    case 'lt': return isNum(fact) && isNum(value) && fact < value;
    case 'lte': return isNum(fact) && isNum(value) && fact <= value;
    case 'in': return Array.isArray(value) && value.some((e) => sameType(e, fact) && e === fact);
    case 'not_in': return Array.isArray(value) && !value.some((e) => sameType(e, fact) && e === fact);
    case 'contains_any':
      return typeof fact === 'string' && Array.isArray(value)
        && value.some((e) => typeof e === 'string' && norm(fact).includes(norm(e)));
    default: return false;
  }
}

function evalCond(c, getFact) {
  if (c.all) return c.all.every((x) => evalCond(x, getFact));
  if (c.any) return c.any.some((x) => evalCond(x, getFact));
  if (c.not) return !evalCond(c.not, getFact);
  return evalLeaf(c.op, getFact(c.fact), c.value);
}

function collectFacts(c, out) {
  if (c.all) c.all.forEach((x) => collectFacts(x, out));
  else if (c.any) c.any.forEach((x) => collectFacts(x, out));
  else if (c.not) collectFacts(c.not, out);
  else out.add(c.fact);
  return out;
}

/** ruleset: { default:{decision,reason}, rules:[{id,priority,when,then,stop,enabled}] } (already sorted) */
function evaluate(ruleset, getFact) {
  const matched = [];
  for (const r of ruleset.rules) {
    if (!r.enabled) continue;
    if (evalCond(r.when, getFact)) {
      matched.push(r);
      if (r.stop) break;
    }
  }
  return matched;
}

// Facts reported in the response: everything read by any ENABLED rule (PS §8.2), minus event.* fields.
function factNames(ruleset) {
  const s = new Set();
  for (const r of ruleset.rules) if (r.enabled) collectFacts(r.when, s);
  return [...s].filter((n) => !n.startsWith('event.'));
}

// RL §1.2: lower priority first; ties by id in ascending code-point order.
function sortRules(rules) {
  const cp = (a, b) => { const A = [...a], B = [...b]; for (let i = 0; i < Math.min(A.length, B.length); i++) { const d = A[i].codePointAt(0) - B[i].codePointAt(0); if (d) return d; } return A.length - B.length; };
  return [...rules].sort((a, b) => (a.priority - b.priority) || cp(a.id, b.id));
}

module.exports = { evalLeaf, evalCond, evaluate, factNames, sortRules, collectFacts };
