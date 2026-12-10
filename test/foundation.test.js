'use strict';
// Tests built from the official Night 0 structures (docs/Night_Watch_Night_0.json).
// A 200 reply to an "accepted" event means it passed validation and was processed (compiler stubbed).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/app');
const { ERROR_STATUS } = require('../src/config/constants');

const N0 = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'Night_Watch_Night_0.json'), 'utf8'));
const clone = (o) => JSON.parse(JSON.stringify(o));
const ev = (seq) => clone(N0.deliveries.find((d) => d.event.seq === seq).event);

let server, base, n = 0;
before(async () => {
  const app = createApp({ logger: { error() {} }, compiler: (r) => ({ default: r.default, rules: [] }) });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const post = (body, raw = false, headers = { 'content-type': 'application/json' }) =>
  fetch(`${base}/decide`, { method: 'POST', headers, body: raw ? body : JSON.stringify(body) });

// Opens a fresh session (config from Night 0 seq 1 plus a second account A-200) and returns its id.
async function openSession() {
  const sid = `T-${++n}`;
  const start = ev(1);
  start.session_id = sid;
  start.config.gap_timeout_ms = 1; // keep tests fast: far-ahead events give up missing slots at once
  start.config.accounts.push({ account_id: 'A-200', customer_id: 'C-200', balance: 5000 });
  const r = await post(start);
  assert.equal(r.status, 200);
  return sid;
}
const withSid = (e, sid) => ({ ...e, session_id: sid });

async function expectErr(res, status, code) {
  assert.equal(res.status, status);
  assert.match(res.headers.get('content-type'), /application\/json/);
  assert.deepEqual(await res.json(), { error: code }); // PS §8.4: body is exactly {"error": CODE}
}
const bad400 = async (event, code) => expectErr(await post(event), 400, code);
let seqCtr = 1000; // fresh seq per accepted event so earlier accepted events never collide
const accepted = async (event) => assert.equal((await post({ ...event, seq: ++seqCtr })).status, 200);

// Produces a mutated copy: path like 'customer.segment'
function mutate(e, p, value, remove = false) {
  const parts = p.split('.');
  let o = e;
  for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]];
  const last = parts[parts.length - 1];
  if (remove) delete o[last]; else o[last] = value;
  return e;
}

// ---- Official Night 0 events are accepted ---------------------------------
test('N0: every official Night 0 event passes validation; seq 1 gets the official ACK', async () => {
  const sid = `N0-${++n}`;
  for (const d of N0.deliveries) {
    const e = withSid(clone(d.event), sid);
    const r = await post(e);
    if (e.type === 'SESSION_START') {
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), d.body);
    } else {
      assert.equal(r.status, 200, `seq ${e.seq} ${e.type} was rejected`);
    }
  }
});

test('API-02 health', async () => {
  const r = await fetch(`${base}/health`);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { status: 'ok' });
});

// ---- Error shape and codes (PS §5.1, §8.4) ---------------------------------
test('error body is exactly {"error":CODE} with correct status; 422 is COMPILATION_FAILED', async () => {
  await expectErr(await post('{bad', true), 400, 'MALFORMED_JSON');
  assert.equal(ERROR_STATUS.COMPILATION_FAILED, 422);
  assert.equal(ERROR_STATUS.STALE_SEQ, 409);
  assert.equal(ERROR_STATUS.PAYLOAD_MISMATCH, 409);
  assert.equal(ERROR_STATUS.UNKNOWN_ACCOUNT, 400);
});

test('VAL-01 malformed json, arrays, scalars, null, empty, unsupported charset', async () => {
  for (const raw of ['{bad', '[]', '"x"', '12', 'null', '']) {
    await expectErr(await post(raw, true), 400, 'MALFORMED_JSON');
  }
  await expectErr(await post('{}', true, { 'content-type': 'application/json; charset=utf-16' }), 400, 'MALFORMED_JSON');
});

// ---- Envelope --------------------------------------------------------------
test('VAL-02/03 envelope: missing, null, mistyped; received_at is a timestamp', async () => {
  const sid = await openSession();
  for (const k of ['session_id', 'seq', 'type', 'ts', 'received_at']) {
    await bad400(mutate(withSid(ev(6), sid), k, undefined, true), 'MISSING_FIELD');
    await bad400(mutate(withSid(ev(6), sid), k, null), 'MISSING_FIELD');
  }
  for (const [k, v] of [['session_id', 5], ['seq', '6'], ['seq', 6.5], ['seq', 0], ['seq', -1], ['type', 7]]) {
    await bad400(mutate(withSid(ev(6), sid), k, v), k === 'type' ? 'INVALID_FIELD' : 'INVALID_FIELD');
  }
  for (const k of ['ts', 'received_at']) {
    for (const v of ['2026-12-10 23:20:00', '2026-12-10T23:20:00Z', '2026-12-10T23:20:00+05:00',
      '2026-12-10T23:20:00.5+06:00', '2026-02-30T10:00:00+06:00', '2026-12-10T25:00:00+06:00', 5, true]) {
      await bad400(mutate(withSid(ev(6), sid), k, v), 'INVALID_FIELD');
    }
  }
});

test('VAL-04 unknown type; VAL-05 unknown session', async () => {
  await bad400({ ...ev(2), type: 'NOPE' }, 'UNKNOWN_TYPE');
  await bad400({ ...ev(6), session_id: 'ghost' }, 'UNKNOWN_SESSION');
});

// ---- customer block (PS §7.5) ----------------------------------------------
test('customer block: must be an object with all 7 fields, typed and enumerated', async () => {
  const sid = await openSession();
  const fields = ['id', 'segment', 'age_band', 'account_age_days', 'last_active_days', 'avg_monthly_out', 'home_geo'];
  for (const type of [2, 4, 6]) { // LOGIN, SIM_SWAP, TRANSFER all carry customer
    await bad400(mutate(withSid(ev(type), sid), 'customer', undefined, true), 'MISSING_FIELD');
    await bad400(mutate(withSid(ev(type), sid), 'customer', null), 'MISSING_FIELD');
    for (const bogus of ['C-113', 5, [], true]) await bad400(mutate(withSid(ev(type), sid), 'customer', bogus), 'INVALID_FIELD');
  }
  for (const k of fields) {
    await bad400(mutate(withSid(ev(6), sid), `customer.${k}`, undefined, true), 'MISSING_FIELD');
    await bad400(mutate(withSid(ev(6), sid), `customer.${k}`, null), 'MISSING_FIELD');
  }
  for (const [k, v] of [['id', 5], ['segment', 'VIP'], ['segment', 'salaried'], ['age_band', '70+'], ['age_band', 30],
    ['account_age_days', '5'], ['account_age_days', 1.5], ['last_active_days', true], ['avg_monthly_out', 'x'],
    ['avg_monthly_out', 2.5], ['home_geo', 9]]) {
    await bad400(mutate(withSid(ev(6), sid), `customer.${k}`, v), 'INVALID_FIELD');
  }
  // valid boundaries
  for (const seg of ['STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL']) {
    await accepted(mutate(withSid(ev(6), sid), 'customer.segment', seg));
  }
  for (const ab of ['18-25', '26-35', '36-45', '46-59', '60+']) {
    await accepted(mutate(withSid(ev(6), sid), 'customer.age_band', ab));
  }
  await accepted(mutate(withSid(ev(6), sid), 'customer.avg_monthly_out', 0)); // "Can be 0"
});

// ---- TRANSFER fields, rail, counterparty, memo -----------------------------
test('TRANSFER: top-level required fields, geo string, rail enum, amount', async () => {
  const sid = await openSession();
  for (const k of ['account_id', 'amount', 'rail', 'device_id', 'geo', 'counterparty']) {
    await bad400(mutate(withSid(ev(6), sid), k, undefined, true), 'MISSING_FIELD');
    await bad400(mutate(withSid(ev(6), sid), k, null), 'MISSING_FIELD');
  }
  for (const amount of [0, -5, 1.5, '15000', true]) await bad400(mutate(withSid(ev(6), sid), 'amount', amount), 'INVALID_FIELD');
  await bad400(mutate(withSid(ev(6), sid), 'geo', { city: 'Dhaka' }), 'INVALID_FIELD'); // geo is a string
  await bad400(mutate(withSid(ev(6), sid), 'geo', 5), 'INVALID_FIELD');
  await bad400(mutate(withSid(ev(6), sid), 'device_id', 5), 'INVALID_FIELD');
  await bad400(mutate(withSid(ev(6), sid), 'account_id', 5), 'INVALID_FIELD');
  for (const rail of ['SWIFT', 'npsb', '', 5]) await bad400(mutate(withSid(ev(6), sid), 'rail', rail), 'INVALID_FIELD');
  for (const rail of ['NPSB', 'BEFTN', 'RTGS']) await accepted(mutate(withSid(ev(6), sid), 'rail', rail));
});

test('counterparty block: shape, first_seen key required but nullable and a YYYY-MM-DD date', async () => {
  const sid = await openSession();
  for (const k of ['account_id', 'bank', 'name', 'first_seen']) {
    await bad400(mutate(withSid(ev(6), sid), `counterparty.${k}`, undefined, true), 'MISSING_FIELD');
  }
  for (const k of ['account_id', 'bank', 'name']) {
    await bad400(mutate(withSid(ev(6), sid), `counterparty.${k}`, null), 'MISSING_FIELD');
    await bad400(mutate(withSid(ev(6), sid), `counterparty.${k}`, 7), 'INVALID_FIELD');
  }
  await bad400(mutate(withSid(ev(6), sid), 'counterparty', 'X-771'), 'INVALID_FIELD');
  await bad400(mutate(withSid(ev(6), sid), 'counterparty', []), 'INVALID_FIELD');
  for (const v of ['2026-12-10T00:00:00+06:00', '10-12-2026', '2026-13-01', '2026-02-30', 20261210, true]) {
    await bad400(mutate(withSid(ev(6), sid), 'counterparty.first_seen', v), 'INVALID_FIELD');
  }
  await accepted(withSid(ev(6), sid)); // official N0: first_seen null
  await accepted(mutate(withSid(ev(6), sid), 'counterparty.first_seen', '2026-12-01'));
});

test('memo: optional (absent or null), string when present', async () => {
  const sid = await openSession();
  await accepted(mutate(withSid(ev(6), sid), 'memo', undefined, true));
  await accepted(mutate(withSid(ev(6), sid), 'memo', null));
  await accepted(mutate(withSid(ev(6), sid), 'memo', ''));
  await accepted(mutate(withSid(ev(6), sid), 'memo', 'বাংলা memo'));
  await bad400(mutate(withSid(ev(6), sid), 'memo', 5), 'INVALID_FIELD');
  await bad400(mutate(withSid(ev(6), sid), 'memo', {}), 'INVALID_FIELD');
});

// ---- other event types built from the official structures -------------------
const login = (sid) => withSid(ev(2), sid);
const base2 = (sid, type, extra) => {
  const e = withSid(ev(4), sid); // SIM_SWAP: envelope + customer
  e.type = type;
  return Object.assign(e, extra);
};

test('LOGIN: device_id, geo string, success boolean', async () => {
  const sid = await openSession();
  for (const k of ['device_id', 'geo', 'success']) {
    await bad400(mutate(login(sid), k, undefined, true), 'MISSING_FIELD');
    await bad400(mutate(login(sid), k, null), 'MISSING_FIELD');
  }
  await bad400(mutate(login(sid), 'success', 'false'), 'INVALID_FIELD');
  await bad400(mutate(login(sid), 'success', 0), 'INVALID_FIELD');
  await bad400(mutate(login(sid), 'geo', {}), 'INVALID_FIELD');
  await accepted(login(sid));
});

test('CARD_TXN: merchant block and entry_mode enum', async () => {
  const sid = await openSession();
  const card = () => base2(sid, 'CARD_TXN', {
    account_id: 'A-113', amount: 100, card_id: 'K-1',
    merchant: { id: 'M-1', category: 'GROCERY', country: 'BD' }, entry_mode: 'POS',
  });
  await accepted(card());
  await accepted(mutate(card(), 'entry_mode', 'ONLINE'));
  for (const v of ['CHIP', 'pos', 5]) await bad400(mutate(card(), 'entry_mode', v), 'INVALID_FIELD');
  for (const k of ['card_id', 'merchant', 'entry_mode']) await bad400(mutate(card(), k, undefined, true), 'MISSING_FIELD');
  for (const k of ['id', 'category', 'country']) {
    await bad400(mutate(card(), `merchant.${k}`, undefined, true), 'MISSING_FIELD');
    await bad400(mutate(card(), `merchant.${k}`, null), 'MISSING_FIELD');
    await bad400(mutate(card(), `merchant.${k}`, 5), 'INVALID_FIELD');
  }
  await bad400(mutate(card(), 'merchant', 'M-1'), 'INVALID_FIELD');
});

test('BENEFICIARY_ADD: beneficiary block', async () => {
  const sid = await openSession();
  const ben = () => base2(sid, 'BENEFICIARY_ADD', { beneficiary: { account_id: 'X-771', bank: 'Eastern Bank', name: 'Rakib' } });
  await accepted(ben());
  await bad400(mutate(ben(), 'beneficiary', undefined, true), 'MISSING_FIELD');
  await bad400(mutate(ben(), 'beneficiary', 'X-771'), 'INVALID_FIELD');
  for (const k of ['account_id', 'bank', 'name']) {
    await bad400(mutate(ben(), `beneficiary.${k}`, undefined, true), 'MISSING_FIELD');
    await bad400(mutate(ben(), `beneficiary.${k}`, null), 'MISSING_FIELD');
    await bad400(mutate(ben(), `beneficiary.${k}`, 5), 'INVALID_FIELD');
  }
});

test('string fields of remaining types; ANALYST_VERDICT; RULES_UPDATE', async () => {
  const sid = await openSession();
  const cases = [
    ['DEVICE_CHANGE', { old_device_id: 'D1', new_device_id: 'D2' }, ['old_device_id', 'new_device_id']],
    ['PASSWORD_RESET', { device_id: 'D1', method: 'SMS_OTP' }, ['device_id', 'method']],
    ['MFS_CASHOUT', { account_id: 'A-113', amount: 10, agent_id: 'G-1', geo: 'Dhaka' }, ['account_id', 'amount', 'agent_id', 'geo']],
    ['BILL_PAY', { account_id: 'A-113', amount: 10, biller_category: 'ELECTRICITY' }, ['account_id', 'amount', 'biller_category']],
    ['SALARY_CREDIT', { account_id: 'A-113', amount: 10, source: 'ACME' }, ['account_id', 'amount', 'source']],
    ['REMITTANCE_IN', { account_id: 'A-113', amount: 10, source_country: 'MY' }, ['account_id', 'amount', 'source_country']],
  ];
  for (const [type, extra, keys] of cases) {
    await accepted(base2(sid, type, extra));
    for (const k of keys) {
      await bad400(mutate(base2(sid, type, extra), k, undefined, true), 'MISSING_FIELD');
      await bad400(mutate(base2(sid, type, extra), k, null), 'MISSING_FIELD');
      await bad400(mutate(base2(sid, type, extra), k, k === 'amount' ? 0 : 5), 'INVALID_FIELD');
    }
  }
  const verdict = (o = {}) => ({ ...withSid(ev(4), sid), customer: undefined, type: 'ANALYST_VERDICT', ref_seq: 6, verdict: 'FRAUD', ...o });
  await accepted(verdict());
  await accepted(verdict({ verdict: 'LEGIT' }));
  await bad400(verdict({ verdict: 'MAYBE' }), 'INVALID_FIELD');
  await bad400(verdict({ verdict: 'fraud' }), 'INVALID_FIELD');
  await bad400(verdict({ ref_seq: 1.5 }), 'INVALID_FIELD');
  await bad400(verdict({ ref_seq: '6' }), 'INVALID_FIELD');
  await bad400(verdict({ ref_seq: null }), 'MISSING_FIELD');
  await bad400(verdict({ verdict: undefined }), 'MISSING_FIELD');
  // RULES_UPDATE: rules is a ruleset object
  await accepted(withSid(ev(5), sid));
  await bad400(mutate(withSid(ev(5), sid), 'rules', undefined, true), 'MISSING_FIELD');
  await bad400(mutate(withSid(ev(5), sid), 'rules', null), 'MISSING_FIELD');
  await bad400(mutate(withSid(ev(5), sid), 'rules', 'English text'), 'INVALID_FIELD');
  await bad400(mutate(withSid(ev(5), sid), 'rules', []), 'INVALID_FIELD');
});

// ---- SESSION_START config (PS §7.7) ------------------------------------------
test('SESSION_START config: fields, timestamps, accounts array, rules object', async () => {
  const start = (sid) => { const e = ev(1); e.session_id = sid; return e; };
  const sid = () => `CFG-${++n}`;
  await bad400(mutate(start(sid()), 'config', undefined, true), 'MISSING_FIELD');
  await bad400(mutate(start(sid()), 'config', null), 'MISSING_FIELD');
  await bad400(mutate(start(sid()), 'config', 'x'), 'INVALID_FIELD');
  for (const k of ['night_start', 'night_end', 'hold_capacity_per_hour', 'gap_timeout_ms', 'accounts', 'rules']) {
    await bad400(mutate(start(sid()), `config.${k}`, undefined, true), 'MISSING_FIELD');
    await bad400(mutate(start(sid()), `config.${k}`, null), 'MISSING_FIELD');
  }
  for (const [k, v] of [['night_start', '2026-12-10'], ['night_end', 'late'], ['hold_capacity_per_hour', '5'],
    ['hold_capacity_per_hour', 1.5], ['gap_timeout_ms', '1500'], ['accounts', {}], ['accounts', 'A-113'], ['rules', 'text'], ['rules', []]]) {
    await bad400(mutate(start(sid()), `config.${k}`, v), 'INVALID_FIELD');
  }
  // accounts items
  for (const k of ['account_id', 'customer_id', 'balance']) {
    await bad400(mutate(start(sid()), `config.accounts.0.${k}`, undefined, true), 'MISSING_FIELD');
    await bad400(mutate(start(sid()), `config.accounts.0.${k}`, null), 'MISSING_FIELD');
  }
  await bad400(mutate(start(sid()), 'config.accounts.0.balance', '80000'), 'INVALID_FIELD');
  await bad400(mutate(start(sid()), 'config.accounts.0.balance', 1.5), 'INVALID_FIELD');
  await bad400(mutate(start(sid()), 'config.accounts.0.account_id', 5), 'INVALID_FIELD');
  await bad400(mutate(start(sid()), 'config.accounts', ['A-113']), 'INVALID_FIELD');
  // valid edge cases: empty accounts, zero capacity
  const ok = start(sid()); ok.config.accounts = []; ok.config.hold_capacity_per_hour = 0;
  assert.equal((await post(ok)).status, 200);
  // a rejected start creates no session (VAL-07 / PS §8.4)
  const rejected = sid();
  const badStart = mutate(start(rejected), 'config.gap_timeout_ms', undefined, true);
  await bad400(badStart, 'MISSING_FIELD');
  await bad400(withSid(ev(6), rejected), 'UNKNOWN_SESSION');
});

// ---- UNKNOWN_ACCOUNT (PS §8.4 p12) --------------------------------------------
test('UNKNOWN_ACCOUNT: money-event account and INTERNAL counterparty', async () => {
  const sid = await openSession();
  // money-out
  await bad400(mutate(withSid(ev(6), sid), 'account_id', 'A-999'), 'UNKNOWN_ACCOUNT');
  // money-in (both kinds)
  const credit = (type, extra) => Object.assign(base2(sid, type, { account_id: 'A-113', amount: 10 }), extra);
  await bad400(credit('SALARY_CREDIT', { source: 'S', account_id: 'A-999' }), 'UNKNOWN_ACCOUNT');
  await bad400(credit('REMITTANCE_IN', { source_country: 'MY', account_id: 'A-999' }), 'UNKNOWN_ACCOUNT');
  await bad400(credit('BILL_PAY', { biller_category: 'GAS', account_id: 'A-999' }), 'UNKNOWN_ACCOUNT');
  // INTERNAL transfer to an unknown counterparty account
  const internal = (cp) => mutate(mutate(withSid(ev(6), sid), 'rail', 'INTERNAL'), 'counterparty.account_id', cp);
  await bad400(internal('A-999'), 'UNKNOWN_ACCOUNT');
  await accepted(internal('A-200')); // known A- account of the night
  // non-INTERNAL transfers may pay any account, known or not
  await accepted(mutate(withSid(ev(6), sid), 'counterparty.account_id', 'X-999'));
  await accepted(mutate(withSid(ev(6), sid), 'counterparty.account_id', 'A-999'));
  // non-money events carry no account check
  await accepted(withSid(ev(2), sid));
  // a malformed event is reported as a field error, not as an unknown account/session
  await bad400(mutate(mutate(withSid(ev(6), 'ghost'), 'amount', 0), 'account_id', 'A-999'), 'INVALID_FIELD');
});

test('UNKNOWN_ACCOUNT uses the account list of its own session (isolation)', async () => {
  const a = await openSession(); // has A-113 and A-200
  const b = `T-${++n}`;
  const start = ev(1); start.session_id = b; // only A-113
  assert.equal((await post(start)).status, 200);
  const toA200 = (sid) => mutate(withSid(ev(6), sid), 'account_id', 'A-200');
  await accepted(toA200(a));
  await bad400(toA200(b), 'UNKNOWN_ACCOUNT');
});

// ---- Unrelated behaviour that must stay unchanged ----------------------------
test('400 creates no state: rejected SESSION_START leaves session unknown', async () => {
  const sid = `ISO-${++n}`;
  const bad = ev(1); bad.session_id = sid; delete bad.config.rules;
  await bad400(bad, 'MISSING_FIELD');
  await bad400(withSid(ev(2), sid), 'UNKNOWN_SESSION');
});

test('unlisted fields are ignored', async () => {
  const sid = await openSession();
  const e = withSid(ev(6), sid); e.surprise = { a: 1 }; e.customer.extra = 'x'; e.counterparty.note = 'y';
  await accepted(e);
});

test('unknown route is JSON', async () => {
  await expectErr(await fetch(`${base}/nope`), 404, 'NOT_FOUND');
});

