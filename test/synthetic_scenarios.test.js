'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');

let server, base;
before(async () => {
  const app = createApp({ logger: { error() {} } });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const post = (body) => fetch(`${base}/decide`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}).then(async (r) => ({ status: r.status, body: await r.json() }));

const ts = (min, sec = 0) => {
  const tot = 22 * 60 + min;
  const day = 10 + Math.floor(tot / 1440);
  const h = Math.floor((tot % 1440) / 60);
  const m = tot % 60;
  return `2026-12-${String(day).padStart(2, '0')}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}+06:00`;
};
const cust = (id = 'C-1', o = {}) => ({
  id, segment: 'SALARIED', age_band: '26-35', account_age_days: 365,
  last_active_days: 2, avg_monthly_out: 20000, home_geo: 'Rajshahi', ...o,
});
const startEv = (sid, rules, cfg = {}) => ({
  session_id: sid, seq: 1, type: 'SESSION_START', ts: ts(0), received_at: ts(0),
  config: {
    night_start: ts(0), night_end: ts(360), hold_capacity_per_hour: 5, gap_timeout_ms: 80,
    accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 50000 }], rules, ...cfg,
  },
});
const trEv = (sid, seq, min, o = {}) => ({
  session_id: sid, seq, type: 'TRANSFER', ts: ts(min), received_at: ts(min, 2),
  customer: cust(o.cid || 'C-1', o.cust), account_id: o.account_id || 'A-1', amount: o.amount ?? 1000,
  rail: o.rail || 'NPSB', device_id: o.device_id || 'D-1', geo: o.geo || 'Dhaka',
  counterparty: { account_id: o.cp || 'X-1', bank: 'BRAC', name: 'Vendor', first_seen: o.first_seen ?? null },
  ...(o.memo !== undefined ? { memo: o.memo } : {}),
});
const cardEv = (sid, seq, min, o = {}) => ({
  session_id: sid, seq, type: 'CARD_TXN', ts: ts(min), received_at: ts(min, 1),
  customer: cust('C-1', o.cust), account_id: 'A-1', amount: o.amount ?? 50, card_id: o.card_id || 'K-1',
  merchant: { id: 'M-1', category: 'GROCERY', country: o.country || 'BD' }, entry_mode: o.entry_mode || 'ONLINE',
});
const mfsEv = (sid, seq, min, o = {}) => ({
  session_id: sid, seq, type: 'MFS_CASHOUT', ts: ts(min), received_at: ts(min, 1),
  customer: cust('C-1'), account_id: 'A-1', amount: o.amount ?? 500, agent_id: o.agent_id || 'AG-1',
  geo: o.geo || 'Dhaka', ...(o.memo !== undefined ? { memo: o.memo } : {}),
});

function verify(name, actual, expected) {
  assert.equal(actual.status, expected.status, `${name} status`);
  if (actual.body.explanation !== undefined) {
    assert.equal(typeof actual.body.explanation, 'string');
    assert.ok(actual.body.explanation.length > 0);
    const { explanation: _, ...actNoExp } = actual.body;
    assert.deepEqual(actNoExp, expected.body, `${name} body`);
  } else {
    assert.deepEqual(actual.body, expected.body, `${name} body`);
  }
  console.log(`SYNTHETIC_PASS | ${name} | exp=${JSON.stringify(expected.body)} | act=${JSON.stringify(actual.body)}`);
}

test('S01: paraphrase outcome-first + three things + either/or + at least (CARD_TESTING)', async () => {
  const rs = {
    version: 'S01', default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{
      id: 'R-CT-1', priority: 10, enabled: true,
      text: 'Decline it as card testing and freeze the account when three things come together: the number of earlier card payments of the same card in the 10 minutes before this event whose amount is at most 100 is at least 1, the card entry mode is ONLINE, and either the amount is 5000 or more or the merchant country is none of these: "BD". Once that matches, don\'t check any further rules.',
    }],
  };
  await post(startEv('S01', rs));
  await post(cardEv('S01', 2, 5, { amount: 80 })); // small card txn
  const act = await post(cardEv('S01', 3, 10, { amount: 6000, country: 'BD', entry_mode: 'ONLINE' }));
  verify('S01', act, {
    status: 200,
    body: {
      decision: 'DECLINE', reason_codes: ['CARD_TESTING'], matched_rules: ['R-CT-1'],
      actions: [{ type: 'FREEZE', account_id: 'A-1' }], balance_after: 49920,
      facts: { 'f.small_card_10m': 1 },
    },
  });
});

test('S02: paraphrase both/and + not + Bangla NFC contains_any (SOCIAL_ENGINEERING_SCAM)', async () => {
  const rs = {
    version: 'S02', default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{
      id: 'R-SE-1', priority: 5, enabled: true,
      text: 'If both the memo contains any of these, ignoring case: "বোনাস", "prize" and it is not the case that the customer\'s segment is equal to "BUSINESS", then hold it for the analysts as a social engineering scam, and keep checking the rest.',
    }],
  };
  await post(startEv('S02', rs));
  const act = await post(mfsEv('S02', 2, 5, { amount: 1000, memo: 'লাকি বোনাস win' }));
  verify('S02', act, {
    status: 200,
    body: {
      decision: 'HOLD', reason_codes: ['SOCIAL_ENGINEERING_SCAM'], matched_rules: ['R-SE-1'],
      actions: [], balance_after: 49000, facts: {},
    },
  });
});

test('S03: strict type ("the string \\"7000\\"") + is_missing -> default APPROVE', async () => {
  const rs = {
    version: 'S03', default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [
      { id: 'R-STR', priority: 1, enabled: true, text: 'If the amount equals the string "7000", then decline it as mule activity, and don\'t check any further rules.' },
      { id: 'R-MIS', priority: 2, enabled: true, text: 'If the memo is missing or null, then approve it with no fraud reason, and don\'t check any further rules.' },
    ],
  };
  await post(startEv('S03', rs));
  const act = await post(trEv('S03', 2, 5, { amount: 7000 })); // numeric 7000 != string "7000", memo missing -> R-MIS matches
  verify('S03', act, {
    status: 200,
    body: {
      decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: ['R-MIS'],
      actions: [], balance_after: 43000, facts: {},
    },
  });
});

test('S04: multi-match precedence (DECLINE > HOLD > APPROVE), winning-only reasons, facts after stop', async () => {
  const rs = {
    version: 'S04', default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [
      { id: 'R-1', priority: 1, enabled: true, text: 'If the amount is 100 or more, then hold it for the analysts as an account takeover, and keep checking the rest.' },
      { id: 'R-2', priority: 2, enabled: true, text: 'If the amount is 500 or more, then decline it as mule activity, and don\'t check any further rules.' },
      { id: 'R-3', priority: 3, enabled: true, text: 'If the number of earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 10 minutes before this event is 0 or more, then approve it with no fraud reason, and keep checking the rest.' },
    ],
  };
  await post(startEv('S04', rs));
  const act = await post(trEv('S04', 2, 5, { amount: 1000 }));
  verify('S04', act, {
    status: 200,
    body: {
      decision: 'DECLINE', reason_codes: ['MULE_ACTIVITY'], matched_rules: ['R-1', 'R-2'],
      actions: [], balance_after: 50000, facts: { 'f.out_count_10m': 0 },
    },
  });
});

test('S05: duplicate with different received_at replays original even after RULES_UPDATE; diff payload -> 409', async () => {
  const rs1 = { version: '1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] };
  const rs2 = { version: '2', default: { decision: 'DECLINE', reason: 'MULE_ACTIVITY' }, rules: [] };
  await post(startEv('S05', rs1));
  const e2 = trEv('S05', 2, 5, { amount: 2000 });
  const first = await post(e2);
  await post({ session_id: 'S05', seq: 3, type: 'RULES_UPDATE', ts: ts(6), received_at: ts(6), rules: rs2 });
  const replay = await post({ ...e2, received_at: ts(40) });
  const { explanation: _e, ...firstNoExp } = first.body;
  verify('S05-replay', replay, { status: first.status, body: firstNoExp });
  assert.deepEqual(replay, first);
  const mism = await post({ ...e2, amount: 2001 });
  verify('S05-mismatch', mism, { status: 409, body: { error: 'PAYLOAD_MISMATCH' } });
});

test('S06: out-of-order wave [4,3,2], missing seq 5 gap timeout, late seq 5 -> 409 STALE_SEQ', async () => {
  const rs = {
    version: 'S06', default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{ id: 'R-C', priority: 1, enabled: true, text: 'If the number of earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 10 minutes before this event is 1 or more, then hold it for the analysts as an account takeover, and don\'t check any further rules.' }],
  };
  await post(startEv('S06', rs, { gap_timeout_ms: 60 }));
  const [r4, r3, r2] = await Promise.all([
    post(trEv('S06', 4, 8, { amount: 1000 })),
    post(trEv('S06', 3, 6, { amount: 1000 })),
    post(trEv('S06', 2, 4, { amount: 1000 })),
  ]);
  assert.equal(r2.body.decision, 'APPROVE'); // 0 earlier
  assert.equal(r3.body.decision, 'HOLD'); // sees seq 2 (1 earlier), not seq 4!
  assert.equal(r4.body.decision, 'HOLD'); // sees seq 2 & 3 (2 earlier)
  // seq 5 missing; seq 6 waits ~60ms then proceeds
  const r6 = await post(trEv('S06', 6, 12, { amount: 1000 }));
  assert.equal(r6.status, 200);
  const late5 = await post(trEv('S06', 5, 10, { amount: 1000 }));
  verify('S06-stale', late5, { status: 409, body: { error: 'STALE_SEQ' } });
});

test('S07: APPROVE, HOLD, HOLD_CAPACITY_EXCEEDED, and INSUFFICIENT_FUNDS', async () => {
  const rs = {
    version: 'S07', default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{ id: 'R-H', priority: 1, enabled: true, text: 'If the amount is 1000 or more, then hold it for the analysts as mule activity, and don\'t check any further rules.' }],
  };
  await post(startEv('S07', rs, { hold_capacity_per_hour: 1, accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 3500 }] }));
  assert.equal((await post(trEv('S07', 2, 5, { amount: 500 }))).body.balance_after, 3000); // APPROVE
  assert.equal((await post(trEv('S07', 3, 10, { amount: 1000 }))).body.decision, 'HOLD'); // uses capacity 1
  const capEx = await post(trEv('S07', 4, 15, { amount: 1000 })); // over capacity -> APPROVE + HOLD_CAPACITY_EXCEEDED
  verify('S07-cap', capEx, {
    status: 200,
    body: { decision: 'APPROVE', reason_codes: ['HOLD_CAPACITY_EXCEEDED'], matched_rules: ['R-H'], actions: [], balance_after: 1000, facts: {} },
  });
  const ins = await post(trEv('S07', 5, 20, { amount: 1500 }));
  verify('S07-ins', ins, {
    status: 200,
    body: { decision: 'DECLINE', reason_codes: ['INSUFFICIENT_FUNDS'], matched_rules: [], actions: [], balance_after: 1000, facts: {} },
  });
});

test('S08: frozen account blocks BILL_PAY but SALARY_CREDIT & REMITTANCE_IN still credit', async () => {
  const rs = {
    version: 'S08', default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{ id: 'R-F', priority: 1, enabled: true, text: 'If the amount is 1000 or more, then decline it as dormant reactivation, freeze the account, and don\'t check any further rules.' }],
  };
  await post(startEv('S08', rs, { accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 5000 }] }));
  assert.deepEqual((await post(trEv('S08', 2, 2, { amount: 2000 }))).body.actions, [{ type: 'FREEZE', account_id: 'A-1' }]);
  const bill = await post({ session_id: 'S08', seq: 3, type: 'BILL_PAY', ts: ts(4), received_at: ts(4), customer: cust(), account_id: 'A-1', amount: 100, biller_category: 'GAS' });
  verify('S08-frozen', bill, { status: 200, body: { decision: 'DECLINE', reason_codes: ['ACCOUNT_FROZEN'], matched_rules: [], actions: [], balance_after: 5000, facts: {} } });
  const sal = await post({ session_id: 'S08', seq: 4, type: 'SALARY_CREDIT', ts: ts(6), received_at: ts(6), customer: cust(), account_id: 'A-1', amount: 3000, source: 'ACME' });
  assert.equal(sal.body.balance_after, 8000);
  const rem = await post({ session_id: 'S08', seq: 5, type: 'REMITTANCE_IN', ts: ts(8), received_at: ts(8), customer: cust(), account_id: 'A-1', amount: 500, source_country: 'MY' });
  verify('S08-remit', rem, { status: 200, body: { decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: [], actions: [], balance_after: 8500, facts: {} } });
});

test('S09: INTERNAL transfer immediate credit vs HOLD + LEGIT capture vs HOLD + FRAUD release', async () => {
  const rs = {
    version: 'S09', default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{ id: 'R-IH', priority: 1, enabled: true, text: 'If the amount is 1000 or more, then hold it for the analysts as mule activity, and don\'t check any further rules.' }],
  };
  await post(startEv('S09', rs, {
    accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 5000 }, { account_id: 'A-2', customer_id: 'C-2', balance: 1000 }],
  }));
  // Approved INTERNAL (500) -> A-1: 4500, A-2: 1500
  await post(trEv('S09', 2, 2, { amount: 500, rail: 'INTERNAL', cp: 'A-2' }));
  // Held INTERNAL (1000) -> A-1: 3500, A-2 still 1500 until LEGIT
  await post(trEv('S09', 3, 4, { amount: 1000, rail: 'INTERNAL', cp: 'A-2' }));
  // Held INTERNAL (1200) -> A-1: 2300, A-2 still 1500
  await post(trEv('S09', 4, 6, { amount: 1200, rail: 'INTERNAL', cp: 'A-2' }));
  // LEGIT on seq 3 -> A-2 gets +1000 = 2500
  await post({ session_id: 'S09', seq: 5, type: 'ANALYST_VERDICT', ts: ts(7), received_at: ts(7), ref_seq: 3, verdict: 'LEGIT' });
  // FRAUD on seq 4 -> A-1 gets +1200 = 3500, A-2 stays 2500
  await post({ session_id: 'S09', seq: 6, type: 'ANALYST_VERDICT', ts: ts(8), received_at: ts(8), ref_seq: 4, verdict: 'FRAUD' });
  const checkA2 = await post({ session_id: 'S09', seq: 7, type: 'SALARY_CREDIT', ts: ts(9), received_at: ts(9), customer: cust('C-2'), account_id: 'A-2', amount: 1, source: 'X' });
  assert.equal(checkA2.body.balance_after, 2501);
  const checkA1 = await post(trEv('S09', 8, 10, { amount: 100 }));
  verify('S09-a1', checkA1, { status: 200, body: { decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: [], actions: [], balance_after: 3400, facts: {} } });
});

test('S10: FRAUD verdict marks payee confirmed_fraud; later LEGIT does not clear it', async () => {
  const rs = {
    version: 'S10', default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{ id: 'R-CF', priority: 1, enabled: true, text: 'If whether the payee is confirmed as a fraudster equals true, then decline it as mule activity, and don\'t check any further rules.' }],
  };
  await post(startEv('S10', rs));
  await post(trEv('S10', 2, 2, { amount: 100, cp: 'X-BAD' }));
  await post({ session_id: 'S10', seq: 3, type: 'ANALYST_VERDICT', ts: ts(3), received_at: ts(3), ref_seq: 2, verdict: 'FRAUD' });
  await post({ session_id: 'S10', seq: 4, type: 'ANALYST_VERDICT', ts: ts(4), received_at: ts(4), ref_seq: 2, verdict: 'LEGIT' });
  const r5 = await post(trEv('S10', 5, 5, { amount: 100, cp: 'X-BAD' }));
  verify('S10', r5, {
    status: 200,
    body: { decision: 'DECLINE', reason_codes: ['MULE_ACTIVITY'], matched_rules: ['R-CF'], actions: [], balance_after: 49900, facts: { 'counterparty.confirmed_fraud': true } },
  });
});

test('S11: feature time-window exact boundary [t-15m, t] inclusive & mins_since_out floored', async () => {
  const rs = {
    version: 'S11', default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{ id: 'R-W', priority: 1, enabled: true, text: 'If the number of earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 15 minutes before this event is 1 or more, then hold it for the analysts as an account takeover, and don\'t check any further rules.' }],
  };
  await post(startEv('S11', rs));
  await post(trEv('S11', 2, 10, { amount: 100 })); // t = 10
  const r3 = await post(trEv('S11', 3, 25, { amount: 100 })); // t = 25 -> t-15 = 10 (inclusive!) -> 1
  assert.equal(r3.body.facts['f.out_count_15m'], 1);
  assert.equal(r3.body.decision, 'HOLD');
  const r4 = await post(trEv('S11', 4, 41, { amount: 100 })); // t = 41 -> t-15 = 26 (seq 3 at 25 excluded!) -> 0
  verify('S11-edge', r4, {
    status: 200,
    body: { decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: [], actions: [], balance_after: 49700, facts: { 'f.out_count_15m': 0 } },
  });
});

test('S12: missing feature & empty history defaults + f.last_memo null when latest transfer lacks memo', async () => {
  const rs = {
    version: 'S12', default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [
      { id: 'R-M', priority: 1, enabled: true, text: 'If f.last_memo is missing or null, then hold it for the analysts as mule activity, and keep checking the rest.' },
      { id: 'R-X', priority: 2, enabled: true, text: 'If f.tr_max_60m is more than 100, then decline it as mule activity, and don\'t check any further rules.' },
    ],
  };
  await post(startEv('S12', rs));
  const r2 = await post(trEv('S12', 2, 5, { amount: 50, memo: 'rent' })); // empty history -> last_memo=null, tr_max_60m=null
  assert.deepEqual(r2.body.facts, { 'f.last_memo': null, 'f.tr_max_60m': null });
  assert.equal(r2.body.decision, 'HOLD');
  const r3 = await post(trEv('S12', 3, 10, { amount: 200 })); // no memo on seq 3 -> seq 4 sees last_memo=null!
  assert.equal(r3.body.facts['f.last_memo'], 'rent');
  const r4 = await post(trEv('S12', 4, 15, { amount: 100 }));
  verify('S12-last-memo', r4, {
    status: 200,
    body: { decision: 'DECLINE', reason_codes: ['MULE_ACTIVITY'], matched_rules: ['R-M', 'R-X'], actions: [], balance_after: 49750, facts: { 'f.last_memo': null, 'f.tr_max_60m': 200 } },
  });
});

test('S13: built-in facts accuracy (balance, hour, geo_is_home, pct_of_monthly_avg=0, first_seen_days, mins_since_ben)', async () => {
  const rs = {
    version: 'S13', default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{
      id: 'R-BI', priority: 1, enabled: true,
      text: 'If all of these: account.balance is 1000 or more, txn.hour is 22, txn.geo_is_home equals true, txn.amount_pct_of_monthly_avg is 100 or more, counterparty.first_seen_days is 5, counterparty.mins_since_beneficiary_add is 10 or more, then hold it for the analysts as dormant reactivation, and don\'t check any further rules.',
    }],
  };
  await post(startEv('S13', rs));
  await post({ session_id: 'S13', seq: 2, type: 'BENEFICIARY_ADD', ts: ts(5), received_at: ts(5), customer: cust(), beneficiary: { account_id: 'X-9', bank: 'B', name: 'N' } });
  const r3 = await post(trEv('S13', 3, 20, { amount: 500, geo: 'Rajshahi', cp: 'X-9', first_seen: '2026-12-05', cust: { avg_monthly_out: 0, home_geo: 'Rajshahi' } }));
  verify('S13', r3, {
    status: 200,
    body: {
      decision: 'HOLD', reason_codes: ['DORMANT_REACTIVATION'], matched_rules: ['R-BI'], actions: [], balance_after: 49500,
      facts: {
        'account.balance': 50000, 'txn.hour': 22, 'txn.geo_is_home': true,
        'txn.amount_pct_of_monthly_avg': 50000, 'counterparty.first_seen_days': 5, 'counterparty.mins_since_beneficiary_add': 15,
      },
    },
  });
});

test('S14: RULES_UPDATE mid-night + failed RULES_UPDATE (422) preserves previous ruleset', async () => {
  const rs1 = { version: '1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [{ id: 'R1', priority: 1, enabled: true, text: 'If the amount is 500 or more, then hold it for the analysts as card testing, and don\'t check any further rules.' }] };
  await post(startEv('S14', rs1));
  const badUp = { session_id: 'S14', seq: 2, type: 'RULES_UPDATE', ts: ts(5), received_at: ts(5), rules: { version: 'BAD', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [{ id: 'X', priority: 1, enabled: true, text: 'not a valid rule' }] } };
  verify('S14-422', await post(badUp), { status: 422, body: { error: 'COMPILATION_FAILED' } });
  verify('S14-422-dup', await post(badUp), { status: 422, body: { error: 'COMPILATION_FAILED' } });
  const r3 = await post(trEv('S14', 3, 10, { amount: 600 })); // still uses rs1 -> HOLD
  assert.equal(r3.body.decision, 'HOLD');
  assert.deepEqual(r3.body.matched_rules, ['R1']);
});

test('S15: concurrent multi-session isolation with identical account/customer/device/card IDs', async () => {
  const rsA = { version: 'A', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [{ id: 'RA', priority: 1, enabled: true, text: 'If the amount is 100 or more, then decline it as an account takeover, freeze the account, and don\'t check any further rules.' }] };
  const rsB = { version: 'B', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [{ id: 'RB', priority: 1, enabled: true, text: 'If f.out_count_10m is 1 or more, then hold it for the analysts as mule activity, and don\'t check any further rules.' }] };
  await Promise.all([
    post(startEv('S15-A', rsA, { accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 2000 }] })),
    post(startEv('S15-B', rsB, { accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 2000 }] })),
  ]);
  const [a2, b2] = await Promise.all([post(trEv('S15-A', 2, 5, { amount: 200 })), post(trEv('S15-B', 2, 5, { amount: 200 }))]);
  assert.equal(a2.body.decision, 'DECLINE');
  assert.equal(b2.body.decision, 'APPROVE');
  assert.equal(b2.body.balance_after, 1800);
  const [a3, b3] = await Promise.all([post(trEv('S15-A', 3, 7, { amount: 50 })), post(trEv('S15-B', 3, 7, { amount: 50 }))]);
  verify('S15-A3', a3, { status: 200, body: { decision: 'DECLINE', reason_codes: ['ACCOUNT_FROZEN'], matched_rules: [], actions: [], balance_after: 2000, facts: {} } });
  verify('S15-B3', b3, { status: 200, body: { decision: 'HOLD', reason_codes: ['MULE_ACTIVITY'], matched_rules: ['RB'], actions: [], balance_after: 1750, facts: { 'f.out_count_10m': 1 } } });
});
