'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/app');
const { deterministicCompileRule } = require('../src/rules/compiler');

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

test('Audit #2: real 1500ms gap wait + compilation over HTTP stays well under 8s', async () => {
  const start = clone(N0.deliveries[0].event);
  start.session_id = 'GAP-1500';
  start.config.gap_timeout_ms = 1500;
  const r1 = await post(start);
  assert.equal(r1.status, 200);

  // seq 2 is missing; seq 3 arrives and waits ~1500ms
  const ev3 = clone(N0.deliveries[2].event);
  ev3.session_id = 'GAP-1500';
  ev3.seq = 3;
  const r3 = await post(ev3);
  console.log(`AUDIT_TIMING: compile_ms=${r1.ms.toFixed(2)}ms gap_1500_ms=${r3.ms.toFixed(2)}ms`);
  assert.equal(r3.status, 200);
  assert.ok(r3.ms >= 1400 && r3.ms < 8000, `gap wait ${r3.ms}ms out of bounds`);
});

test('Audit #6: simultaneous HTTP sessions with overlapping account/customer/payee IDs stay isolated', async () => {
  const mkStart = (sid, rules) => {
    const s = clone(N0.deliveries[0].event);
    s.session_id = sid;
    s.config.gap_timeout_ms = 50;
    s.config.accounts = [{ account_id: 'A-113', customer_id: 'C-113', balance: 5000 }];
    s.config.rules = { version: 'ISO', default: { decision: 'APPROVE', reason: 'NONE' }, rules };
    return s;
  };
  await Promise.all([
    post(mkStart('ISO-1', [{ id: 'R1', priority: 1, enabled: true, text: 'If the amount is 1000 or more, then decline it as an account takeover, freeze the account, and don\'t check any further rules.' }])),
    post(mkStart('ISO-2', [{ id: 'R2', priority: 1, enabled: true, text: 'If whether the payee is confirmed as a fraudster equals true, then decline it as mule activity, and don\'t check any further rules.' }])),
  ]);

  const tr = (sid, seq, amount) => {
    const e = clone(N0.deliveries[5].event);
    e.session_id = sid;
    e.seq = seq;
    e.amount = amount;
    return e;
  };

  // Session 1 freezes A-113 and gets FRAUD verdict on X-771
  const [d1, a2] = await Promise.all([post(tr('ISO-1', 2, 1000)), post(tr('ISO-2', 2, 1000))]);
  assert.equal(d1.body.decision, 'DECLINE');
  assert.equal(d1.body.actions[0].type, 'FREEZE');
  assert.equal(a2.body.decision, 'APPROVE');
  assert.equal(a2.body.balance_after, 4000);

  await post({ session_id: 'ISO-1', seq: 3, type: 'ANALYST_VERDICT', ts: '2026-12-10T23:25:00+06:00', received_at: '2026-12-10T23:25:01+06:00', ref_seq: 2, verdict: 'FRAUD' });

  // Session 2 is neither frozen nor has X-771 marked confirmed_fraud
  const b2 = await post(tr('ISO-2', 3, 1000));
  assert.equal(b2.body.decision, 'APPROVE');
  assert.equal(b2.body.balance_after, 3000);
});

test('Audit #7: diverse RL §1.7 English paraphrases compile accurately', () => {
  // both...and + not_in + neq + gt + lt + no more than
  const r1 = deterministicCompileRule({
    id: 'P1',
    text: 'If both the merchant country is none of these: "BD" and the amount is more than 100, and the customer\'s account age is no more than 30, then hold it for the analysts as social engineering scam, and keep checking the rest.',
  });
  assert.equal(r1.then.decision, 'HOLD');
  assert.equal(r1.then.reason, 'SOCIAL_ENGINEERING_SCAM');
  assert.equal(r1.stop, false);

  // strict string type + neq
  const r2 = deterministicCompileRule({
    id: 'P2',
    text: 'If the amount is not equal to the string "7000", then approve it with no fraud reason, and don\'t check any further rules.',
  });
  assert.deepEqual(r2.when, { fact: 'event.amount', op: 'neq', value: '7000' });
  assert.equal(r2.stop, true);

  // plain enums (RTGS, elderly, 60+) + any one of these + empty all
  const r3 = deterministicCompileRule({
    id: 'P3',
    text: 'Hold it for the analysts as social engineering scam when any one of these: sent by RTGS, elderly customers, aged 60 or more. Once that matches, keep checking the rest.',
  });
  assert.equal(r3.when.any.length, 3);
  assert.deepEqual(r3.when.any[0], { fact: 'event.rail', op: 'eq', value: 'RTGS' });
  assert.deepEqual(r3.when.any[1], { fact: 'event.customer.segment', op: 'eq', value: 'ELDERLY' });
  assert.deepEqual(r3.when.any[2], { fact: 'event.customer.age_band', op: 'eq', value: '60+' });

  const r4 = deterministicCompileRule({
    id: 'P4',
    text: 'If all of an empty list of conditions are met, which is always true, then approve it with no fraud reason, and keep checking the rest.',
  });
  assert.deepEqual(r4.when, { all: [] });
});

test('Audit #7 regression: "or more" and "or less" inside any/all lists do not split elements', () => {
  const rAny = deterministicCompileRule({
    id: 'REG-ANY',
    text: 'Hold it for the analysts as card testing when any one of these: the amount is 500 or more or the amount is 10 or less. Once that matches, keep checking the rest.',
  });
  assert.deepEqual(rAny.when, {
    any: [
      { fact: 'event.amount', op: 'gte', value: 500 },
      { fact: 'event.amount', op: 'lte', value: 10 },
    ],
  });

  const rAll = deterministicCompileRule({
    id: 'REG-ALL',
    text: 'If all of these: the amount is 100 or more, the customer\'s SIM was swapped 60 minutes ago or less, then decline it as an account takeover, and don\'t check any further rules.',
  });
  assert.deepEqual(rAll.when, {
    all: [
      { fact: 'event.amount', op: 'gte', value: 100 },
      { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
    ],
  });
});
