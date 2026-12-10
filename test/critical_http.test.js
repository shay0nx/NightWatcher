'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/app');

const N0 = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'Night_Watch_Night_0.json'), 'utf8'));
const clone = (o) => JSON.parse(JSON.stringify(o));

let server, base;
before(async () => {
  const app = createApp({ logger: { error() {} } });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const post = async (body) => {
  const t0 = performance.now();
  const r = await fetch(`${base}/decide`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json(), ms: performance.now() - t0 };
};

test('HTTP critical flows: APPROVE, DECLINE (insufficient & fraud rule), HOLD + FRAUD/LEGIT verdicts', async () => {
  const start = clone(N0.deliveries[0].event);
  start.session_id = 'CRIT-HTTP';
  start.config.accounts[0].balance = 10000;
  start.config.rules = {
    version: 'CRIT-1',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [
      {
        id: 'R-HOLD-1', priority: 10, enabled: true,
        text: 'If the amount is 2000 or more, then hold it for the analysts as mule activity, and don\'t check any further rules.',
      },
      {
        id: 'R-DEC-1', priority: 5, enabled: true,
        text: 'If the amount is 5000 or more, then decline it as an account takeover, freeze the account, and don\'t check any further rules.',
      },
    ],
  };
  const r1 = await post(start);
  assert.equal(r1.status, 200);
  assert.deepEqual(r1.body, { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] });

  const tpl = clone(N0.deliveries[5].event);
  tpl.session_id = 'CRIT-HTTP';
  const mkTr = (seq, amount, min) => ({
    ...clone(tpl), seq, amount,
    ts: `2026-12-10T23:${String(min).padStart(2, '0')}:00+06:00`,
    received_at: `2026-12-10T23:${String(min).padStart(2, '0')}:01+06:00`,
  });

  // 1. Successful APPROVE transfer
  const appRes = await post(mkTr(2, 1000, 1));
  assert.equal(appRes.status, 200);
  assert.equal(appRes.body.decision, 'APPROVE');
  assert.deepEqual(appRes.body.reason_codes, ['NONE']);
  assert.deepEqual(appRes.body.matched_rules, []);
  assert.deepEqual(appRes.body.actions, []);
  assert.equal(appRes.body.balance_after, 9000);
  assert.equal(appRes.body.explanation, 'APPROVE by default (NONE).');

  // 2. HOLD -> FRAUD verdict (releases 2500)
  const holdA = await post(mkTr(3, 2500, 2));
  assert.equal(holdA.status, 200);
  assert.equal(holdA.body.decision, 'HOLD');
  assert.deepEqual(holdA.body.reason_codes, ['MULE_ACTIVITY']);
  assert.deepEqual(holdA.body.matched_rules, ['R-HOLD-1']);
  assert.equal(holdA.body.balance_after, 6500);
  assert.equal(holdA.body.explanation, 'HOLD by R-HOLD-1 (MULE_ACTIVITY).');

  const vFraud = await post({ session_id: 'CRIT-HTTP', seq: 4, type: 'ANALYST_VERDICT', ts: '2026-12-10T23:03:00+06:00', received_at: '2026-12-10T23:03:01+06:00', ref_seq: 3, verdict: 'FRAUD' });
  assert.equal(vFraud.status, 200);
  assert.deepEqual(vFraud.body, { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] });

  // Verify balance restored (9000) via next HOLD of 3000 -> 6000, then LEGIT verdict captures it
  const holdB = await post(mkTr(5, 3000, 4));
  assert.equal(holdB.body.decision, 'HOLD');
  assert.equal(holdB.body.balance_after, 6000);

  const vLegit = await post({ session_id: 'CRIT-HTTP', seq: 6, type: 'ANALYST_VERDICT', ts: '2026-12-10T23:05:00+06:00', received_at: '2026-12-10T23:05:01+06:00', ref_seq: 5, verdict: 'LEGIT' });
  assert.equal(vLegit.status, 200);
  assert.deepEqual(vLegit.body, { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] });

  // 3. DECLINE due to insufficient funds (balance is 6000, request 7000)
  const insRes = await post(mkTr(7, 7000, 6));
  assert.equal(insRes.status, 200);
  assert.equal(insRes.body.decision, 'DECLINE');
  assert.deepEqual(insRes.body.reason_codes, ['INSUFFICIENT_FUNDS']);
  assert.deepEqual(insRes.body.matched_rules, []);
  assert.deepEqual(insRes.body.actions, []);
  assert.equal(insRes.body.balance_after, 6000);
  assert.match(insRes.body.explanation, /^DECLINE \(INSUFFICIENT_FUNDS\): available balance 6000 is lower than 7000\.$/);

  // 4. DECLINE due to fraud rule R-DEC-1 (5000, freeze: true)
  const decRes = await post(mkTr(8, 5000, 7));
  assert.equal(decRes.status, 200);
  assert.equal(decRes.body.decision, 'DECLINE');
  assert.deepEqual(decRes.body.reason_codes, ['ACCOUNT_TAKEOVER']);
  assert.deepEqual(decRes.body.matched_rules, ['R-DEC-1']);
  assert.deepEqual(decRes.body.actions, [{ type: 'FREEZE', account_id: 'A-113' }]);
  assert.equal(decRes.body.balance_after, 6000);
  assert.equal(decRes.body.explanation, 'DECLINE by R-DEC-1 (ACCOUNT_TAKEOVER), account frozen.');

  // 5. DECLINE due to frozen account
  const frzRes = await post(mkTr(9, 100, 8));
  assert.equal(frzRes.status, 200);
  assert.equal(frzRes.body.decision, 'DECLINE');
  assert.deepEqual(frzRes.body.reason_codes, ['ACCOUNT_FROZEN']);
  assert.equal(frzRes.body.explanation, 'DECLINE (ACCOUNT_FROZEN): account A-113 is frozen.');
});

test('HTTP benchmark: 30 concurrent requests latency & 8s limit', async () => {
  const start = clone(N0.deliveries[0].event);
  start.session_id = 'BENCH-30';
  start.config.accounts[0].balance = 15000;
  start.config.rules.rules = [];
  assert.equal((await post(start)).status, 200);

  const tpl = clone(N0.deliveries[5].event);
  tpl.session_id = 'BENCH-30';
  tpl.amount = 1000;

  const tStart = performance.now();
  const reqs = Array.from({ length: 30 }, (_, i) => post({
    ...tpl, seq: 2 + i,
    ts: `2026-12-10T23:${String(10 + i).padStart(2, '0')}:00+06:00`,
    received_at: `2026-12-10T23:${String(10 + i).padStart(2, '0')}:01+06:00`,
  }));
  const res = await Promise.all(reqs);
  const wallMs = performance.now() - tStart;
  const times = res.map((r) => r.ms);
  const maxMs = Math.max(...times);
  const avgMs = times.reduce((a, b) => a + b, 0) / times.length;
  const minMs = Math.min(...times);

  console.log(`BENCH_30: wall=${wallMs.toFixed(2)}ms min=${minMs.toFixed(2)}ms avg=${avgMs.toFixed(2)}ms max=${maxMs.toFixed(2)}ms`);
  assert.ok(res.every((r) => r.status === 200));
  assert.ok(maxMs < 8000, `max latency ${maxMs}ms exceeded 8000ms`);
  assert.equal(res.filter((r) => r.body.decision === 'APPROVE').length, 15);
  assert.equal(res.filter((r) => r.body.decision === 'DECLINE' && r.body.reason_codes[0] === 'INSUFFICIENT_FUNDS').length, 15);
});
