'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { deterministicCompileRule, compileRuleset, makeCompiler } = require('../src/rules/compiler');

const N0 = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'Night_Watch_Night_0.json'), 'utf8'));

test('RL §1.7 Night 0 R-1 and R-2 compile to the exact official ASTs', async () => {
  const r1 = N0.deliveries[0].event.config.rules;
  const c1 = await compileRuleset(r1);
  assert.deepEqual(c1.rules[0], {
    id: 'R-ATO-02', priority: 10, enabled: true,
    when: {
      all: [
        { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
        { fact: 'counterparty.is_new', op: 'eq', value: true },
        {
          any: [
            { fact: 'event.amount', op: 'gte', value: 50000 },
            { fact: 'f.out_count_10m', op: 'gte', value: 1 },
          ],
        },
      ],
    },
    then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true },
    stop: true,
  });

  const r2 = N0.deliveries[4].event.rules;
  const c2 = await compileRuleset(r2);
  assert.deepEqual(c2.rules[0], c1.rules[0]); // R-ATO-02 reworded compiles identically!
  assert.deepEqual(c2.rules[1], {
    id: 'R-ATO-03', priority: 20, enabled: true,
    when: {
      all: [
        { fact: 'f.failed_logins_45m', op: 'gte', value: 2 },
        { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
      ],
    },
    then: { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: false },
    stop: false,
  });
});

test('RUL-09/10/11 paraphrases, operators, strict types, unknown concept -> missing fact, invalid -> throw', () => {
  // contains_any + not + is_missing
  const rA = deterministicCompileRule({
    id: 'A',
    text: 'If the memo contains any of these, ignoring case: "Cash", "বোনাস", and it is not the case that the merchant country is one of "BD", "MY", then hold it for the analysts as mule activity, and keep checking the rest.',
  });
  assert.deepEqual(rA, {
    when: {
      all: [
        { fact: 'event.memo', op: 'contains_any', value: ['Cash', 'বোনাস'] },
        { not: { fact: 'event.merchant.country', op: 'in', value: ['BD', 'MY'] } },
      ],
    },
    then: { decision: 'HOLD', reason: 'MULE_ACTIVITY', freeze: false },
    stop: false,
  });

  // strict type: "the number 1"
  const rB = deterministicCompileRule({
    id: 'B',
    text: 'If whether the payee is new equals the number 1, then approve it with no fraud reason, and don\'t check any further rules.',
  });
  assert.deepEqual(rB.when, { fact: 'counterparty.is_new', op: 'eq', value: 1 });
  assert.deepEqual(rB.then, { decision: 'APPROVE', reason: 'NONE', freeze: false });
  assert.equal(rB.stop, true);

  // unknown concept -> missing fact, NOT an error (RUL-10)
  const rC = deterministicCompileRule({
    id: 'C',
    text: 'If the customer\'s quantum risk score is 50 or more, then decline it as card testing, and keep checking the rest.',
  });
  assert.equal(rC.when.fact, 'f.unknown_concept');
  assert.equal(rC.when.op, 'gte');
  assert.equal(rC.when.value, 50);

  // empty list / is_missing
  const rD = deterministicCompileRule({
    id: 'D',
    text: 'If the memo is missing or null, then decline it as dormant reactivation, and don\'t check any further rules.',
  });
  assert.deepEqual(rD.when, { fact: 'event.memo', op: 'is_missing', value: true });

  // broken rule text -> throws (leads to 422)
  assert.throws(() => deterministicCompileRule({ id: 'BAD', text: 'gibberish without outcome' }));
});

test('compiler caches by rule text', async () => {
  const cache = new Map();
  const c = makeCompiler({ cache });
  const rs = { default: { decision: 'APPROVE', reason: 'NONE' }, rules: [{ id: '1', priority: 1, enabled: true, text: 'If the amount is more than 100, then hold it as card testing, and keep checking the rest.' }] };
  await c(rs);
  assert.equal(cache.size, 1);
  await c(rs);
  assert.equal(cache.size, 1);
});
