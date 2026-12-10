'use strict';
// PROVISIONAL (audit §9.2, NOT official; see docs/EMERGENCY_PLAN.md C1/C2). Kept in one function so it is easy to change.
const SEVERITY = { APPROVE: 0, HOLD: 1, DECLINE: 2 };

function combineMatches(matched, def) {
  if (matched.length === 0) {
    return { decision: def.decision, reasons: [def.reason], freeze: false };
  }
  let decision = matched[0].then.decision;
  for (const r of matched) if (SEVERITY[r.then.decision] > SEVERITY[decision]) decision = r.then.decision;
  const reasons = [];
  for (const r of matched) {
    if (r.then.decision === decision && r.then.reason !== 'NONE' && !reasons.includes(r.then.reason)) reasons.push(r.then.reason);
  }
  const freeze = decision === 'DECLINE' && matched.some((r) => r.then.decision === 'DECLINE' && r.then.freeze === true);
  return { decision, reasons: reasons.length ? reasons : ['NONE'], freeze };
}

module.exports = { combineMatches };
