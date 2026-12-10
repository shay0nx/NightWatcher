'use strict';
// Fact resolution (RL §1.5): event.<path>, built-ins, f.<feature>. Anything else is missing (null).
const { computeFeature, SPECS } = require('./features');
const { dhakaHour, dayNumber, dhakaDate } = require('../util/time');

const MONEY_OUT = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'];
const nn = (v) => v !== null && v !== undefined;

function eventPath(ev, path) {
  let o = ev;
  for (const part of path.split('.')) {
    if (o === null || typeof o !== 'object' || Array.isArray(o)) return null; // array elements cannot be addressed
    if (!Object.prototype.hasOwnProperty.call(o, part)) return null;
    o = o[part];
  }
  return nn(o) ? o : null;
}

/**
 * ctx: { event, t, history, balanceBefore, confirmedFraud(accountId)->bool }
 * Returns a function name -> value|null, with per-event caching.
 */
function makeFactReader(ctx) {
  const ev = ctx.event;
  const isOut = MONEY_OUT.includes(ev.type);
  const isTransfer = ev.type === 'TRANSFER';
  const cache = new Map();
  const builtin = {
    'account.balance': () => (isOut ? ctx.balanceBefore : null),
    'txn.hour': () => (isOut ? dhakaHour(ev.ts) : null),
    'txn.geo_is_home': () => (isOut && typeof ev.geo === 'string' ? ev.geo === ev.customer.home_geo : null),
    'txn.amount_pct_of_monthly_avg': () => (isOut ? Math.floor((ev.amount * 100) / Math.max(1, ev.customer.avg_monthly_out)) : null),
    'counterparty.is_new': () => (isTransfer ? !nn(ev.counterparty.first_seen) : null),
    'counterparty.first_seen_days': () => (isTransfer && nn(ev.counterparty.first_seen)
      ? dayNumber(dhakaDate(ev.ts)) - dayNumber(ev.counterparty.first_seen) : null),
    'counterparty.confirmed_fraud': () => (isTransfer ? ctx.confirmedFraud(ev.counterparty.account_id) : null),
    'counterparty.mins_since_beneficiary_add': () => {
      if (!isTransfer) return null;
      for (let i = ctx.history.length - 1; i >= 0; i--) {
        const h = ctx.history[i];
        if (h.type === 'BENEFICIARY_ADD' && h.ev.customer.id === ev.customer.id
          && h.ev.beneficiary.account_id === ev.counterparty.account_id) return Math.floor((ctx.t - h.t) / 60000);
      }
      return null;
    },
  };
  return function get(name) {
    if (cache.has(name)) return cache.get(name);
    let v = null;
    if (name.startsWith('event.')) v = eventPath(ev, name.slice(6));
    else if (builtin[name]) v = builtin[name]();
    else if (SPECS[name]) v = computeFeature(name, ev, ctx.t, ctx.history);
    v = nn(v) ? v : null;
    cache.set(name, v);
    return v;
  };
}

module.exports = { makeFactReader, eventPath, MONEY_OUT };
