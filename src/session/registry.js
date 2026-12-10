'use strict';
// SEQ-01: all state lives in a Session; sessions never share data.
function createSession(id, config) {
  return {
    id,
    config,
    accountIds: new Set(config.accounts.map((a) => a.account_id)), // for UNKNOWN_ACCOUNT (PS §8.4)
    nextSeq: 2, // seq 1 is SESSION_START (SEQ-02)
    createdAt: Date.now(),
  };
}

class SessionRegistry {
  constructor() { this.sessions = new Map(); }
  get(id) { return this.sessions.get(id); }
  has(id) { return this.sessions.has(id); }
  create(id, config) {
    const s = createSession(id, config);
    this.sessions.set(id, s);
    return s;
  }
  size() { return this.sessions.size; }
}

module.exports = { SessionRegistry, createSession };
