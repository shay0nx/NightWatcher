'use strict';
const { ERROR_STATUS } = require('./config/constants');

class ApiError extends Error {
  constructor(code, detail) {
    super(detail || code);
    this.code = code;
    this.status = ERROR_STATUS[code] || 400;
    this.detail = detail; // for logs only; never sent to the client
  }
}

// PS §8.4: the body is exactly {"error":"<CODE>"}.
function errorBody(err) {
  return { error: err.code };
}

module.exports = { ApiError, errorBody };
