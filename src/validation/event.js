'use strict';
const { ApiError } = require('../errors');
const { EVENT_TYPES, VERDICTS, RAILS, ENTRY_MODES, SEGMENTS, AGE_BANDS } = require('../config/constants');
const { isValidTimestamp, isValidDate } = require('./time');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Field kinds (types per PS §7.4-7.7). Simple kinds are predicates; nested kinds carry `fields`.
const KINDS = {
  str: (v) => typeof v === 'string',
  posint: (v) => Number.isInteger(v) && v > 0, // amount: positive whole Taka (PS §7.4); seq (PS §7.2)
  int: (v) => Number.isInteger(v),
  bool: (v) => typeof v === 'boolean',
  obj: isObj,
  ts: isValidTimestamp,
  date: isValidDate,
  rail: (v) => RAILS.includes(v),
  entry_mode: (v) => ENTRY_MODES.includes(v),
  segment: (v) => SEGMENTS.includes(v),
  age_band: (v) => AGE_BANDS.includes(v),
  verdict: (v) => VERDICTS.includes(v),
};

// opts.optional: absent or null is fine (memo). opts.nullable: key required, null allowed (first_seen).
// opts.fields: nested block. opts.array: value is an array of blocks with `fields`.
const f = (name, kind, opts = {}) => ({ name, kind, ...opts });
const block = (name, fields, opts = {}) => ({ name, kind: 'obj', fields, ...opts });

const ENVELOPE = [
  f('session_id', 'str'), f('seq', 'posint'), f('type', 'str'),
  f('ts', 'ts'), f('received_at', 'ts'),
];

// PS §7.5
const CUSTOMER = block('customer', [
  f('id', 'str'), f('segment', 'segment'), f('age_band', 'age_band'),
  f('account_age_days', 'int'), f('last_active_days', 'int'),
  f('avg_monthly_out', 'int'), f('home_geo', 'str'),
]);

// PS §7.6
const COUNTERPARTY = block('counterparty', [
  f('account_id', 'str'), f('bank', 'str'), f('name', 'str'),
  f('first_seen', 'date', { nullable: true }),
]);
const BENEFICIARY = block('beneficiary', [f('account_id', 'str'), f('bank', 'str'), f('name', 'str')]);
const MERCHANT = block('merchant', [f('id', 'str'), f('category', 'str'), f('country', 'str')]);

// PS §7.7. The ruleset itself is never validated (RL §1.1: rulesets from the grader are well-formed).
const CONFIG = block('config', [
  f('night_start', 'ts'), f('night_end', 'ts'),
  f('hold_capacity_per_hour', 'int'), f('gap_timeout_ms', 'int'),
  { name: 'accounts', kind: 'obj', array: true, fields: [f('account_id', 'str'), f('customer_id', 'str'), f('balance', 'int')] },
  f('rules', 'obj'),
]);

const MEMO = f('memo', 'str', { optional: true });

// Required fields per type (PS §7.3).
const SCHEMAS = {
  SESSION_START: [CONFIG],
  RULES_UPDATE: [f('rules', 'obj')],
  SESSION_END: [],
  LOGIN: [CUSTOMER, f('device_id', 'str'), f('geo', 'str'), f('success', 'bool')],
  SIM_SWAP: [CUSTOMER],
  DEVICE_CHANGE: [CUSTOMER, f('old_device_id', 'str'), f('new_device_id', 'str')],
  PASSWORD_RESET: [CUSTOMER, f('device_id', 'str'), f('method', 'str')],
  BENEFICIARY_ADD: [CUSTOMER, BENEFICIARY],
  TRANSFER: [
    CUSTOMER, f('account_id', 'str'), f('amount', 'posint'), f('rail', 'rail'),
    f('device_id', 'str'), f('geo', 'str'), COUNTERPARTY, MEMO,
  ],
  MFS_CASHOUT: [CUSTOMER, f('account_id', 'str'), f('amount', 'posint'), f('agent_id', 'str'), f('geo', 'str'), MEMO],
  CARD_TXN: [
    CUSTOMER, f('account_id', 'str'), f('amount', 'posint'), f('card_id', 'str'),
    MERCHANT, f('entry_mode', 'entry_mode'),
  ],
  BILL_PAY: [CUSTOMER, f('account_id', 'str'), f('amount', 'posint'), f('biller_category', 'str')],
  SALARY_CREDIT: [CUSTOMER, f('account_id', 'str'), f('amount', 'posint'), f('source', 'str')],
  REMITTANCE_IN: [CUSTOMER, f('account_id', 'str'), f('amount', 'posint'), f('source_country', 'str')],
  ANALYST_VERDICT: [f('ref_seq', 'posint'), f('verdict', 'verdict')],
};

function checkFields(obj, fields, prefix = '') {
  for (const fld of fields) {
    const v = obj[fld.name];
    const has = Object.prototype.hasOwnProperty.call(obj, fld.name) && v !== undefined;
    const where = `${prefix}${fld.name}`;
    if (!has) {
      if (fld.optional) continue;
      throw new ApiError('MISSING_FIELD', `${where} is required`);
    }
    if (v === null) {
      if (fld.optional || fld.nullable) continue;
      throw new ApiError('MISSING_FIELD', `${where} is required`);
    }
    if (fld.array) {
      if (!Array.isArray(v)) throw new ApiError('INVALID_FIELD', `${where} must be an array`);
      v.forEach((item, i) => {
        if (!isObj(item)) throw new ApiError('INVALID_FIELD', `${where}[${i}] must be an object`);
        checkFields(item, fld.fields, `${where}[${i}].`);
      });
      continue;
    }
    if (!KINDS[fld.kind](v)) throw new ApiError('INVALID_FIELD', `${where} is invalid`);
    if (fld.fields) checkFields(v, fld.fields, `${where}.`);
  }
}

/** Validates a parsed body. Throws ApiError. Returns the event reduced to its listed top-level fields. */
function validateEvent(body) {
  if (!isObj(body)) throw new ApiError('MALFORMED_JSON', 'body must be a JSON object');
  checkFields(body, ENVELOPE);
  if (!EVENT_TYPES.includes(body.type)) throw new ApiError('UNKNOWN_TYPE', `unknown type ${body.type}`);
  const schema = SCHEMAS[body.type];
  checkFields(body, schema);

  const clean = {};
  for (const fld of [...ENVELOPE, ...schema]) {
    if (body[fld.name] !== undefined) clean[fld.name] = body[fld.name];
  }
  return clean;
}

module.exports = { validateEvent, SCHEMAS };
