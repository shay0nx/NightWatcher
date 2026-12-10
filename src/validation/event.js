'use strict';
const { ApiError } = require('../errors');
const { EVENT_TYPES, VERDICTS } = require('../config/constants');
const { isValidTimestamp } = require('./time');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Field kinds. Kinds marked "present" are shape-unknown until the official docs are available.
const KINDS = {
  str: (v) => typeof v === 'string' && v.length > 0,
  posint: (v) => Number.isInteger(v) && v > 0,
  int: (v) => Number.isInteger(v),
  bool: (v) => typeof v === 'boolean',
  obj: isObj,
  ts: isValidTimestamp,
  present: () => true, // presence only; see PENDING_OFFICIAL_VALUES
  verdict: (v) => VERDICTS.includes(v),
};

const f = (name, kind, opts = {}) => ({ name, kind, ...opts });

const ENVELOPE = [
  f('session_id', 'str'), f('seq', 'posint'), f('type', 'str'),
  f('ts', 'ts'), f('received_at', 'str'),
];

const CONFIG_FIELDS = [
  f('night_start', 'str'), f('night_end', 'str'),
  f('hold_capacity_per_hour', 'int'), f('gap_timeout_ms', 'posint'),
  f('accounts', 'present'), f('rules', 'present'),
];

// Required fields per type (audit section 5.1 / PS 7.3). `nullable` keys may be null but must exist.
const SCHEMAS = {
  SESSION_START: [f('config', 'obj')],
  RULES_UPDATE: [f('rules', 'present')],
  SESSION_END: [],
  LOGIN: [f('customer', 'str'), f('device_id', 'str'), f('geo', 'present'), f('success', 'bool')],
  SIM_SWAP: [f('customer', 'str')],
  DEVICE_CHANGE: [f('customer', 'str'), f('old_device_id', 'str'), f('new_device_id', 'str')],
  PASSWORD_RESET: [f('customer', 'str'), f('device_id', 'str'), f('method', 'str')],
  BENEFICIARY_ADD: [f('customer', 'str'), f('beneficiary', 'present')],
  TRANSFER: [
    f('customer', 'str'), f('account_id', 'str'), f('amount', 'posint'), f('rail', 'str'),
    f('device_id', 'str'), f('geo', 'present'), f('counterparty', 'present'),
    f('memo', 'present', { optional: true }),
  ],
  MFS_CASHOUT: [
    f('customer', 'str'), f('account_id', 'str'), f('amount', 'posint'), f('agent_id', 'str'),
    f('geo', 'present'), f('memo', 'present', { optional: true }),
  ],
  CARD_TXN: [
    f('customer', 'str'), f('account_id', 'str'), f('amount', 'posint'), f('card_id', 'str'),
    f('merchant', 'str'), f('entry_mode', 'str'),
  ],
  BILL_PAY: [f('customer', 'str'), f('account_id', 'str'), f('amount', 'posint'), f('biller_category', 'str')],
  SALARY_CREDIT: [f('customer', 'str'), f('account_id', 'str'), f('amount', 'posint'), f('source', 'str')],
  REMITTANCE_IN: [f('customer', 'str'), f('account_id', 'str'), f('amount', 'posint'), f('source_country', 'str')],
  ANALYST_VERDICT: [f('ref_seq', 'posint'), f('verdict', 'verdict')],
};

function checkFields(obj, fields, prefix = '') {
  for (const fld of fields) {
    const v = obj[fld.name];
    const present = Object.prototype.hasOwnProperty.call(obj, fld.name) && v !== null && v !== undefined;
    if (!present) {
      if (fld.optional) continue; // optional: absent or null is fine
      throw new ApiError('MISSING_FIELD', `${prefix}${fld.name} is required`);
    }
    if (!KINDS[fld.kind](v)) throw new ApiError('INVALID_FIELD', `${prefix}${fld.name} is invalid`);
  }
}

/** Validates a parsed body. Throws ApiError. Returns the event stripped of unlisted fields (U-08). */
function validateEvent(body) {
  if (!isObj(body)) throw new ApiError('MALFORMED_JSON', 'body must be a JSON object');
  checkFields(body, ENVELOPE);
  if (!EVENT_TYPES.includes(body.type)) throw new ApiError('UNKNOWN_TYPE', `unknown type ${body.type}`);
  const schema = SCHEMAS[body.type];
  checkFields(body, schema);
  if (body.type === 'SESSION_START') checkFields(body.config, CONFIG_FIELDS, 'config.');

  const clean = {};
  for (const fld of [...ENVELOPE, ...schema]) {
    if (body[fld.name] !== undefined) clean[fld.name] = body[fld.name];
  }
  return clean;
}

module.exports = { validateEvent, SCHEMAS };
