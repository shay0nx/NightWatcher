'use strict';
// English rule compiler (RL §1.1, §1.7, §1.8, §2).
// If process.env.LLM_API_KEY is set, uses that LLM provider with a 4 s timeout; otherwise uses a deterministic parser.
const { sortRules } = require('./evaluator');

const DECISIONS = new Set(['APPROVE', 'HOLD', 'DECLINE']);
const REASONS = new Set(['ACCOUNT_TAKEOVER', 'MULE_ACTIVITY', 'SOCIAL_ENGINEERING_SCAM', 'CARD_TESTING', 'DORMANT_REACTIVATION', 'NONE']);
const OPS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'contains_any', 'is_missing']);

function validCond(c, depth = 0) {
  if (!c || typeof c !== 'object' || Array.isArray(c) || depth > 6) return false;
  if (Array.isArray(c.all)) return c.all.every((x) => validCond(x, depth + 1));
  if (Array.isArray(c.any)) return c.any.every((x) => validCond(x, depth + 1));
  if (c.not !== undefined) return validCond(c.not, depth + 1);
  return typeof c.fact === 'string' && OPS.has(c.op) && (c.op === 'is_missing' || Object.prototype.hasOwnProperty.call(c, 'value'));
}

function validateCompiled(obj, id) {
  if (!obj || typeof obj !== 'object') throw new Error('compiled rule is not an object');
  if (!validCond(obj.when)) throw new Error(`invalid condition in ${id}`);
  if (!obj.then || !DECISIONS.has(obj.then.decision) || !REASONS.has(obj.then.reason)) throw new Error(`invalid then in ${id}`);
  if (typeof obj.stop !== 'boolean') throw new Error(`invalid stop in ${id}`);
  return {
    when: obj.when,
    then: { decision: obj.then.decision, reason: obj.then.reason, freeze: obj.then.decision === 'DECLINE' && obj.then.freeze === true },
    stop: obj.stop,
  };
}

// ---- Deterministic parser (RL §1.7, §2) ------------------------------------
function parseOutcome(text) {
  const low = text.toLowerCase();
  let decision = null;
  if (/\bdecline\s+it\b|\bdecline\b/.test(low)) decision = 'DECLINE';
  else if (/\bhold\s+it\b|\bhold\b/.test(low)) decision = 'HOLD';
  else if (/\bapprove\s+it\b|\bapprove\b/.test(low)) decision = 'APPROVE';
  if (!decision) throw new Error('no decision in rule text');

  const reasonMap = [
    ['account takeover', 'ACCOUNT_TAKEOVER'], ['mule activity', 'MULE_ACTIVITY'],
    ['social engineering scam', 'SOCIAL_ENGINEERING_SCAM'], ['card testing', 'CARD_TESTING'],
    ['dormant reactivation', 'DORMANT_REACTIVATION'], ['no fraud reason', 'NONE'],
  ];
  let reason = null;
  for (const [phrase, code] of reasonMap) if (low.includes(phrase)) { reason = code; break; }
  if (!reason) throw new Error('no reason in rule text');

  const freeze = decision === 'DECLINE' && /\bfreeze the account\b/.test(low);
  let stop = null;
  if (/\bdon'?t check any further rules\b|\bdo not check any further rules\b/.test(low)) stop = true;
  else if (/\bkeep checking the rest\b/.test(low)) stop = false;
  if (stop === null) throw new Error('no stop flag in rule text');

  return { then: { decision, reason, freeze }, stop };
}

function extractConditionText(text) {
  let s = text.trim();
  // Remove outcome sentences/clauses:
  // Pattern 1: "If <cond>, [then] <outcome>."
  const ifThen = /^if\s+([\s\S]+?)(?:,\s*(?:then\s+)?|\s+then\s+)(?:approve|hold|decline)\s+it\b[\s\S]*$/i.exec(s);
  if (ifThen) return ifThen[1].trim();
  // Pattern 2: "<outcome> when/if <cond>. Once that matches, <stop>."
  const outFirst = /^(?:approve|hold|decline)\b[\s\S]*?\b(?:when|if)\s+([\s\S]+?)(?:\.\s*(?:once that matches|if this matches|and don'?t|and do not|and keep checking|don'?t check|keep checking)[\s\S]*)?\.?$/i.exec(s);
  if (outFirst) return outFirst[1].trim();
  // Pattern 3: "<cond>. <outcome>."
  const sentences = s.split(/\.\s+/);
  if (sentences.length >= 2) {
    const condParts = sentences.filter((p) => !/^(?:then\s+)?(?:approve|hold|decline|once that matches|if this matches)/i.test(p.trim()));
    if (condParts.length) return condParts.join('. ').replace(/^if\s+/i, '').trim();
  }
  throw new Error('cannot separate condition from outcome');
}

// Protect quoted strings and parentheticals before splitting on conjunctions.
function mask(s) {
  const saved = [];
  let out = '';
  let i = 0;
  while (i < s.length) {
    if (s[i] === '"') {
      let j = i + 1;
      while (j < s.length && (s[j] !== '"' || s[j - 1] === '\\')) j++;
      const idx = saved.length;
      saved.push(s.slice(i, j + 1));
      out += `\u0000Q${idx}\u0000`;
      i = j + 1;
    } else if (s[i] === '(') {
      let d = 1, j = i + 1;
      while (j < s.length && d > 0) { if (s[j] === '(') d++; else if (s[j] === ')') d--; j++; }
      const idx = saved.length;
      saved.push(s.slice(i, j));
      out += `\u0000P${idx}\u0000`;
      i = j;
    } else {
      out += s[i++];
    }
  }
  return { masked: out, unmask: (t) => t.replace(/\u0000[QP](\d+)\u0000/g, (_, k) => saved[Number(k)]) };
}

function splitTop(masked, sepRe) {
  const parts = masked.split(sepRe).map((p) => p.trim()).filter(Boolean);
  return parts;
}

function parseValueToken(raw) {
  const s = raw.trim().replace(/[.,;]+$/, '');
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null') return null;
  const numTyped = /^(?:the\s+)?number\s+(-?\d+)$/i.exec(s);
  if (numTyped) return Number(numTyped[1]);
  const strTyped = /^(?:the\s+)?string\s+"([^"]*)"$/i.exec(s);
  if (strTyped) return strTyped[1];
  if (/^"([^"]*)"$/.test(s)) return s.slice(1, -1);
  if (/^-?\d+$/.test(s)) return Number(s);
  // Published enums in plain words (RL §1.7)
  const low = s.toLowerCase();
  for (const r of ['NPSB', 'BEFTN', 'RTGS', 'INTERNAL']) if (low.includes(r.toLowerCase())) return r;
  for (const em of ['ONLINE', 'POS']) if (low === em.toLowerCase()) return em;
  for (const v of ['FRAUD', 'LEGIT']) if (low === v.toLowerCase()) return v;
  const segs = { student: 'STUDENT', salaried: 'SALARIED', business: 'BUSINESS', elderly: 'ELDERLY', 'expat family': 'EXPAT_FAMILY', expat_family: 'EXPAT_FAMILY', general: 'GENERAL' };
  for (const [k, v] of Object.entries(segs)) if (low.includes(k)) return v;
  const ages = ['18-25', '26-35', '36-45', '46-59', '60+'];
  for (const a of ages) if (low.includes(a)) return a;
  if (/aged\s+60\s+or\s+more|60\s+or\s+older/.test(low)) return '60+';
  return s;
}

function parseListValues(raw) {
  const quotes = [...raw.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  if (quotes.length) return quotes;
  return raw.split(/\s*,\s*|\s+or\s+|\s+and\s+/i).map(parseValueToken).filter((v) => v !== '');
}

function identifyFact(phrase) {
  const p = phrase.toLowerCase();
  // Exact keyword if present
  const kw = /\b(f\.[a-z0-9_]+|event\.[a-z0-9_.]+|account\.balance|txn\.[a-z0-9_]+|counterparty\.[a-z0-9_]+)\b/.exec(p);
  if (kw) return kw[1];

  // Built-in facts
  if (/available balance|account balance|could still spend/.test(p)) return 'account.balance';
  if (/hour.*dhaka|dhaka.*hour|clock in dhaka/.test(p)) return 'txn.hour';
  if (/home\s*(?:geo|city|district)|usual\s*(?:city|district)/.test(p)) return 'txn.geo_is_home';
  if (/percent.*monthly\s*avg|pct.*monthly|percentage of.*monthly/.test(p)) return 'txn.amount_pct_of_monthly_avg';
  if (/payee.*never paid|never paid.*payee|first_seen is null|payee is new/.test(p)) return 'counterparty.is_new';
  if (/days ago.*first paid|first paid.*days/.test(p)) return 'counterparty.first_seen_days';
  if (/confirmed.*fraud|fraudster/.test(p)) return 'counterparty.confirmed_fraud';
  if (/minutes.*added.*beneficiary|since.*beneficiary/.test(p)) return 'counterparty.mins_since_beneficiary_add';

  // Features (RL §2)
  const minM = /\b(\d+)\s+minutes?\b/.exec(p);
  const mins = minM ? Number(minM[1]) : null;
  if (/sim\s*swap|sim\s*was\s*swapped/.test(p)) return 'f.mins_since_sim_swap';
  if (/device\s*change/.test(p) && /minutes|ago|since/.test(p)) return 'f.mins_since_device_change';
  if (/password\s*reset/.test(p) && /method/.test(p)) return 'f.last_reset_method';
  if (/password\s*reset/.test(p) && /minutes|ago|since/.test(p)) return 'f.mins_since_reset';
  if (/new\s*device/.test(p) && /device\s*change/.test(p)) return 'f.new_device';
  if (/failed.*log\s*in/.test(p) && /minutes ago|since/.test(p) && !mins) return 'f.mins_since_fail';
  if (/succeed.*log\s*in|successful\s*login/.test(p) && /minutes ago|since/.test(p)) return 'f.mins_since_login';
  if (/failed.*log\s*in|failed\s*login/.test(p)) {
    if (/device/.test(p) && mins === 30) return 'f.dev_fail_30m';
    if (mins === 25) return 'f.failed_25m';
    if ([20, 30, 45, 60].includes(mins)) return `f.failed_logins_${mins}m`;
    return `f.unknown_failed_${mins || 0}m`;
  }
  if (/outgoing\s*payment/.test(p)) {
    if (/sum|total|amount/.test(p)) {
      if (/includ/.test(p) && mins === 30) return 'f.out_sum_30m_inc';
      if ([15, 30, 60, 90].includes(mins)) return `f.out_sum_${mins}m`;
    }
    if (/minutes ago|since/.test(p) && !mins) return 'f.mins_since_out';
    if (mins === 60) return 'f.out_cnt_60m';
    if ([10, 15, 20, 25, 30].includes(mins)) return `f.out_count_${mins}m`;
  }
  if (/new\s*payee/.test(p) && /sum|total|amount/.test(p) && mins === 90) return 'f.out_new_sum_90m';
  if (/different.*agent|agents/.test(p) && mins === 90) return 'f.agents_90m';
  if (/bill\s*payment/.test(p) && mins === 20) return 'f.bills_20m';
  if (/mfs\s*cash-?out/.test(p)) {
    if (/largest|max/.test(p) && mins === 45) return 'f.cash_max_45m';
    if (/customer/.test(p) && mins === 60) return 'f.cash_count_60m';
    if (mins === 10) return 'f.cashouts_10m';
  }
  if (/card\s*payment/.test(p)) {
    if (/largest|max/.test(p) && mins === 120) return 'f.card_max_120m';
    if (/largest|max/.test(p) && mins === 30) return 'f.card_max_30m';
    if (/at most 100|100 or less|small/.test(p) && mins === 10) return 'f.small_card_10m';
    if (mins === 5) return 'f.card_cnt_5m';
    if (mins === 10) return 'f.card_count_10m';
    if (mins === 15) return 'f.card_txn_15m';
    if (mins === 30) return 'f.card_30m';
  }
  if (/largest|max/.test(p) && /transfer/.test(p) && mins === 60) return 'f.tr_max_60m';
  if (/last.*memo|latest.*memo/.test(p)) return /cash-?out/.test(p) ? 'f.last_out_memo' : 'f.last_memo';
  if (/different.*device/.test(p) && mins === 60) return 'f.devices_60m';
  if (/different.*customer/.test(p) && /device/.test(p) && mins === 60) return 'f.dev_people_60m';
  if (/device/.test(p) && /10000/.test(p) && mins === 60) return 'f.dev_big_60m';
  if (/different.*(?:sender|account|payer)/.test(p) && /payee/.test(p)) {
    if (mins === 15) return 'f.senders_15m';
    if (mins === 30) return 'f.cp_senders_30m';
    if (mins === 60) return /includ/.test(p) ? 'f.senders_to_cp_60m' : 'f.payers_60m';
  }
  if (/customer/.test(p) && /sum|total/.test(p) && mins === 60) return 'f.cust_amt_60m';

  // Event fields
  if (/\bmemo\b/.test(p)) return 'event.memo';
  if (/\bamount\b/.test(p)) return 'event.amount';
  if (/\brail\b|sent by\b/.test(p)) return 'event.rail';
  if (/\bsegment\b|elderly|salaried|student|business|expat/.test(p)) return 'event.customer.segment';
  if (/\bage\b|aged\b/.test(p)) return 'event.customer.age_band';
  if (/account age/.test(p)) return 'event.customer.account_age_days';
  if (/last active/.test(p)) return 'event.customer.last_active_days';
  if (/average monthly/.test(p)) return 'event.customer.avg_monthly_out';
  if (/merchant.*country/.test(p)) return 'event.merchant.country';
  if (/merchant.*category/.test(p)) return 'event.merchant.category';
  if (/entry mode/.test(p)) return 'event.entry_mode';
  if (/biller/.test(p)) return 'event.biller_category';
  if (/source country/.test(p)) return 'event.source_country';
  if (/counterparty.*bank|payee.*bank/.test(p)) return 'event.counterparty.bank';
  if (/counterparty.*name|payee.*name/.test(p)) return 'event.counterparty.name';
  if (/\bgeo\b|made in|from/.test(p)) return 'event.geo';
  if (/\bevent type\b|it'?s a transfer|is a transfer/.test(p)) return 'event.type';

  return 'f.unknown_concept'; // RL §1.6 item 5: undefined concept -> missing fact, never 422
}

function parseLeaf(clause) {
  const low = clause.toLowerCase().trim();
  // Empty lists / groups (RL §1.7)
  if (/empty list of conditions.*always true/.test(low)) return { all: [] };
  if (/empty list of conditions.*never true/.test(low)) return { any: [] };
  if (/empty list of values.*never true/.test(low)) return { fact: identifyFact(clause), op: 'in', value: [] };
  if (/is missing or null/.test(low)) return { fact: identifyFact(clause), op: 'is_missing', value: true };

  // Special phrasings from Night 0: "it's a transfer to a payee they have never paid before"
  if (/transfer to a payee.*never paid before/.test(low)) {
    return { fact: 'counterparty.is_new', op: 'eq', value: true };
  }
  if (/^it'?s a (transfer|mfs cash-?out|card payment|bill payment)$/i.test(low)) {
    const map = { transfer: 'TRANSFER', 'mfs cash-out': 'MFS_CASHOUT', 'card payment': 'CARD_TXN', 'bill payment': 'BILL_PAY' };
    return { fact: 'event.type', op: 'eq', value: map[low.replace(/^it'?s a\s+/i, '')] };
  }

  // contains_any
  const ca = /contains any of these,?\s*ignoring case:?\s*([\s\S]+)$/i.exec(clause);
  if (ca) return { fact: identifyFact(clause), op: 'contains_any', value: parseListValues(ca[1]) };

  // in / not_in
  const notIn = /is none of(?: these)?:?\s*([\s\S]+)$/i.exec(clause);
  if (notIn) return { fact: identifyFact(clause), op: 'not_in', value: parseListValues(notIn[1]) };
  const isIn = /is one of(?: these)?:?\s*([\s\S]+)$/i.exec(clause);
  if (isIn) return { fact: identifyFact(clause), op: 'in', value: parseListValues(isIn[1]) };

  // neq
  const neq = /(?:is not equal to|is something other than)\s+([\s\S]+)$/i.exec(clause);
  if (neq) return { fact: identifyFact(clause), op: 'neq', value: parseValueToken(neq[1]) };

  // RL §1.7: "aged 60 or more" is age_band "60+", not numeric gte 60
  if (/aged\s+60\s+or\s+more|60\s+or\s+older/i.test(low)) return { fact: 'event.customer.age_band', op: 'eq', value: '60+' };

  // Boundaries: gte, lte, gt, lt
  let m;
  if ((m = /(\d+)\s+(?:taka\s+|minutes?\s+)?(?:ago\s+)?or\s+more/i.exec(clause)) || (m = /at\s+least\s+(\d+)/i.exec(clause))) {
    return { fact: identifyFact(clause), op: 'gte', value: Number(m[1]) };
  }
  if ((m = /(\d+)\s+(?:taka\s+|minutes?\s+)?(?:ago\s+)?or\s+less/i.exec(clause)) || (m = /no\s+more\s+than\s+(\d+)/i.exec(clause))) {
    return { fact: identifyFact(clause), op: 'lte', value: Number(m[1]) };
  }
  if ((m = /more\s+than\s+(-?\d+)/i.exec(clause))) {
    return { fact: identifyFact(clause), op: 'gt', value: Number(m[1]) };
  }
  if ((m = /less\s+than\s+(-?\d+)/i.exec(clause))) {
    return { fact: identifyFact(clause), op: 'lt', value: Number(m[1]) };
  }

  // eq
  const eq = /(?:equals|is equal to|\bis)\s+((?:the\s+(?:number|string)\s+)?(?:"[^"]*"|-?\d+|true|false|null|[A-Z0-9_+-]+))\s*$/i.exec(clause);
  if (eq) return { fact: identifyFact(clause), op: 'eq', value: parseValueToken(eq[1]) };

  // Plain enum phrases without "is": "sent by RTGS", "elderly customers"
  const fact = identifyFact(clause);
  if (fact === 'event.rail' || fact === 'event.customer.segment' || fact === 'event.customer.age_band' || fact === 'event.entry_mode') {
    return { fact, op: 'eq', value: parseValueToken(clause) };
  }

  return { fact, op: 'eq', value: true };
}

function parseCondition(raw) {
  let s = raw.trim().replace(/^on top of both of those\s+/i, '').replace(/[,;]+$/, '').trim();
  if (/^it is not the case that\s+/i.test(s)) {
    return { not: parseCondition(s.replace(/^it is not the case that\s+/i, '')) };
  }
  // Spoken list header: "three things come together: ..." / "all of these: ..." / "any one of these: ..."
  const allHead = /^(?:all of these|all of the following|(?:\w+|two|three|four|five)\s+things(?:\s+come\s+together)?):\s*([\s\S]+)$/i.exec(s);
  if (allHead) {
    const { masked, unmask } = mask(allHead[1].trim());
    const parts = splitTop(masked, /,\s*and\s+|,\s*|\s+and\s+(?=either\b|both\b|it is not\b|the\b|their\b|it'?s\b|this\b)/i).map((p) => parseCondition(unmask(p)));
    return parts.length === 1 ? parts[0] : { all: parts };
  }
  const anyHead = /^(?:any one of these|any of these|any of the following):\s*([\s\S]+)$/i.exec(s);
  if (anyHead) {
    const { masked, unmask } = mask(anyHead[1]);
    const parts = splitTop(masked, /,\s*or\s+|,\s*|\s+or\s+(?!more\b|less\b|older\b|null\b)/i).map((p) => parseCondition(unmask(p)));
    return parts.length === 1 ? parts[0] : { any: parts };
  }

  const { masked, unmask } = mask(s);

  // Check top-level "either A or B" ONLY when no outer ", and " precedes it
  const andParts = splitTop(masked, /,\s*and\s+(?:on top of both of those\s+)?|\s+and\s+(?=either\b|both\b|it is not\b|the\b|their\b|it's\b|this\b)/i);
  if (andParts.length > 1) {
    return { all: andParts.map((p) => parseCondition(unmask(p))) };
  }
  if (/^both\s+/i.test(masked)) {
    const body = masked.replace(/^both\s+/i, '');
    const parts = splitTop(body, /\s+and\s+/i);
    if (parts.length > 1) return { all: parts.map((p) => parseCondition(unmask(p))) };
  }
  if (/^either\s+/i.test(masked)) {
    const body = masked.replace(/^either\s+/i, '');
    const parts = splitTop(body, /\s+or\s+(?!more\b|less\b|older\b|null\b)/i);
    if (parts.length > 1) return { any: parts.map((p) => parseCondition(unmask(p))) };
  }
  const orParts = splitTop(masked, /,\s*or\s+|\s+or\s+(?!(?:more|less|older|null)\b)(?=the\b|their\b|it'?s\b|this\b|a\b|an\b|both\b|either\b|all\b|any\b|it is not\b)/i);
  if (orParts.length > 1) {
    return { any: orParts.map((p) => parseCondition(unmask(p))) };
  }

  return parseLeaf(unmask(masked));
}

function deterministicCompileRule(rule) {
  const { then, stop } = parseOutcome(rule.text);
  const condText = extractConditionText(rule.text);
  const when = parseCondition(condText);
  return validateCompiled({ when, then, stop }, rule.id);
}

// ---- Optional LLM provider (process.env.LLM_API_KEY, 4 s timeout) ------------
const SYSTEM_PROMPT = [
  'Convert a Night Watch fraud rule text into strict JSON matching:',
  '{"when": <cond>, "then": {"decision": "APPROVE"|"HOLD"|"DECLINE", "reason": "ACCOUNT_TAKEOVER"|"MULE_ACTIVITY"|"SOCIAL_ENGINEERING_SCAM"|"CARD_TESTING"|"DORMANT_REACTIVATION"|"NONE", "freeze": boolean}, "stop": boolean}',
  'Condition nodes: {"all":[...]}, {"any":[...]}, {"not":...}, or {"fact": keyword, "op": "eq"|"neq"|"gt"|"gte"|"lt"|"lte"|"in"|"not_in"|"contains_any"|"is_missing", "value": ...}.',
  'Keywords: event.* (type,amount,account_id,customer.*,geo,device_id,rail,memo,counterparty.*,agent_id,card_id,merchant.*,entry_mode,biller_category,source,source_country,success,old_device_id,new_device_id,method,beneficiary.*,ref_seq,verdict);',
  'built-ins: account.balance, txn.hour, txn.geo_is_home, txn.amount_pct_of_monthly_avg, counterparty.is_new, counterparty.first_seen_days, counterparty.confirmed_fraud, counterparty.mins_since_beneficiary_add;',
  'features: f.agents_90m, f.bills_20m, f.card_30m, f.card_cnt_5m, f.card_count_10m, f.card_max_120m, f.card_max_30m, f.card_txn_15m, f.cash_count_60m, f.cash_max_45m, f.cashouts_10m, f.cp_senders_30m, f.cust_amt_60m, f.dev_big_60m, f.dev_fail_30m, f.dev_people_60m, f.devices_60m, f.failed_25m, f.failed_logins_{20,30,45,60}m, f.last_memo, f.last_out_memo, f.last_reset_method, f.mins_since_{device_change,fail,login,out,reset,sim_swap}, f.new_device, f.out_cnt_60m, f.out_count_{10,15,20,25,30}m, f.out_new_sum_90m, f.out_sum_30m_inc, f.out_sum_{15,30,60,90}m, f.payers_60m, f.senders_15m, f.senders_to_cp_60m, f.small_card_10m, f.tr_max_60m.',
  'Unknown concepts must use fact "f.unknown_concept". Return ONLY raw JSON.',
].join('\n');

async function llmCompileRule(rule, apiKey) {
  const signal = AbortSignal.timeout(4000);
  const isGemini = apiKey.startsWith('AIza');
  let url = process.env.LLM_BASE_URL || (isGemini
    ? `https://generativelanguage.googleapis.com/v1beta/models/${process.env.LLM_MODEL || 'gemini-2.5-flash'}:generateContent?key=${apiKey}`
    : 'https://api.openai.com/v1/chat/completions');
  let headers = { 'content-type': 'application/json' };
  let body;
  if (isGemini) {
    body = JSON.stringify({
      contents: [{ parts: [{ text: `${SYSTEM_PROMPT}\n\nRule text:\n${rule.text}` }] }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0 },
    });
  } else {
    headers.authorization = `Bearer ${apiKey}`;
    body = JSON.stringify({
      model: process.env.LLM_MODEL || 'gpt-4o-mini',
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: rule.text }],
    });
  }
  const resp = await fetch(url, { method: 'POST', headers, body, signal });
  if (!resp.ok) throw new Error(`LLM HTTP ${resp.status}`);
  const data = await resp.json();
  const txt = isGemini ? data.candidates?.[0]?.content?.parts?.[0]?.text : data.choices?.[0]?.message?.content;
  const parsed = JSON.parse(txt.replace(/^```json\s*|\s*```$/g, '').trim());
  return validateCompiled(parsed, rule.id);
}

function makeCompiler({ cache = new Map() } = {}) {
  return async function compileRuleset(rulesJson) {
    const apiKey = process.env.LLM_API_KEY;
    const compiled = [];
    for (const r of rulesJson.rules) {
      let c = cache.get(r.text);
      if (!c) {
        c = apiKey ? await llmCompileRule(r, apiKey) : deterministicCompileRule(r);
        cache.set(r.text, c);
      }
      compiled.push({ id: r.id, priority: r.priority, enabled: r.enabled, ...c });
    }
    return { default: rulesJson.default, rules: sortRules(compiled) };
  };
}

const compileRuleset = makeCompiler();
module.exports = { compileRuleset, makeCompiler, deterministicCompileRule, validateCompiled };
