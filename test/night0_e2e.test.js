'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/app');

const N0 = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'Night_Watch_Night_0.json'), 'utf8'));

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

test('Night 0 full HTTP replay: every delivery matches official status and all fields except explanation', async () => {
  const deliveries = N0.deliveries;
  // seq 1: SESSION_START alone, await ACK (PS §6)
  const r1 = await post(deliveries[0].event);
  assert.equal(r1.status, deliveries[0].status);
  assert.deepEqual(await r1.json(), deliveries[0].body);

  // seq 2: LOGIN
  const r2 = await post(deliveries[1].event);
  assert.equal(r2.status, deliveries[1].status);
  assert.deepEqual(await r2.json(), deliveries[1].body);

  // wave ooo: deliveries[2] (seq 3) and deliveries[3] (seq 4) sent out-of-order (4 before 3, 50ms stagger)
  const p4 = post(deliveries[3].event);
  await new Promise((r) => setTimeout(r, 50));
  const p3 = post(deliveries[2].event);
  const [res3, res4] = await Promise.all([p3, p4]);
  assert.equal(res3.status, deliveries[2].status);
  assert.deepEqual(await res3.json(), deliveries[2].body);
  assert.equal(res4.status, deliveries[3].status);
  assert.deepEqual(await res4.json(), deliveries[3].body);

  // seq 5, 6, 7
  for (let i = 4; i < deliveries.length; i++) {
    const d = deliveries[i];
    const res = await post(d.event);
    assert.equal(res.status, d.status);
    const body = await res.json();
    if (d.body.explanation !== undefined) {
      assert.equal(typeof body.explanation, 'string');
      assert.equal(body.explanation, d.body.explanation);
      const { explanation: _a, ...actual } = body;
      const { explanation: _b, ...expected } = d.body;
      assert.deepEqual(actual, expected);
    } else {
      assert.deepEqual(body, d.body);
    }
  }
});

test('HTTP load: 30 concurrent POST /decide requests on one account never overspend and finish < 8s', async () => {
  const start = JSON.parse(JSON.stringify(N0.deliveries[0].event));
  start.session_id = 'LOAD-30';
  start.config.accounts[0].balance = 10000;
  start.config.rules.rules = [];
  assert.equal((await post(start)).status, 200);

  const tpl = JSON.parse(JSON.stringify(N0.deliveries[5].event));
  tpl.session_id = 'LOAD-30';
  tpl.amount = 1000;

  const t0 = Date.now();
  const reqs = [];
  for (let i = 0; i < 30; i++) {
    const e = { ...tpl, seq: 2 + i, ts: `2026-12-10T23:${String(10 + i).padStart(2, '0')}:00+06:00` };
    reqs.push(post(e).then(async (r) => ({ status: r.status, body: await r.json() })));
  }
  const results = await Promise.all(reqs);
  assert.ok(Date.now() - t0 < 8000);
  assert.ok(results.every((r) => r.status === 200));
  assert.equal(results.filter((r) => r.body.decision === 'APPROVE').length, 10);
  assert.equal(results.filter((r) => r.body.decision === 'DECLINE' && r.body.reason_codes[0] === 'INSUFFICIENT_FUNDS').length, 20);
});
