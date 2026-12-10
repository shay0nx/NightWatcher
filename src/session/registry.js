'use strict';
const { Session } = require('./session');

// SEQ-01: all state lives in a Session; sessions never share data.
class SessionRegistry {
  constructor(deps = {}) { this.deps = deps; this.sessions = new Map(); }
  get(id) { return this.sessions.get(id); }
  has(id) { return this.sessions.has(id); }
  create(id, config) {
    const s = new Session(id, config, this.deps);
    this.sessions.set(id, s);
    return s;
  }
  size() { return this.sessions.size; }
}

module.exports = { SessionRegistry };
