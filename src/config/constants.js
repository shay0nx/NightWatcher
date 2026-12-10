'use strict';
// Values stated in Claude's audit. Anything not in the audit is NOT guessed here;
// it is listed in PENDING_OFFICIAL_VALUES and enforced only once confirmed from the PS/RL.

const EVENT_TYPES = Object.freeze([
  'SESSION_START', 'RULES_UPDATE', 'SESSION_END', 'LOGIN', 'SIM_SWAP', 'DEVICE_CHANGE',
  'PASSWORD_RESET', 'BENEFICIARY_ADD', 'TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY',
  'SALARY_CREDIT', 'REMITTANCE_IN', 'ANALYST_VERDICT',
]);

const MONEY_IN = Object.freeze(['SALARY_CREDIT', 'REMITTANCE_IN']);
const MONEY_OUT = Object.freeze(['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY']);

const VERDICTS = Object.freeze(['FRAUD', 'LEGIT']);

const ERROR_STATUS = Object.freeze({
  MALFORMED_JSON: 400,
  MISSING_FIELD: 400,
  INVALID_FIELD: 400,
  UNKNOWN_TYPE: 400,
  UNKNOWN_SESSION: 400,
  UNKNOWN_ACCOUNT: 400,
  STALE_SEQ: 409,
  PAYLOAD_MISMATCH: 409,
  // 422 code name is not stated in the audit: see PENDING_OFFICIAL_VALUES.
});

const PENDING_OFFICIAL_VALUES = Object.freeze([
  'enum: transfer rail values',
  'enum: card entry_mode values',
  'enum: customer segment / age_band values',
  'name of the 422 error code',
  'exact JSON shape of an error body (PS 8.4)',
  'exact nested shapes: geo, counterparty, beneficiary, config.accounts, config.rules',
]);

module.exports = { EVENT_TYPES, MONEY_IN, MONEY_OUT, VERDICTS, ERROR_STATUS, PENDING_OFFICIAL_VALUES };
