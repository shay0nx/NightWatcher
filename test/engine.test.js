'use strict';
// Engine tests (ordering, idempotency, ledger, pipeline). A fake compiler reads pre-compiled JSON from rule `text`.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Session } = require('../src/session/session');
const { sortRules } = require('../src/rules/evaluator');

const fakeCompiler = (r) => {
  if (r.fail) throw new Error('boom');
  return { default: r.default, rules: sortRules(r.rules.map((x) => ({ id: x.id, priority: x.priority, enabled: x.enabled, ...JSON.parse(x.text) }))) };
};
const rule = (id, priority, when, then, stop = false, enabled = true) => ({ id, priority, enabled, text: JSON.stringify({ when, then, stop }) });
const ruleset = (rules, def = { decision: 'APPROVE', reason: 'NONE' }) => ({ version: 'T', default: def, rules });

const cust = (id = 'C-1', home = 'Rajshahi') => ({ id, segment: 'SALARIED', age_band: '26-35', account_age_days: 100, last_active_days: 1, avg_monthly_out: 30000, home_geo: home });
let tsN = 0;
const ts = (min) => { const m = 600 + min; return `2026-12-10T${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00+06:00`; };
const base = (seq, type, min, extra) => ({ session_id: 'S', seq, type, ts: ts(min ?? seq), received_at: ts(min ?? seq), ...extra });
const start = (rules, cfg = {}) => base(1, 'SESSION_START', 0, {
  config: { night_start: ts(0), night_end: ts(600), hold_capacity_per_hour: 5, gap_timeout_ms: 40, rules: rules || ruleset([]),
    accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 1000 }, { account_id: 'A-2', customer_id: 'C-2', balance: 500 }], ...cfg },
});
const transfer = (seq, amount, extra = {}) => base(seq, 'TRANSFER', extra.min, {
  customer: cust(), account_id: 'A-1', amount, rail: 'NPSB', device_id: 'D', geo: 'Dhaka',
  counterparty: { account_id: 'X-9', bank: 'B', name: 'N', first_seen: null }, ...extra.fields });
const mk = (rules, cfg) => {
  const s = new Session('S', start(rules, cfg).config, { compiler: fakeCompiler, logger: { error() {} } });
  return s;
};
const open = async (rules, cfg) => { const s = mk(rules, cfg); const r = await s.submit(start(rules, cfg)); return { s, r }; };
const always = { all: [] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('SESSION_START ACK; seq order not arrival order (SEQ-03); history in seq order', async () => {
  const { s, r } = await open();
  assert.deepEqual(r, { status: 200, body: { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] } });
  const p3 = s.submit(base(3, 'SIM_SWAP', 3, { customer: cust() }));
  const p2 = s.submit(base(2, 'SIM_SWAP', 2, { customer: cust() }));
  const [r3, r2] = await Promise.all([p3, p2]);
  assert.equal(r2.status, 200); assert.equal(r3.status, 200);
  assert.deepEqual(s.history.map((h) => h.seq), [1, 2, 3]);
});

test('SEQ-04/05 gap: missing seq is given up after gap_timeout; late copy gets STALE_SEQ; no wait forever', async () => {
  const { s } = await open();
  const t0 = Date.now();
  const r4 = await s.submit(base(4, 'SIM_SWAP', 4, { customer: cust() })); // seq 2 and 3 never arrive
  const waited = Date.now() - t0;
  assert.equal(r4.status, 200);
  assert.ok(waited >= 30 && waited < 1000, `waited ${waited}`);
  assert.deepEqual((await s.submit(base(2, 'SIM_SWAP', 2, { customer: cust() }))), { status: 409, body: { error: 'STALE_SEQ' } });
  assert.equal((await s.submit(base(3, 'SIM_SWAP', 3, { customer: cust() }))).body.error, 'STALE_SEQ');
});

test('SEQ-04 several consecutive gaps all expire together (not 1 timeout each)', async () => {
  const { s } = await open();
  const t0 = Date.now();
  const [a, b] = await Promise.all([s.submit(base(4, 'SIM_SWAP', 4, { customer: cust() })), s.submit(base(7, 'SIM_SWAP', 7, { customer: cust() }))]);
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.ok(Date.now() - t0 < 400);
});

test('SEQ-06/07 duplicate replays first response even if received_at differs; other payload diffs return PAYLOAD_MISMATCH', async () => {
  const { s } = await open();
  const e = transfer(2, 100);
  const first = await s.submit(e);
  const again = await s.submit({ ...transfer(2, 100), received_at: ts(50) }); // same payload, different received_at
  assert.deepEqual(again, first);
  assert.equal(s.accounts.get('A-1').avail, 900); // not debited twice
  const mism = await s.submit(transfer(2, 101));
  assert.deepEqual(mism, { status: 409, body: { error: 'PAYLOAD_MISMATCH' } });
});

test('SEQ-06 concurrent in-flight duplicates with different received_at share one result', async () => {
  const { s } = await open();
  // seq 2 missing -> seq 3 held behind gap; two concurrent copies with different received_at arrive together
  const p1 = s.submit({ ...transfer(3, 100), received_at: ts(10) });
  const p2 = s.submit({ ...transfer(3, 100), received_at: ts(25) });
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.status, 200);
  assert.deepEqual(r1, r2);
  assert.equal(s.accounts.get('A-1').avail, 900);
});

test('RUL multi-match precedence: DECLINE > HOLD > APPROVE, reason_codes only from winning decision', async () => {
  const r1 = rule('R-APP', 1, always, { decision: 'APPROVE', reason: 'NONE', freeze: false });
  const r2 = rule('R-HLD', 2, always, { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: false });
  const r3 = rule('R-DEC', 3, always, { decision: 'DECLINE', reason: 'MULE_ACTIVITY', freeze: false });
  const { s } = await open(ruleset([r1, r2, r3]));
  const res = await s.submit(transfer(2, 100));
  assert.equal(res.body.decision, 'DECLINE');
  assert.deepEqual(res.body.reason_codes, ['MULE_ACTIVITY']); // excludes ACCOUNT_TAKEOVER from HOLD
  assert.deepEqual(res.body.matched_rules, ['R-APP', 'R-HLD', 'R-DEC']);
});

test('RUL multi-match NONE handling: omit NONE when other winning reasons exist; keep ["NONE"] if only NONE', async () => {
  const dNone = rule('D1', 1, always, { decision: 'DECLINE', reason: 'NONE', freeze: false });
  const dMule = rule('D2', 2, always, { decision: 'DECLINE', reason: 'MULE_ACTIVITY', freeze: false });
  const { s: s1 } = await open(ruleset([dNone, dMule]));
  const r1 = await s1.submit(transfer(2, 100));
  assert.equal(r1.body.decision, 'DECLINE');
  assert.deepEqual(r1.body.reason_codes, ['MULE_ACTIVITY']);

  // NONE-only among winning rules (even if lower-severity HOLD had a fraud reason)
  const hAto = rule('H1', 1, always, { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: false });
  const { s: s2 } = await open(ruleset([hAto, dNone]));
  const r2 = await s2.submit(transfer(2, 100));
  assert.equal(r2.body.decision, 'DECLINE');
  assert.deepEqual(r2.body.reason_codes, ['NONE']);
});

test('SEQ-06 identical copies in flight share one result; waiting duplicate with other payload is a mismatch', async () => {
  const { s } = await open();
  const p = [s.submit(transfer(3, 100)), s.submit(transfer(3, 100)), s.submit(transfer(3, 200))];
  const mism = await p[2];
  assert.equal(mism.body.error, 'PAYLOAD_MISMATCH');
  const gap = await Promise.all([p[0], p[1]]); // waits for the gap (seq 2 missing)
  assert.deepEqual(gap[0], gap[1]);
  assert.equal(s.accounts.get('A-1').avail, 900);
});

test('SEQ-06 duplicate after RULES_UPDATE returns the original response', async () => {
  const decl = rule('R', 1, always, { decision: 'DECLINE', reason: 'MULE_ACTIVITY', freeze: false }, false);
  const { s } = await open();
  const first = await s.submit(transfer(2, 100));
  assert.equal(first.body.decision, 'APPROVE');
  const up = await s.submit(base(3, 'RULES_UPDATE', 3, { rules: ruleset([decl]) }));
  assert.equal(up.status, 200);
  const t4 = await s.submit(transfer(4, 100));
  assert.equal(t4.body.decision, 'DECLINE');
  assert.deepEqual(await s.submit(transfer(2, 100)), first);
});

test('SEQ-08/RUL-12 422: SESSION_START failure keeps night with default only; duplicate gets same 422; RULES_UPDATE failure keeps old rules', async () => {
  const s = mk();
  const bad = { ...start(), config: { ...start().config, rules: { ...ruleset([]), fail: true } } };
  const r1 = await s.submit(bad);
  assert.deepEqual(r1, { status: 422, body: { error: 'COMPILATION_FAILED' } });
  assert.deepEqual(await s.submit(bad), r1);
  const t = await s.submit(transfer(2, 100));
  assert.equal(t.body.decision, 'APPROVE'); assert.deepEqual(t.body.matched_rules, []);
  // RULES_UPDATE: good then failing
  const decl = rule('R', 1, always, { decision: 'DECLINE', reason: 'NONE', freeze: false });
  await s.submit(base(3, 'RULES_UPDATE', 3, { rules: ruleset([decl]) }));
  const f = await s.submit(base(4, 'RULES_UPDATE', 4, { rules: { ...ruleset([]), fail: true } }));
  assert.equal(f.status, 422);
  assert.equal((await s.submit(transfer(5, 100))).body.decision, 'DECLINE'); // old rules still in force
});

test('LED-02 money in credits even when frozen; LED-05 frozen then insufficient order; LED-10/11 freeze', async () => {
  const frz = rule('F', 1, always, { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true }, true);
  const { s } = await open(ruleset([frz]));
  const t = await s.submit(transfer(2, 100));
  assert.deepEqual(t.body.actions, [{ type: 'FREEZE', account_id: 'A-1' }]);
  assert.equal(t.body.decision, 'DECLINE'); assert.equal(t.body.balance_after, 1000);
  // frozen AND short of funds: frozen wins (step 2 before 3)
  const t2 = await s.submit(transfer(3, 999999));
  assert.deepEqual([t2.body.decision, t2.body.reason_codes, t2.body.matched_rules, t2.body.actions], ['DECLINE', ['ACCOUNT_FROZEN'], [], []]);
  // money in still credited
  const cr = await s.submit(base(4, 'SALARY_CREDIT', 4, { customer: cust(), account_id: 'A-1', amount: 500, source: 'X' }));
  assert.deepEqual([cr.body.decision, cr.body.reason_codes, cr.body.balance_after, cr.body.matched_rules], ['APPROVE', ['NONE'], 1500, []]);
  const rem = await s.submit(base(5, 'REMITTANCE_IN', 5, { customer: cust(), account_id: 'A-1', amount: 5, source_country: 'MY' }));
  assert.equal(rem.body.balance_after, 1505);
});

test('LED-05 insufficient funds: DECLINE INSUFFICIENT_FUNDS, no rules, stored as response', async () => {
  const { s } = await open();
  const r = await s.submit(transfer(2, 1001));
  assert.deepEqual([r.body.decision, r.body.reason_codes, r.body.matched_rules, r.body.actions, r.body.balance_after], ['DECLINE', ['INSUFFICIENT_FUNDS'], [], [], 1000]);
  assert.equal((await s.submit(transfer(3, 1000))).body.decision, 'APPROVE'); // exactly equal is allowed
  assert.equal(s.accounts.get('A-1').avail, 0);
});

test('LED-06/08/09 HOLD reserves; capacity per Dhaka hour; over capacity APPROVE with HOLD_CAPACITY_EXCEEDED, matched_rules kept', async () => {
  const hold = rule('H', 1, always, { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: false });
  const { s } = await open(ruleset([hold]), { hold_capacity_per_hour: 1 });
  const a = await s.submit(transfer(2, 100, { min: 10 }));
  assert.deepEqual([a.body.decision, a.body.balance_after], ['HOLD', 900]);
  const b = await s.submit(transfer(3, 100, { min: 20 })); // same hour, capacity used
  assert.deepEqual([b.body.decision, b.body.reason_codes, b.body.matched_rules, b.body.balance_after], ['APPROVE', ['HOLD_CAPACITY_EXCEEDED'], ['H'], 800]);
  const c = await s.submit(transfer(4, 100, { min: 61 })); // next Dhaka hour
  assert.equal(c.body.decision, 'HOLD');
  // capacity 0
  const z = await open(ruleset([hold]), { hold_capacity_per_hour: 0 });
  assert.equal((await z.s.submit(transfer(2, 100))).body.reason_codes[0], 'HOLD_CAPACITY_EXCEEDED');
});

test('LED-12 verdicts: FRAUD releases, LEGIT captures; repeat/non-hold no effect; FRAUD marks payee (LED-13)', async () => {
  const hold = rule('H', 1, { fact: 'event.amount', op: 'eq', value: 100 }, { decision: 'HOLD', reason: 'NONE', freeze: false });
  const { s } = await open(ruleset([hold]));
  await s.submit(transfer(2, 100)); // HOLD, avail 900
  await s.submit(transfer(3, 100)); // HOLD, avail 800
  await s.submit(transfer(4, 50)); // APPROVE, avail 750
  await s.submit(base(5, 'ANALYST_VERDICT', 5, { ref_seq: 2, verdict: 'FRAUD' }));
  assert.equal(s.accounts.get('A-1').avail, 850); // released
  await s.submit(base(6, 'ANALYST_VERDICT', 6, { ref_seq: 2, verdict: 'FRAUD' }));
  assert.equal(s.accounts.get('A-1').avail, 850); // repeat: nothing more
  await s.submit(base(7, 'ANALYST_VERDICT', 7, { ref_seq: 3, verdict: 'LEGIT' }));
  assert.equal(s.accounts.get('A-1').avail, 850); // captured: already debited
  await s.submit(base(8, 'ANALYST_VERDICT', 8, { ref_seq: 4, verdict: 'FRAUD' })); // approved transfer: no money effect, payee marked
  assert.equal(s.accounts.get('A-1').avail, 850);
  assert.ok(s.fraudPayees.has('X-9'));
  const v = await s.submit(base(9, 'ANALYST_VERDICT', 9, { ref_seq: 99, verdict: 'FRAUD' })); // future ref
  assert.equal(v.body.decision, 'ACK');
});

test('LED-07 INTERNAL: approved credits receiver at once; held only on LEGIT', async () => {
  const hold = rule('H', 1, { fact: 'event.amount', op: 'eq', value: 100 }, { decision: 'HOLD', reason: 'NONE', freeze: false });
  const { s } = await open(ruleset([hold]));
  const internal = (seq, amount) => transfer(seq, amount, { fields: { rail: 'INTERNAL', counterparty: { account_id: 'A-2', bank: 'B', name: 'N', first_seen: null } } });
  await s.submit(internal(2, 50));
  assert.equal(s.accounts.get('A-2').avail, 550);
  await s.submit(internal(3, 100)); // held
  assert.equal(s.accounts.get('A-2').avail, 550);
  await s.submit(base(4, 'ANALYST_VERDICT', 4, { ref_seq: 3, verdict: 'LEGIT' }));
  assert.equal(s.accounts.get('A-2').avail, 650);
  await s.submit(internal(5, 100));
  await s.submit(base(6, 'ANALYST_VERDICT', 6, { ref_seq: 5, verdict: 'FRAUD' }));
  assert.equal(s.accounts.get('A-2').avail, 650); // never credited
  assert.equal(s.accounts.get('A-1').avail, 1000 - 50 - 100 - 0 /* released */);
});

test('SEQ-01 isolation: same account ids in two sessions do not interact', async () => {
  const a = await open(); const b = await open();
  await a.s.submit(transfer(2, 900));
  const r = await b.s.submit(transfer(2, 900));
  assert.equal(r.body.balance_after, 100);
  assert.equal(a.s.accounts.get('A-1').avail, 100);
});

test('Concurrency: a burst of 30 same-account transfers never overspends', async () => {
  const { s } = await open();
  const ps = []; for (let i = 0; i < 30; i++) ps.push(s.submit(transfer(2 + i, 100, { min: 2 + i })));
  const rs = await Promise.all(ps);
  const approved = rs.filter((r) => r.body.decision === 'APPROVE').length;
  assert.equal(approved, 10); // balance 1000 / 100
  assert.equal(s.accounts.get('A-1').avail, 0);
  assert.equal(rs.filter((r) => r.body.reason_codes[0] === 'INSUFFICIENT_FUNDS').length, 20);
});
