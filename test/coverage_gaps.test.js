'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/app');
const { computeFeature, FEATURE_NAMES } = require('../src/facts/features');
const { evalCond } = require('../src/rules/evaluator');
const { combineMatches } = require('../src/rules/combine');
const { Session } = require('../src/session/session');
const { parseTs } = require('../src/util/time');

const N0 = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'Night_Watch_Night_0.json'), 'utf8'));
const clone = (o) => JSON.parse(JSON.stringify(o));
const cust = (id = 'C-1') => ({
  id, segment: 'SALARIED', age_band: '26-35', account_age_days: 100,
  last_active_days: 1, avg_monthly_out: 30000, home_geo: 'Rajshahi',
});
const mkTs = (min) => {
  const tot = 22 * 60 + min;
  const day = 10 + Math.floor(tot / 1440);
  const h = Math.floor((tot % 1440) / 60);
  const m = tot % 60;
  return `2026-12-${String(day).padStart(2, '0')}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+06:00`;
};
const ev = (seq, type, min, extra = {}) => ({
  session_id: 'S', seq, type, ts: mkTs(min), received_at: mkTs(min), ...extra,
});
const hist = (arr) => arr.map((e) => ({ seq: e.seq, type: e.type, t: parseTs(e.ts), ev: e }));

let server, base;
before(async () => {
  const app = createApp({ logger: { error() {} } });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
const post = (body) => fetch(`${base}/decide`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

test('FCT-09 remaining features: all 49 features covered with non-trivial values & empty defaults', () => {
  const c1 = cust('C-1');
  const c2 = cust('C-2');
  const h = hist([
    ev(2, 'LOGIN', 0, { customer: c1, device_id: 'D-1', geo: 'Dhaka', success: false }),
    ev(3, 'LOGIN', 5, { customer: c2, device_id: 'D-1', geo: 'Dhaka', success: false }),
    ev(4, 'MFS_CASHOUT', 10, { customer: c1, account_id: 'A-1', amount: 400, agent_id: 'AG-1', geo: 'Dhaka' }),
    ev(5, 'MFS_CASHOUT', 15, { customer: c1, account_id: 'A-1', amount: 600, agent_id: 'AG-2', geo: 'Dhaka' }),
    ev(6, 'TRANSFER', 20, { customer: c1, account_id: 'A-1', amount: 1500, rail: 'NPSB', device_id: 'D-1', geo: 'Dhaka', counterparty: { account_id: 'X-1', bank: 'B', name: 'N', first_seen: null } }),
    ev(7, 'TRANSFER', 25, { customer: c2, account_id: 'A-2', amount: 2000, rail: 'NPSB', device_id: 'D-2', geo: 'Dhaka', counterparty: { account_id: 'X-1', bank: 'B', name: 'N', first_seen: null } }),
    ev(8, 'CARD_TXN', 30, { customer: c1, account_id: 'A-1', amount: 300, card_id: 'K-1', merchant: { id: 'M', category: 'G', country: 'BD' }, entry_mode: 'POS' }),
    ev(9, 'BILL_PAY', 35, { customer: c1, account_id: 'A-1', amount: 250, biller_category: 'GAS' }),
  ]);

  const curMfs = ev(40, 'MFS_CASHOUT', 40, { customer: c1, account_id: 'A-1', amount: 100, agent_id: 'AG-3', geo: 'Dhaka' });
  const t40 = parseTs(curMfs.ts);
  assert.equal(computeFeature('f.agents_90m', curMfs, t40, h), 3); // AG-1, AG-2, plus current AG-3
  assert.equal(computeFeature('f.cash_count_60m', curMfs, t40, h), 2);
  assert.equal(computeFeature('f.cashouts_10m', curMfs, t40, h), 0); // t=15 is 25m ago
  assert.equal(computeFeature('f.cust_amt_60m', curMfs, t40, h), 1500); // LOGINs skipped, TRANSFER seq 6 summed
  assert.equal(computeFeature('f.dev_fail_30m', curMfs, t40, h), null); // MFS_CASHOUT has no device_id
  assert.equal(computeFeature('f.mins_since_out', curMfs, t40, h), 5); // seq 9 at t=35
  assert.equal(computeFeature('f.out_count_10m', curMfs, t40, h), 2); // seq 8 (30), seq 9 (35)
  assert.equal(computeFeature('f.out_count_15m', curMfs, t40, h), 2);
  assert.equal(computeFeature('f.out_count_20m', curMfs, t40, h), 3); // + seq 6 (20)
  assert.equal(computeFeature('f.out_count_30m', curMfs, t40, h), 5); // seq 4,5,6,8,9
  assert.equal(computeFeature('f.out_cnt_60m', curMfs, t40, h), 5);
  assert.equal(computeFeature('f.out_sum_15m', curMfs, t40, h), 550);
  assert.equal(computeFeature('f.out_sum_60m', curMfs, t40, h), 3050);
  assert.equal(computeFeature('f.out_sum_90m', curMfs, t40, h), 3050);
  assert.equal(computeFeature('f.failed_logins_20m', curMfs, t40, h), 0);
  assert.equal(computeFeature('f.failed_logins_60m', curMfs, t40, h), 1); // c1 only (seq 2)

  const curTr = ev(41, 'TRANSFER', 40, { customer: c1, account_id: 'A-3', amount: 100, rail: 'NPSB', device_id: 'D-1', geo: 'Dhaka', counterparty: { account_id: 'X-1', bank: 'B', name: 'N', first_seen: null } });
  assert.equal(computeFeature('f.cp_senders_30m', curTr, t40, h), 3); // A-1, A-2, plus current A-3
  assert.equal(computeFeature('f.senders_to_cp_60m', curTr, t40, h), 3);
  assert.equal(computeFeature('f.dev_people_60m', curTr, t40, h), 2); // C-1 and C-2 on D-1
  assert.equal(computeFeature('f.dev_fail_30m', curTr, t40, h), 0); // logins were at t=0,5

  const curCard = ev(42, 'CARD_TXN', 40, { customer: c1, account_id: 'A-1', amount: 100, card_id: 'K-1', merchant: { id: 'M', category: 'G', country: 'BD' }, entry_mode: 'POS' });
  assert.equal(computeFeature('f.card_30m', curCard, t40, h), 1);
  assert.equal(computeFeature('f.card_txn_15m', curCard, t40, h), 1);

  // Empty history defaults: counts/sums = 0, max/last/mins_since = null
  const emptyCounts = FEATURE_NAMES.filter((n) => /count|cnt|cashouts|bills|card_30m|card_txn|small_card|failed|dev_big|dev_fail|dev_people|devices|agents|senders|payers|sum|amt/.test(n));
  const emptyNulls = FEATURE_NAMES.filter((n) => /max|last|new_device|mins_since/.test(n));
  assert.equal(emptyCounts.length + emptyNulls.length, 49);
  for (const n of emptyCounts) {
    const e = n.startsWith('f.card_') || n === 'f.small_card_10m' ? curCard : curTr;
    const exp = n === 'f.cp_senders_30m' || n === 'f.senders_15m' || n === 'f.senders_to_cp_60m' ? 1
      : n === 'f.out_sum_30m_inc' ? 100 : 0;
    assert.equal(computeFeature(n, e, t40, []), exp, `${n} empty`);
  }
  for (const n of emptyNulls) assert.equal(computeFeature(n, curTr, t40, []), null, `${n} empty`);
});

test('RUL-04/combineMatches: 5-level nesting and multi-match severity + freeze', () => {
  const cond5 = { all: [{ any: [{ not: { all: [{ any: [{ fact: 'event.amount', op: 'gt', value: 10 }] }] } }] }] };
  assert.equal(evalCond(cond5, () => 20), false);
  assert.equal(evalCond(cond5, () => 5), true);

  const res = combineMatches([
    { id: 'R1', then: { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: false } },
    { id: 'R2', then: { decision: 'DECLINE', reason: 'MULE_ACTIVITY', freeze: false } },
    { id: 'R3', then: { decision: 'DECLINE', reason: 'MULE_ACTIVITY', freeze: true } },
  ], { decision: 'APPROVE', reason: 'NONE' });
  assert.deepEqual(res, { decision: 'DECLINE', reasons: ['MULE_ACTIVITY'], freeze: true });
});

test('LED-12/13: verdict on non-TRANSFER hold releases without marking payee; FRAUD on declined TRANSFER marks payee', async () => {
  const s = new Session('V', {
    night_start: mkTs(0), night_end: mkTs(300), hold_capacity_per_hour: 5, gap_timeout_ms: 10,
    accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 1000 }], rules: { default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] },
  }, {
    compiler: () => ({
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [
        { id: 'H', priority: 1, enabled: true, when: { fact: 'event.type', op: 'eq', value: 'CARD_TXN' }, then: { decision: 'HOLD', reason: 'CARD_TESTING', freeze: false }, stop: true },
        { id: 'D', priority: 2, enabled: true, when: { fact: 'event.amount', op: 'gt', value: 500 }, then: { decision: 'DECLINE', reason: 'MULE_ACTIVITY', freeze: false }, stop: true },
      ],
    }),
    logger: { error() {} },
  });
  await s.submit(ev(1, 'SESSION_START', 0, { config: s.config }));
  await s.submit(ev(2, 'CARD_TXN', 5, { customer: cust(), account_id: 'A-1', amount: 200, card_id: 'K', merchant: { id: 'M', category: 'G', country: 'BD' }, entry_mode: 'POS' }));
  assert.equal(s.accounts.get('A-1').avail, 800);
  await s.submit(ev(3, 'ANALYST_VERDICT', 6, { ref_seq: 2, verdict: 'FRAUD' }));
  assert.equal(s.accounts.get('A-1').avail, 1000); // released

  // Declined transfer with FRAUD verdict marks payee confirmed_fraud
  const tr = ev(4, 'TRANSFER', 10, { customer: cust(), account_id: 'A-1', amount: 600, rail: 'NPSB', device_id: 'D', geo: 'Dhaka', counterparty: { account_id: 'X-BAD', bank: 'B', name: 'N', first_seen: null } });
  const r4 = await s.submit(tr);
  assert.equal(r4.body.decision, 'DECLINE');
  await s.submit(ev(5, 'ANALYST_VERDICT', 11, { ref_seq: 4, verdict: 'FRAUD' }));
  assert.equal(s.fraudPayees.has('X-BAD'), true);
});

test('HTTP VAL-07, key-order duplicate replay, STALE_SEQ after SESSION_END, and 422 replay', async () => {
  const start = clone(N0.deliveries[0].event);
  start.session_id = 'EDGE-HTTP';
  start.config.gap_timeout_ms = 20;
  assert.equal((await post(start)).status, 200);

  // VAL-07: 400 at seq 2 does not consume seq 2
  const bad2 = clone(N0.deliveries[1].event);
  bad2.session_id = 'EDGE-HTTP';
  bad2.success = 'nope';
  assert.equal((await post(bad2)).status, 400);

  const good2 = clone(N0.deliveries[1].event);
  good2.session_id = 'EDGE-HTTP';
  const r2a = await post(good2);
  assert.equal(r2a.status, 200);

  // Duplicate with different key order -> 200 replay, not 409 PAYLOAD_MISMATCH
  const reordered = { type: good2.type, seq: good2.seq, session_id: good2.session_id, received_at: good2.received_at, ts: good2.ts, success: good2.success, geo: good2.geo, device_id: good2.device_id, customer: good2.customer };
  const r2b = await post(reordered);
  assert.equal(r2b.status, 200);
  assert.deepEqual(await r2b.json(), await r2a.json());

  // 422 COMPILATION_FAILED consumes seq 3 and replays 422 on duplicate
  const badUp = { session_id: 'EDGE-HTTP', seq: 3, type: 'RULES_UPDATE', ts: mkTs(15), received_at: mkTs(15), rules: { version: 'X', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [{ id: 'B', priority: 1, enabled: true, text: 'unparseable' }] } };
  const u1 = await post(badUp);
  assert.equal(u1.status, 422);
  assert.deepEqual(await u1.json(), { error: 'COMPILATION_FAILED' });
  const u2 = await post(badUp);
  assert.equal(u2.status, 422);

  // SESSION_END behind a gap (seq 4 missing -> seq 5 SESSION_END) -> waits, then ACK, then seq 4 is STALE_SEQ
  const end5 = { session_id: 'EDGE-HTTP', seq: 5, type: 'SESSION_END', ts: mkTs(20), received_at: mkTs(20) };
  const rEnd = await post(end5);
  assert.equal(rEnd.status, 200);
  const late4 = clone(N0.deliveries[3].event);
  late4.session_id = 'EDGE-HTTP';
  late4.seq = 4;
  const rLate = await post(late4);
  assert.equal(rLate.status, 409);
  assert.deepEqual(await rLate.json(), { error: 'STALE_SEQ' });
});
