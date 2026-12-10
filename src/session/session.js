'use strict';
const { parseTs } = require('../util/time');
const { evaluate, factNames } = require('../rules/evaluator');
const { combineMatches } = require('../rules/combine');
const { makeFactReader } = require('../facts/facts');
const { MONEY_IN, MONEY_OUT } = require('../config/constants');

const MAX_GAP_MS = 6000; // PS §12: every /decide must answer within 8 s
const ACK = () => ({ decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] });
const ok = (body) => ({ status: 200, body });
const err = (status, code) => ({ status, body: { error: code } });

// Stable stringify so key order never matters; organizer clarification: received_at may differ on duplicates.
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
function formatExplanation({ decision, reasons, ids, facts, actions }) {
  const head = `${decision}${ids.length ? ` by ${ids.join(', ')}` : ' by default'} (${reasons.join(', ')})`;
  const act = actions.length ? ', account frozen' : '';
  const factStr = Object.entries(facts).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ');
  return `${head}${act}${factStr ? `; facts: ${factStr}` : ''}.`;
}

const payloadHash = (obj) => { const { received_at, ...rest } = obj; return canonical(rest); }; // eslint-disable-line no-unused-vars

class Session {
  constructor(id, config, { compiler, now = Date.now, logger = console } = {}) {
    this.id = id;
    this.config = config;
    this.compiler = compiler;
    this.now = now;
    this.logger = logger;
    this.accountIds = new Set(config.accounts.map((a) => a.account_id));
    this.accounts = new Map(config.accounts.map((a) => [a.account_id, { avail: a.balance, frozen: false }]));
    this.nextSeq = 1;
    this.entries = new Map(); // seq -> entry (waiting or processed)
    this.history = []; // [{seq,type,t,ev}] valid processed events in seq order
    this.records = new Map(); // seq -> {event, hold}
    this.holdCount = new Map(); // Dhaka hour key -> final HOLDs
    this.fraudPayees = new Set();
    this.ruleset = { default: (config.rules && config.rules.default) || { decision: 'APPROVE', reason: 'NONE' }, rules: [] };
    this.timer = null;
    this.processing = false;
    this.gapMs = Math.min(Math.max(config.gap_timeout_ms, 0), MAX_GAP_MS);
  }

  /** Returns a promise of {status, body}. Never rejects. */
  submit(event, rawBody) {
    const hash = payloadHash(rawBody !== undefined ? rawBody : event);
    const existing = this.entries.get(event.seq);
    if (existing) return existing.hash === hash ? existing.promise : Promise.resolve(err(409, 'PAYLOAD_MISMATCH'));
    if (event.seq < this.nextSeq) return Promise.resolve(err(409, 'STALE_SEQ')); // slot already given up
    const entry = { seq: event.seq, hash, event, arrivedAt: this.now() };
    entry.promise = new Promise((resolve) => { entry.resolve = resolve; });
    this.entries.set(event.seq, entry);
    this.advance();
    return entry.promise;
  }

  // Process consecutive events; give up a missing slot once the gap timeout has passed (per slot, from the
  // earliest arrival of a higher waiting seq: PROVISIONAL C5).
  async advance() {
    if (this.processing) return;
    this.processing = true;
    try {
      if (this.timer) { clearTimeout(this.timer); this.timer = null; }
      for (;;) {
        const entry = this.entries.get(this.nextSeq);
        if (entry) { await this.process(entry); this.nextSeq += 1; continue; }
        let earliest = Infinity;
        for (const e of this.entries.values()) if (!e.done && e.arrivedAt < earliest) earliest = e.arrivedAt;
        if (earliest === Infinity) return; // nothing waiting
        const wait = earliest + this.gapMs - this.now();
        if (wait <= 0) { this.nextSeq += 1; continue; } // give the slot up
        this.timer = setTimeout(() => { this.timer = null; this.advance(); }, wait);
        return;
      }
    } finally {
      this.processing = false;
    }
  }

  async process(entry) {
    let res;
    try {
      res = await this.handle(entry.event);
    } catch (e) {
      this.logger.error('processing failed', e && e.stack);
      res = err(500, 'INTERNAL');
    }
    entry.done = true;
    entry.response = res;
    entry.resolve(res);
  }

  record(event) {
    this.history.push({ seq: event.seq, type: event.type, t: parseTs(event.ts), ev: event });
    if (!this.records.has(event.seq)) this.records.set(event.seq, { event });
  }

  async compile(rulesJson) {
    try { return { ruleset: await this.compiler(rulesJson) }; } catch (e) { return { error: e }; }
  }

  async handle(event) {
    let res;
    switch (event.type) {
      case 'SESSION_START': {
        const c = await this.compile(event.config.rules);
        if (c.error) { this.ruleset = { default: event.config.rules.default || this.ruleset.default, rules: [] }; res = err(422, 'COMPILATION_FAILED'); } else { this.ruleset = c.ruleset; res = ok(ACK()); }
        break;
      }
      case 'RULES_UPDATE': {
        const c = await this.compile(event.rules);
        if (c.error) res = err(422, 'COMPILATION_FAILED'); else { this.ruleset = c.ruleset; res = ok(ACK()); }
        break;
      }
      case 'ANALYST_VERDICT': res = ok(ACK()); this.applyVerdict(event); break;
      default:
        if (MONEY_IN.includes(event.type)) res = this.moneyIn(event);
        else if (MONEY_OUT.includes(event.type)) res = this.moneyOut(event);
        else res = ok(ACK());
    }
    this.record(event);
    return res;
  }

  moneyIn(ev) {
    const acct = this.accounts.get(ev.account_id);
    acct.avail += ev.amount;
    return ok({
      decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: [], actions: [], balance_after: acct.avail,
      facts: {}, explanation: `APPROVE: ${ev.type} of ${ev.amount} credited to ${ev.account_id}.`,
    });
  }

  moneyOut(ev) {
    const acct = this.accounts.get(ev.account_id);
    const systemDecline = (code, text) => ok({
      decision: 'DECLINE', reason_codes: [code], matched_rules: [], actions: [], balance_after: acct.avail,
      facts: {}, explanation: `DECLINE (${code}): ${text}`,
    });
    if (acct.frozen) return systemDecline('ACCOUNT_FROZEN', `account ${ev.account_id} is frozen.`);
    if (acct.avail < ev.amount) return systemDecline('INSUFFICIENT_FUNDS', `available balance ${acct.avail} is lower than ${ev.amount}.`);

    // step 4: rule engine
    const t = parseTs(ev.ts);
    const getFact = makeFactReader({
      event: ev, t, history: this.history, balanceBefore: acct.avail,
      confirmedFraud: (id) => this.fraudPayees.has(id),
    });
    const matched = evaluate(this.ruleset, getFact);
    const facts = {};
    for (const n of factNames(this.ruleset)) facts[n] = getFact(n);
    let { decision, reasons, freeze } = combineMatches(matched, this.ruleset.default);

    // step 5: hold capacity
    if (decision === 'HOLD') {
      const key = ev.ts.slice(0, 13);
      const used = this.holdCount.get(key) || 0;
      if (used >= this.config.hold_capacity_per_hour) { decision = 'APPROVE'; reasons = ['HOLD_CAPACITY_EXCEEDED']; } else this.holdCount.set(key, used + 1);
    }
    // step 6: freeze
    const actions = [];
    if (decision === 'DECLINE' && freeze) { actions.push({ type: 'FREEZE', account_id: ev.account_id }); acct.frozen = true; }

    // step 7: apply and store
    const receiver = ev.type === 'TRANSFER' && ev.rail === 'INTERNAL' ? this.accounts.get(ev.counterparty.account_id) : null;
    let hold = null;
    if (decision === 'APPROVE') { acct.avail -= ev.amount; if (receiver) receiver.avail += ev.amount; }
    else if (decision === 'HOLD') { acct.avail -= ev.amount; hold = { account: acct, amount: ev.amount, receiver, open: true }; }
    this.records.set(ev.seq, { event: ev, hold });

    const ids = matched.map((r) => r.id);
    return ok({
      decision, reason_codes: reasons, matched_rules: ids, actions, balance_after: acct.avail, facts,
      explanation: formatExplanation({ decision, reasons, ids, facts, actions }),
    });
  }

  // PS §10.4. PROVISIONAL C6-C8: unknown/future/unprocessed refs have no effect; only processed transfers mark a payee.
  applyVerdict(ev) {
    const rec = this.records.get(ev.ref_seq);
    if (!rec || ev.ref_seq >= ev.seq) return;
    if (rec.hold && rec.hold.open) {
      rec.hold.open = false;
      if (ev.verdict === 'FRAUD') rec.hold.account.avail += rec.hold.amount;
      else if (rec.hold.receiver) rec.hold.receiver.avail += rec.hold.amount;
    }
    if (ev.verdict === 'FRAUD' && rec.event.type === 'TRANSFER') this.fraudPayees.add(rec.event.counterparty.account_id);
  }
}

module.exports = { Session, canonical };
