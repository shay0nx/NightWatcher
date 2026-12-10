'use strict';
// The 49 features of RL §2 (pp11-15), table-driven. History = valid processed non-duplicate events in seq order (RL §1.6).
const OUT4 = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'];
const nn = (v) => v !== null && v !== undefined;

const KEYS = {
  account: (e) => e.account_id,
  customer: (e) => (e.customer ? e.customer.id : undefined),
  card: (e) => e.card_id,
  device: (e) => e.device_id,
  payee: (e) => (e.counterparty ? e.counterparty.account_id : undefined),
};

const SPECS = {};
function def(name, s) { SPECS[`f.${name}`] = s; }

// window features
const W = (k, types, kind, win, extra = {}) => ({ key: k, types, kind, win, ...extra });
def('agents_90m', W('account', ['MFS_CASHOUT'], 'distinct', 90, { field: (e) => e.agent_id, inc: true }));
def('bills_20m', W('account', ['BILL_PAY'], 'count', 20));
def('card_30m', W('card', ['CARD_TXN'], 'count', 30));
def('card_cnt_5m', W('card', ['CARD_TXN'], 'count', 5));
def('card_count_10m', W('card', ['CARD_TXN'], 'count', 10));
def('card_txn_15m', W('card', ['CARD_TXN'], 'count', 15));
def('card_max_120m', W('card', ['CARD_TXN'], 'max', 120, { inc: true }));
def('card_max_30m', W('card', ['CARD_TXN'], 'max', 30));
def('cash_count_60m', W('customer', ['MFS_CASHOUT'], 'count', 60));
def('cash_max_45m', W('account', ['MFS_CASHOUT'], 'max', 45));
def('cashouts_10m', W('account', ['MFS_CASHOUT'], 'count', 10));
def('cp_senders_30m', W('payee', ['TRANSFER'], 'distinct', 30, { field: (e) => e.account_id, inc: true }));
def('cust_amt_60m', W('customer', ['TRANSFER', 'LOGIN'], 'sum', 60));
def('dev_big_60m', W('device', ['TRANSFER', 'MFS_CASHOUT'], 'count', 60, { filter: (e) => typeof e.amount === 'number' && e.amount >= 10000 }));
def('dev_fail_30m', W('device', ['LOGIN'], 'count', 30, { filter: (e) => e.success === false }));
def('dev_people_60m', W('device', ['LOGIN', 'TRANSFER'], 'distinct', 60, { field: (e) => (e.customer ? e.customer.id : undefined) }));
def('devices_60m', W('customer', ['LOGIN'], 'distinct', 60, { field: (e) => e.device_id }));
def('failed_25m', W('customer', ['LOGIN'], 'count', 25, { filter: (e) => e.success === false }));
for (const n of [20, 30, 45, 60]) def(`failed_logins_${n}m`, W('customer', ['LOGIN'], 'count', n, { filter: (e) => e.success === false }));
for (const n of [10, 15, 20, 25, 30]) def(`out_count_${n}m`, W('account', OUT4, 'count', n));
def('out_cnt_60m', W('account', OUT4, 'count', 60));
def('out_new_sum_90m', W('account', ['TRANSFER'], 'sum', 90, { filter: (e) => !e.counterparty || !nn(e.counterparty.first_seen) }));
def('out_sum_30m_inc', W('account', OUT4, 'sum', 30, { inc: true }));
for (const n of [15, 30, 60, 90]) def(`out_sum_${n}m`, W('account', OUT4, 'sum', n));
def('payers_60m', W('payee', ['TRANSFER'], 'distinct', 60, { field: (e) => e.account_id }));
def('senders_15m', W('payee', ['TRANSFER'], 'distinct', 15, { field: (e) => e.account_id, inc: true }));
def('senders_to_cp_60m', W('payee', ['TRANSFER'], 'distinct', 60, { field: (e) => e.account_id, inc: true }));
def('small_card_10m', W('card', ['CARD_TXN'], 'count', 10, { filter: (e) => typeof e.amount === 'number' && e.amount <= 100 }));
def('tr_max_60m', W('account', ['TRANSFER'], 'max', 60));
// latest-earlier features (no window)
const L = (k, types, kind, extra = {}) => ({ key: k, types, kind, win: null, ...extra });
def('last_memo', L('account', ['TRANSFER'], 'last', { field: (e) => e.memo }));
def('last_out_memo', L('account', ['TRANSFER', 'MFS_CASHOUT'], 'last', { field: (e) => e.memo }));
def('last_reset_method', L('customer', ['PASSWORD_RESET'], 'last', { field: (e) => e.method }));
def('new_device', L('customer', ['DEVICE_CHANGE'], 'last', { field: (e) => e.new_device_id }));
def('mins_since_device_change', L('customer', ['DEVICE_CHANGE'], 'mins'));
def('mins_since_fail', L('customer', ['LOGIN'], 'mins', { filter: (e) => e.success === false }));
def('mins_since_login', L('customer', ['LOGIN'], 'mins', { filter: (e) => e.success === true }));
def('mins_since_out', L('account', OUT4, 'mins'));
def('mins_since_reset', L('customer', ['PASSWORD_RESET'], 'mins'));
def('mins_since_sim_swap', L('customer', ['SIM_SWAP'], 'mins'));

const distinctKey = (v) => `${typeof v}:${JSON.stringify(v)}`;

/** history: [{type, t, ev}] earlier events in seq order; cur: current event with epoch ms `t`. */
function computeFeature(name, cur, curT, history) {
  const s = SPECS[name];
  if (!s) return null;
  const kv = KEYS[s.key](cur);
  if (!nn(kv)) return null; // current event has no value at the key => missing (RL §1.6 item 3)
  const qualifies = (e) => s.types.includes(e.type) && KEYS[s.key](e) === kv && (!s.filter || s.filter(e));
  const lo = s.win === null ? -Infinity : curT - s.win * 60000;
  const items = [];
  for (const h of history) {
    if (h.t < lo || h.t > curT) continue;
    if (qualifies(h.ev)) items.push(h);
  }
  if (s.inc && qualifies(cur)) items.push({ ev: cur, t: curT });
  switch (s.kind) {
    case 'count': return items.length;
    case 'distinct': { const set = new Set(); for (const h of items) { const v = s.field(h.ev); if (nn(v)) set.add(distinctKey(v)); } return set.size; }
    case 'sum': { let sum = 0; for (const h of items) if (typeof h.ev.amount === 'number') sum += h.ev.amount; return sum; }
    case 'max': { let m = null; for (const h of items) if (typeof h.ev.amount === 'number' && (m === null || h.ev.amount > m)) m = h.ev.amount; return m; }
    case 'last': { if (!items.length) return null; const v = s.field(items[items.length - 1].ev); return nn(v) ? v : null; }
    case 'mins': { if (!items.length) return null; return Math.floor((curT - items[items.length - 1].t) / 60000); }
    default: return null;
  }
}

module.exports = { computeFeature, FEATURE_NAMES: Object.keys(SPECS), SPECS };
