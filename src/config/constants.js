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
// Published enums (PS §7.4, §7.5)
const RAILS = Object.freeze(['NPSB', 'BEFTN', 'RTGS', 'INTERNAL']);
const ENTRY_MODES = Object.freeze(['ONLINE', 'POS']);
const SEGMENTS = Object.freeze(['STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL']);
const AGE_BANDS = Object.freeze(['18-25', '26-35', '36-45', '46-59', '60+']);

const ERROR_STATUS = Object.freeze({
  MALFORMED_JSON: 400,
  MISSING_FIELD: 400,
  INVALID_FIELD: 400,
  UNKNOWN_TYPE: 400,
  UNKNOWN_SESSION: 400,
  UNKNOWN_ACCOUNT: 400,
  STALE_SEQ: 409,
  PAYLOAD_MISMATCH: 409,
  COMPILATION_FAILED: 422, // PS §5.1, §8.4; only on SESSION_START / RULES_UPDATE
});

module.exports = {
  EVENT_TYPES, MONEY_IN, MONEY_OUT, VERDICTS, RAILS, ENTRY_MODES, SEGMENTS, AGE_BANDS, ERROR_STATUS,
};
