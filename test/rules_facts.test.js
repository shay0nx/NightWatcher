'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { evalLeaf, evalCond, evaluate, factNames, sortRules } = require('../src/rules/evaluator');
const { makeFactReader } = require('../src/facts/facts');
const { computeFeature, FEATURE_NAMES } = require('../src/facts/features');
const { parseTs } = require('../src/util/time');

const cust = (o = {}) => ({
  id: 'C-1', segment: 'SALARIED', age_band: '26-35', account_age_days: 100,
  last_active_days: 1, avg_monthly_out: 30000, home_geo: 'Rajshahi', ...o,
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

test('RUL-04/05/06/07/08 operators, strict types, NFC contains_any, all/any/not', () => {
  // missing/null/wrong type is false for everything except is_missing (including neq & not_in!)
  for (const op of ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'contains_any']) {
    assert.equal(evalLeaf(op, null, 'x'), false, `${op} on null`);
    assert.equal(evalLeaf(op, undefined, 'x'), false, `${op} on undefined`);
  }
  assert.equal(evalLeaf('is_missing', null, null), true);
  assert.equal(evalLeaf('is_missing', undefined, null), true);
  assert.equal(evalLeaf('is_missing', '', null), false);
  assert.equal(evalLeaf('is_missing', 0, null), false);

  // strict types: boolean vs number, string vs number
  assert.equal(evalLeaf('eq', true, 1), false);
  assert.equal(evalLeaf('neq', true, 1), false);
  assert.equal(evalLeaf('eq', '1', 1), false);
  assert.equal(evalLeaf('gt', true, 0), false);
  assert.equal(evalLeaf('eq', 'Dhaka', 'dhaka'), false); // case-sensitive
  assert.equal(evalLeaf('eq', 'Dhaka', 'Dhaka'), true);

  // numeric > 32-bit
  assert.equal(evalLeaf('gt', 5000000000, 4000000000), true);
  assert.equal(evalLeaf('lte', 10, 10), true);
  assert.equal(evalLeaf('lt', 10, 10), false);

  // in / not_in / empty list
  assert.equal(evalLeaf('in', 'BD', []), false);
  assert.equal(evalLeaf('not_in', 'BD', []), true);
  assert.equal(evalLeaf('not_in', null, []), false);
  assert.equal(evalLeaf('in', 1, ['1', true, 1]), true);

  // contains_any: NFC + lowercase, Bangla, empty string, non-string
  const nfd = 'Cafe\u0301'; // decomposed e + combining acute
  const nfc = 'CAF\u00C9';
  assert.equal(evalLeaf('contains_any', nfd, [nfc]), true);
  assert.equal(evalLeaf('contains_any', 'আমি বাংলা লিখি', ['বাংলা']), true);
  assert.equal(evalLeaf('contains_any', 'hello', ['']), true);
  assert.equal(evalLeaf('contains_any', 'hello', []), false);
  assert.equal(evalLeaf('contains_any', 123, ['123']), false);

  // all / any / not
  assert.equal(evalCond({ all: [] }, () => null), true);
  assert.equal(evalCond({ any: [] }, () => null), false);
  assert.equal(evalCond({ not: { fact: 'x', op: 'neq', value: 1 } }, () => null), true); // missing neq -> false, not -> true
});

test('RUL-02/03/RES-04 priority, codepoint tie-break, stop, factNames', () => {
  const rules = sortRules([
    { id: 'R-b', priority: 10, enabled: true, when: { all: [] }, then: { decision: 'HOLD', reason: 'NONE' }, stop: true },
    { id: 'R-a', priority: 10, enabled: true, when: { all: [{ fact: 'f.out_count_10m', op: 'gte', value: 0 }] }, then: { decision: 'APPROVE', reason: 'NONE' }, stop: false },
    { id: 'R-dis', priority: 1, enabled: false, when: { fact: 'f.card_30m', op: 'gte', value: 0 }, then: { decision: 'DECLINE', reason: 'NONE' }, stop: false },
    { id: 'R-after', priority: 20, enabled: true, when: { all: [{ fact: 'event.amount', op: 'gt', value: 0 }, { fact: 'f.bills_20m', op: 'gte', value: 0 }] }, then: { decision: 'DECLINE', reason: 'NONE' }, stop: false },
  ]);
  const rs = { default: { decision: 'APPROVE', reason: 'NONE' }, rules };
  const matched = evaluate(rs, (f) => (f === 'event.amount' ? 100 : 0));
  assert.deepEqual(matched.map((r) => r.id), ['R-a', 'R-b']); // R-a before R-b by codepoint; R-dis skipped; R-after stopped by R-b
  assert.deepEqual(factNames(rs).sort(), ['f.bills_20m', 'f.out_count_10m']); // R-after included even after stop; event.* & disabled excluded
});

test('FCT-01..04 built-in facts and event.* paths', () => {
  const ben = ev(2, 'BENEFICIARY_ADD', 10, { customer: cust(), beneficiary: { account_id: 'X-1', bank: 'B', name: 'N' } });
  const tr = ev(3, 'TRANSFER', 25, {
    customer: cust({ avg_monthly_out: 0 }), account_id: 'A-1', amount: 150, rail: 'NPSB', device_id: 'D-1', geo: 'Rajshahi',
    counterparty: { account_id: 'X-1', bank: 'B', name: 'N', first_seen: '2026-12-05' }, memo: '',
  });
  const get = makeFactReader({
    event: tr, t: parseTs(tr.ts), history: hist([ben]), balanceBefore: 5000, confirmedFraud: (id) => id === 'X-1',
  });
  assert.equal(get('event.memo'), ''); // empty string is present
  assert.equal(get('event.nonexistent'), null);
  assert.equal(get('account.balance'), 5000);
  assert.equal(get('txn.hour'), 22);
  assert.equal(get('txn.geo_is_home'), true);
  assert.equal(get('txn.amount_pct_of_monthly_avg'), 15000); // divisor max(1, 0) = 1
  assert.equal(get('counterparty.is_new'), false);
  assert.equal(get('counterparty.first_seen_days'), 5);
  assert.equal(get('counterparty.confirmed_fraud'), true);
  assert.equal(get('counterparty.mins_since_beneficiary_add'), 15);
  assert.equal(get('unknown.metric'), null);
});

test('FCT-09 all 49 features defined and edge cases (boundaries, inclusive, last_memo)', () => {
  assert.equal(FEATURE_NAMES.length, 49);

  const c1 = cust();
  const h = hist([
    ev(2, 'LOGIN', 0, { customer: c1, device_id: 'D-1', geo: 'Dhaka', success: false }),
    ev(3, 'LOGIN', 5, { customer: c1, device_id: 'D-2', geo: 'Dhaka', success: true }),
    ev(4, 'SIM_SWAP', 10, { customer: c1 }),
    ev(5, 'DEVICE_CHANGE', 12, { customer: c1, old_device_id: 'D-1', new_device_id: 'D-3' }),
    ev(6, 'PASSWORD_RESET', 14, { customer: c1, device_id: 'D-3', method: 'SMS_OTP' }),
    ev(7, 'TRANSFER', 20, { customer: c1, account_id: 'A-1', amount: 12000, rail: 'NPSB', device_id: 'D-3', geo: 'Dhaka', counterparty: { account_id: 'X-1', bank: 'B', name: 'N', first_seen: null }, memo: 'hi' }),
    ev(8, 'TRANSFER', 25, { customer: c1, account_id: 'A-1', amount: 300, rail: 'NPSB', device_id: 'D-3', geo: 'Dhaka', counterparty: { account_id: 'X-1', bank: 'B', name: 'N', first_seen: '2026-12-01' } }), // no memo!
    ev(9, 'MFS_CASHOUT', 30, { customer: c1, account_id: 'A-1', amount: 500, agent_id: 'AG-1', geo: 'Dhaka', memo: 'cash' }),
    ev(10, 'CARD_TXN', 35, { customer: c1, account_id: 'A-1', amount: 80, card_id: 'K-1', merchant: { id: 'M', category: 'G', country: 'BD' }, entry_mode: 'POS' }),
    ev(11, 'BILL_PAY', 40, { customer: c1, account_id: 'A-1', amount: 200, biller_category: 'GAS' }),
  ]);
  const cur = ev(12, 'TRANSFER', 45, {
    customer: c1, account_id: 'A-1', amount: 1000, rail: 'NPSB', device_id: 'D-3', geo: 'Dhaka',
    counterparty: { account_id: 'X-1', bank: 'B', name: 'N', first_seen: null },
  });
  const t = parseTs(cur.ts);
  const f = (name) => computeFeature(name, cur, t, h);

  assert.equal(f('f.failed_logins_45m'), 1); // t=0 is at t-45m, inclusive!
  assert.equal(f('f.failed_logins_30m'), 0);
  assert.equal(f('f.failed_25m'), 0);
  assert.equal(f('f.devices_60m'), 2);
  assert.equal(f('f.mins_since_sim_swap'), 35);
  assert.equal(f('f.mins_since_device_change'), 33);
  assert.equal(f('f.mins_since_reset'), 31);
  assert.equal(f('f.mins_since_fail'), 45);
  assert.equal(f('f.mins_since_login'), 40);
  assert.equal(f('f.last_reset_method'), 'SMS_OTP');
  assert.equal(f('f.new_device'), 'D-3');
  assert.equal(f('f.last_memo'), null); // latest TRANSFER (seq 8) had no memo
  assert.equal(f('f.last_out_memo'), 'cash'); // latest TRANSFER/MFS_CASHOUT (seq 9)
  assert.equal(f('f.out_count_25m'), 5); // seq 7,8,9,10,11 (t=20 is 45-25=20 inclusive)
  assert.equal(f('f.out_sum_30m_inc'), 12000 + 300 + 500 + 80 + 200 + 1000); // includes cur
  assert.equal(f('f.out_sum_30m'), 12000 + 300 + 500 + 80 + 200); // excludes cur
  assert.equal(f('f.out_new_sum_90m'), 12000); // seq 7 only (seq 8 has first_seen)
  assert.equal(f('f.tr_max_60m'), 12000);
  assert.equal(f('f.cash_max_45m'), 500);
  assert.equal(f('f.cashouts_10m'), 0); // seq 9 at t=30 is 15m ago
  assert.equal(f('f.bills_20m'), 1);
  assert.equal(f('f.dev_big_60m'), 1); // seq 7 >= 10000
  assert.equal(f('f.dev_people_60m'), 1);
  assert.equal(f('f.senders_15m'), 1); // inclusive of cur
  assert.equal(f('f.payers_60m'), 1);
  assert.equal(f('f.card_max_120m'), null); // cur is TRANSFER, no card_id -> missing!

  // card current event tests
  const cardCur = ev(13, 'CARD_TXN', 45, { customer: c1, account_id: 'A-1', amount: 50, card_id: 'K-1', merchant: { id: 'M', category: 'G', country: 'BD' }, entry_mode: 'POS' });
  assert.equal(computeFeature('f.small_card_10m', cardCur, t, h), 1); // seq 10 (80 <= 100)
  assert.equal(computeFeature('f.card_cnt_5m', cardCur, t, h), 0); // 10m ago
  assert.equal(computeFeature('f.card_count_10m', cardCur, t, h), 1); // exact 10m boundary
  assert.equal(computeFeature('f.card_max_30m', cardCur, t, h), 80);
  assert.equal(computeFeature('f.card_max_120m', cardCur, t, h), 80); // max(80, 50)
});
