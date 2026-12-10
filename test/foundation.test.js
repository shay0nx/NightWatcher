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

const post = (body, raw = false) => fetch(`${base}/decide`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: raw ? body : JSON.stringify(body),
});

const env = (o) => ({ session_id: 's1', seq: 2, ts: '2026-12-10T22:00:00+06:00', received_at: '2026-12-10T22:00:00+06:00', ...o });
const startEvt = (sid = 's1') => env({
  session_id: sid, seq: 1, type: 'SESSION_START',
  config: { night_start: 'x', night_end: 'y', hold_capacity_per_hour: 1, gap_timeout_ms: 1500, accounts: [], rules: [] },
});
const transfer = (o = {}) => env({
  type: 'TRANSFER', customer: 'c', account_id: 'a', amount: 100, rail: 'X', device_id: 'd',
  geo: {}, counterparty: {}, ...o,
});

async function expectErr(res, status, code) {
  assert.equal(res.status, status);
  assert.match(res.headers.get('content-type'), /application\/json/);
  assert.equal((await res.json()).error, code);
}

test('API-02 health', async () => {
  const r = await fetch(`${base}/health`);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { status: 'ok' });
});

test('VAL-01 malformed json, arrays, scalars, null, empty', async () => {
  for (const raw of ['{bad', '[]', '"x"', '12', 'null', '']) {
    await expectErr(await post(raw, true), 400, 'MALFORMED_JSON');
  }
});

test('VAL-02 missing envelope field / null / missing type field', async () => {
  for (const k of ['session_id', 'seq', 'type', 'ts', 'received_at']) {
    const e = transfer(); delete e[k];
    await expectErr(await post(e), 400, 'MISSING_FIELD');
    await expectErr(await post({ ...transfer(), [k]: null }), 400, 'MISSING_FIELD');
  }
  for (const k of ['customer', 'account_id', 'amount', 'rail', 'device_id', 'geo', 'counterparty']) {
    const e = transfer(); delete e[k];
    await expectErr(await post(e), 400, 'MISSING_FIELD');
    await expectErr(await post({ ...transfer(), [k]: null }), 400, 'MISSING_FIELD');
  }
});

test('VAL-02 memo is optional (absent or null)', async () => {
  await post(startEvt());
  const e = transfer(); // no memo
  assert.equal((await post(e)).status, 501); // validated OK, processing is a later milestone
  assert.equal((await post(transfer({ memo: null }))).status, 501);
});

test('VAL-03 invalid values', async () => {
  for (const amount of [0, -5, 1.5, '100', true]) await expectErr(await post(transfer({ amount })), 400, 'INVALID_FIELD');
  for (const seq of [0, -1, 1.5, '2']) await expectErr(await post(transfer({ seq })), 400, 'INVALID_FIELD');
  for (const ts of ['2026-12-10 22:00:00', '2026-12-10T22:00:00Z', '2026-12-10T22:00:00+05:00', '2026-02-30T10:00:00+06:00', 5]) {
    await expectErr(await post(transfer({ ts })), 400, 'INVALID_FIELD');
  }
  await expectErr(await post(transfer({ customer: 7 })), 400, 'INVALID_FIELD');
});

test('VAL-03 login success must be boolean; verdict/ref_seq checked', async () => {
  const login = (o) => env({ type: 'LOGIN', customer: 'c', device_id: 'd', geo: {}, success: true, ...o });
  await expectErr(await post(login({ success: 'yes' })), 400, 'INVALID_FIELD');
  const v = (o) => env({ type: 'ANALYST_VERDICT', ref_seq: 2, verdict: 'FRAUD', ...o });
  await expectErr(await post(v({ verdict: 'MAYBE' })), 400, 'INVALID_FIELD');
  await expectErr(await post(v({ ref_seq: 1.5 })), 400, 'INVALID_FIELD');
  await expectErr(await post(v({ ref_seq: 0 })), 400, 'INVALID_FIELD');
});

test('VAL-04 unknown type', async () => {
  await expectErr(await post(env({ type: 'NOPE' })), 400, 'UNKNOWN_TYPE');
});

test('VAL-05 unknown session', async () => {
  await expectErr(await post(transfer({ session_id: 'ghost' })), 400, 'UNKNOWN_SESSION');
});

test('SESSION_START config validated', async () => {
  const bad = startEvt('s9'); delete bad.config.gap_timeout_ms;
  await expectErr(await post(bad), 400, 'MISSING_FIELD');
  const bad2 = startEvt('s9'); bad2.config.hold_capacity_per_hour = 'a';
  await expectErr(await post(bad2), 400, 'INVALID_FIELD');
  await expectErr(await post(env({ type: 'SESSION_START', seq: 1 })), 400, 'MISSING_FIELD');
});

test('VAL-07 400 creates no state (session not created by invalid start)', async () => {
  const bad = startEvt('s10'); delete bad.config.rules;
  await post(bad);
  await expectErr(await post(transfer({ session_id: 's10' })), 400, 'UNKNOWN_SESSION');
});

test('SEQ-01 sessions isolated in registry', async () => {
  assert.equal((await post(startEvt('iso-a'))).status, 200);
  await expectErr(await post(transfer({ session_id: 'iso-b' })), 400, 'UNKNOWN_SESSION');
});

test('SESSION_START returns ACK shape (RES-01)', async () => {
  const r = await post(startEvt('s-ack'));
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] });
});

test('API-04 unknown route is JSON', async () => {
  await expectErr(await fetch(`${base}/nope`), 404, 'NOT_FOUND');
});
