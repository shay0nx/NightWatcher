'use strict';
const { ERROR_STATUS } = require('./config/constants');

class ApiError extends Error {
  constructor(code, detail) {
    super(detail || code);
    this.code = code;
    this.status = ERROR_STATUS[code] || 400;
    this.detail = detail;
  }
}

// ASSUMPTION (pending PS 8.4): body is {"error": CODE, "message": detail}.
// Kept in ONE function so it is trivial to change once the official shape is known.
function errorBody(err) {
  return { error: err.code, message: err.detail || err.code };
}

module.exports = { ApiError, errorBody };
