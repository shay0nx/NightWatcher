# Traceability Matrix (verified against official documents)

Sources read in full: PS = Night_Watch_Problem_Statement.pdf (17 pp), RL = Night_Watch_Rule_Language.pdf (16 pp),
N0 = Night_Watch_Night_0.json (7 deliveries). Participant Guidelines: STILL NOT AVAILABLE.
"Explicit" = the document states it. "Interpretation" = my reading; needs your/organizer confirmation.
Status vocabulary: Done = implemented AND tested AND consistent with official text. Needs-fix = implemented but contradicts official text.
Verification date: M1 commit 32df06a. M1-fix applied afterwards (see section E); sections A1-A4 below are the pre-fix findings, kept as the record.

## A. Milestone 1 verification: confirmed, wrong, missing

### A1. Assumptions recorded earlier and their verdict
| Earlier assumption | Verdict | Official reference |
|---|---|---|
| Error body `{error, message}` | WRONG (extra field). Body is exactly `{"error":"<CODE>"}` | PS §8.4 p12 |
| 422 code name unknown | RESOLVED: `422 {"error":"COMPILATION_FAILED"}`, only on SESSION_START/RULES_UPDATE | PS §5.1 p6, §8.4; RL §1.8 p9 |
| `customer` is a string | WRONG. `customer` is a BLOCK `{id, segment, age_band, account_age_days, last_active_days, avg_monthly_out, home_geo}`. M1 would reject every real event (INVALID_FIELD) | PS §7.3 p8-9, §7.5 p9, §7.8; N0 seq 2,3,4,6 |
| `geo` any value | Must be a **string** | PS §7.4 p9 |
| `received_at` only non-empty string | WRONG. It is a timestamp in the same format; a malformed one is INVALID_FIELD ("a malformed timestamp") | PS §7.2 p8, §8.4 |
| enums unknown | RESOLVED: rail NPSB/BEFTN/RTGS/INTERNAL; entry_mode ONLINE/POS; segment STUDENT/SALARIED/BUSINESS/ELDERLY/EXPAT_FAMILY/GENERAL; age_band 18-25/26-35/36-45/46-59/60+; verdict FRAUD/LEGIT | PS §7.4 p9, §7.5 |
| nested blocks only "present" | WRONG. Shapes defined (see A2) | PS §7.5-7.7 pp9-10 |
| config.night_start/night_end = string | They are **timestamps** | PS §7.7 p10 |
| config.accounts present only | Array of `{account_id, customer_id, balance}` | PS §7.7 |
| config.rules / RULES_UPDATE.rules "present" | Object ruleset `{version, default{decision,reason}, rules[{id,priority,enabled,text}]}`. Graders always send well-formed rulesets; no ruleset validation required | PS §7.7, §9; RL §1.1-1.2, p4 |
| first_seen may be null, key required (U-06) | CONFIRMED explicit | PS §7.6 p10 ("The key itself is required") |
| memo absent or null OK (U-06) | CONFIRMED explicit; type string when present | PS §7.3 p9, §7.4 |
| Unlisted fields stripped (U-08) | PS says "Ignore them" (explicit). Stripping is an implementation choice, but see payload equality B3 | PS §7.2 p8 |
| Non-empty strings required | NOT in the docs. Empty string is a valid string; M1 rejects it (INVALID_FIELD). Needs decision | PS §7.2 types only |
| 501 for unprocessed events | Temporary; any status other than 200/400/409/422 fails the check | PS §5.1 p6 |
| ts strictly increases with seq | Explicit property of the input, not a validation rule | PS §7.2 p8 |

### A2. Official validation rules M1 does not yet enforce (missing validation)
| # | Rule | Ref |
|---|---|---|
| V1 | `customer` block: id string; segment, age_band enums; account_age_days, last_active_days, avg_monthly_out integers (avg may be 0); home_geo string; all required | PS §7.5 |
| V2 | `counterparty`: account_id, bank, name strings; first_seen date `YYYY-MM-DD` or null, **key required** | PS §7.6 |
| V3 | `beneficiary`: account_id, bank, name strings | PS §7.6 |
| V4 | `merchant`: id, category, country strings | PS §7.6 |
| V5 | rail enum; entry_mode enum | PS §7.4 |
| V6 | geo, memo (when non-null), agent_id, card_id, biller_category, source, source_country, method, old/new_device_id strings | PS §7.4 |
| V7 | config.night_start/night_end timestamps; hold_capacity_per_hour, gap_timeout_ms integers; accounts array of {account_id string, customer_id string, balance integer}; rules object | PS §7.7 |
| V8 | received_at validated as timestamp | PS §7.2 |
| V9 | UNKNOWN_ACCOUNT: money event account_id, or INTERNAL counterparty.account_id, not in config.accounts | PS §8.4 p12 |
| V10 | Body-parser failures other than bad JSON (bad charset etc.) must still produce a documented JSON error | PS §5.1 |

### A3. Code that is correct vs official text
| Item | Ref | Status |
|---|---|---|
| GET /health 200 `{"status":"ok"}` | PS §5 p6 | Done |
| MALFORMED_JSON for non-JSON and non-object (array, string, number, null) | PS §8.4 | Done |
| MISSING_FIELD for absent or null required | PS §8.4 | Done (top-level) |
| UNKNOWN_TYPE, UNKNOWN_SESSION codes and statuses | PS §8.4 | Done |
| timestamp format `YYYY-MM-DDTHH:MM:SS+06:00` | PS §7.2 p8 | Done for `ts` |
| amount positive integer, seq integer | PS §7.2, §7.4 | Done (note: seq >= 1 is interpretation of "1...N") |
| 400 changes no state | PS §8.4 p12 | Done for session creation; seq-slot half is M2 |
| ACK body for SESSION_START | PS §8.2 p11, N0 seq 1 | Done |
| Event type list (15) | PS §7.3, RL §2 p9 | Done |
| Per-type required fields (top-level names) | PS §7.3 | Done |

### A4. Tests that encode wrong assumptions (must be rewritten with the fixes)
`test/foundation.test.js` builds `customer: 'c'` (string), `geo: {}`, and checks no enums. All 13 pass today, but they validate the wrong schema. Night 0's real events would currently fail with INVALID_FIELD.

## B. Requirement status by ID, with exact references

Legend for status: Done / Needs-fix / Not started / Blocked-ambiguity.

### B1. API and reliability
| ID | Requirement (explicit) | Ref | Status |
|---|---|---|---|
| API-01 | Public HTTPS base URL, self-hosted | PS §5 p6, §13 | Not started |
| API-02 | /health 200 `{"status":"ok"}`, grader waits up to 90 s | PS §5 p6, §12 | Done locally |
| API-03 | All events via POST /decide | PS §5 p6 | Partial |
| API-04 | Only 200/400/409/422 (422 only on SESSION_START/RULES_UPDATE); else every check fails | PS §5.1 | Partial: error bodies fixed (E); temporary 501 for unprocessed events remains until M2/M3 |
| API-05 | 8 s per request incl. held events and compile; timeout => no money effect | PS §5.1, §12, RL §1.8 | Not started |
| API-06 | Synchronous, no callbacks | PS §2 p5 | By design |
| API-07 | Up until 12 Dec 10:00 PM | PS §4 p6, §12 | Not started |
| API-08 | Several nights concurrently; bursts ~30 | PS §6, §6.2, §12 | Not started |

### B2. Validation (PS §8.4 p12, §7)
| ID | Requirement | Status |
|---|---|---|
| VAL-01 | 400 MALFORMED_JSON | Done |
| VAL-02 | 400 MISSING_FIELD absent/null (first_seen null is valid; memo optional) | Done (all blocks; tests in foundation.test.js) |
| VAL-03 | 400 INVALID_FIELD wrong type/impossible value (non-integer or non-positive amount, unknown rail, malformed timestamp) | Done (enums, nested blocks, received_at; tests) |
| VAL-04 | 400 UNKNOWN_TYPE | Done |
| VAL-05 | 400 UNKNOWN_SESSION | Done (order vs other checks: see C) |
| VAL-06 | 400 UNKNOWN_ACCOUNT | Done (tests: money-out, money-in, bill, INTERNAL counterparty, per-session) |
| VAL-07 | 400 changes no state, not stored, does not take its seq's turn | Partial (needs M2) |
| VAL-08 | Timestamp format | Done (ts, received_at, config.night_start/night_end) |

### B3. Sequencing, duplicates (PS §6 p7, §6.2, §8.4)
| ID | Requirement | Status |
|---|---|---|
| SEQ-01 | State per session_id; nights isolated | Partial |
| SEQ-02 | seq 1 SESSION_START, N SESSION_END; SESSION_START sent alone, ACK awaited | Partial |
| SEQ-03 | Order by seq, not received_at ("received_at ... no rule and no pipeline step uses it") | Not started |
| SEQ-04 | Wait for missing event, never forever; gap_timeout_ms (1500 in every night); stagger <= 100 ms | Not started; semantics ambiguous (C) |
| SEQ-05 | 409 STALE_SEQ: event arrives after the night moved past its seq without it; late copy >= 4 s after slot given up | Not started |
| SEQ-06 | Duplicate (same seq, same payload) => exactly first response, even if rules changed | Not started |
| SEQ-07 | 409 PAYLOAD_MISMATCH: known seq, different payload | Not started; "payload" undefined (C) |
| SEQ-08 | 422 takes its seq's turn; duplicate gets same 422 | RL §1.8 p9; Not started |

### B4. Ledger / pipeline (PS §10)
LED-01 opening balances (§7.7, §10.1); LED-02 money-in credit, APPROVE ["NONE"], no rules, even frozen (§10.1, §10.2 step 1); LED-03 money-out = every other amount-carrying type (§10.1); LED-04 step order 1-7 (§10.2); LED-05 frozen => DECLINE ACCOUNT_FROZEN, short => DECLINE INSUFFICIENT_FUNDS, both with matched_rules [] actions [] and stored (§10.2); LED-06 APPROVE debits / HOLD reserves / DECLINE nothing (§10.1); LED-07 INTERNAL credit on approve, on LEGIT if held (§10.1, §10.4); LED-08 capacity per Dhaka hour of event, only final HOLDs, never returned (§10.3); LED-09 HOLD at capacity => APPROVE + [HOLD_CAPACITY_EXCEEDED], matched_rules unchanged (§10.2 step 5); LED-10 FREEZE action if final DECLINE and any matched DECLINE rule has freeze:true (§10.2 step 6); LED-11 freeze for rest of night, blocks money-out only (§10.5); LED-12 verdict effects (§10.4); LED-13 FRAUD on TRANSFER marks payee confirmed_fraud (§10.4; RL §1.5 p6). All **Not started**. Note PS §10.2: "steps 5-7 always follow step 4"; "available balance" includes holds (§10.1).

### B5. Response (PS §8)
RES-01 non-money events exactly `{"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}` (§8.2 p11, N0); RES-02 exact enums/order; RES-03 balance_after = available balance after event, money events only (omit or null otherwise); RES-04 facts = every feature/built-in read by an enabled rule, null if missing, no event.*, no disabled-rule facts, only for events that reached the rule engine; RES-05 explanation string on money events (not scored). **N0 seq 6 confirms** facts shape (`f.mins_since_sim_swap`, `counterparty.is_new`, `f.out_count_10m`, `f.failed_logins_45m`). All Not started except RES-01 (SESSION_START only).

### B6. Rules (RL §1) and Facts/Features (RL §1.5-1.6, §2)
RUL-01..12 and FCT-01..09 unchanged from the plan. Official references: ordering priority asc then id codepoint, enabled, stop (RL §1.2 p4); all/any/not, empty all true, empty any false, max 5 levels (RL §1.1, §1.3, p4); ten operators and strict typing (RL §1.4 p5); event/built-in/feature fact kinds (RL §1.5-1.6 pp5-6); conventions for English (RL §1.7 pp7-8); 422 behaviour (RL §1.8 p9); keyword table (RL §2 pp9-15). The 49 features were **recounted from RL §2 and equal 49**. Exactly six include the current event: agents_90m, card_max_120m, cp_senders_30m, out_sum_30m_inc, senders_15m, senders_to_cp_60m. All **Not started**.
Correction to the audit's key grouping: f.cust_amt_60m counts TRANSFER and LOGIN (logins skipped when no amount); f.dev_people_60m counts LOGIN+TRANSFER by device; f.last_memo uses TRANSFER only, f.last_out_memo TRANSFER+MFS_CASHOUT. Window edges inclusive; minutes floored.

### B7. Submission (PS §4 p6, §13 p15, §14 p16)
SUB-01..05 as before. Participant Guidelines (conduct rules, AI-tool rules, restart rules) still missing.

## E. M1-fix results (this change)

Run with `npm test` (tests bind a local port): **20 tests, 20 pass, 0 fail.** Tests are built from the official Night 0 JSON (`docs/Night_Watch_Night_0.json`); all 7 official events pass validation and seq 1 returns the official ACK body.

| Correction | Ref | Code | Test |
|---|---|---|---|
| customer is a block with 7 typed fields + enums | PS §7.5 | validation/event.js CUSTOMER | customer block test |
| counterparty/beneficiary/merchant blocks; first_seen key required, null or YYYY-MM-DD | PS §7.6 | event.js, time.js isValidDate | counterparty, BENEFICIARY_ADD, CARD_TXN tests |
| geo string, memo optional string, other strings | PS §7.3-7.4 | event.js | TRANSFER, memo, LOGIN, remaining-types tests |
| enums rail, entry_mode, segment, age_band, verdict | PS §7.4-7.5 | config/constants.js | enum cases in the tests above |
| received_at timestamp | PS §7.2 | event.js ENVELOPE | envelope test |
| config: timestamps, integers, accounts array of {account_id, customer_id, balance}, rules object (ruleset contents not validated, RL §1.1) | PS §7.7 | event.js CONFIG | SESSION_START config test |
| RULES_UPDATE.rules must be an object | PS §7.3, §9 | event.js | RULES_UPDATE cases |
| error body exactly `{"error":CODE}`; 422 = COMPILATION_FAILED mapped (not yet emitted) | PS §5.1, §8.4; RL §1.8 | errors.js, constants.js | error shape test |
| UNKNOWN_ACCOUNT (money event account_id, INTERNAL counterparty) per session | PS §8.4 | app.js checkAccounts, session.accountIds | UNKNOWN_ACCOUNT tests |
| body-reader failures (bad charset, too large) => 400 MALFORMED_JSON JSON | PS §5.1 | app.js error middleware | VAL-01 test (utf-16 charset) |

Not changed (out of scope): the temporary 501 for non-SESSION_START events, session creation stub, seq/ordering, duplicates, and anything touching C1-C5.
Interpretation choices made in this fix (flag if you disagree): empty strings are accepted as strings (PS only says "string"); `hold_capacity_per_hour`/`gap_timeout_ms`/`balance`/`*_days` accept any integer (PS only says integer); `seq`/`ref_seq` stay positive integers (unchanged from M1); a malformed event is reported as its field error before UNKNOWN_SESSION/UNKNOWN_ACCOUNT.

## C. Unresolved ambiguities (not settled by any official document)
| # | Question | References and why it is open | Needs |
|---|---|---|---|
| C1 | Multiple matching rules: final decision and reason_codes | RL §1.2 p4 (priority, stop), PS §8.2 ("From the matched rules"), PS §10.2 step 6 ("final decision", "any matched DECLINE rule"). No text defines combination. N0 never has two matches (only seq 6, one match) | Organizers |
| C2 | When no rule matches: are reason_codes `[default.reason]`? default may carry a fraud family | RL §1.2 p4 "default ... used when no rule matches"; PS §8.2 says ["NONE"] when nothing to report. Not shown in N0 | Organizers / interpretation `[default.reason]` |
| C3 | After failed SESSION_START: whose "default"? | RL §1.8 p9 "every event ... gets the ruleset's default" but no ruleset compiled. `default` is JSON (PS §9) so it is readable | Interpretation: use the JSON default |
| C4 | Payload equality for duplicate vs mismatch | PS §6 p7 "same seq, same payload"; §8.4. Not defined whether `received_at` (varies per delivery, PS §7.2) or unlisted fields count. Real risk: a genuine duplicate with a different received_at | Decision: compare after dropping received_at? (interpretation) |
| C5 | Gap timer start/restart and what happens on expiry | PS §6.2 p7 (1500 ms, stagger <=100 ms, late copy >= 4 s after give-up), §12. Timer start unspecified | Interpretation per-slot from first higher-seq arrival (audit 9.3) |
| C6 | ref_seq: "earlier event" vs "still in the future" | PS §7.4 p9 vs PS §10.4 p14: **direct conflict**. 7.4 says ref_seq names an earlier event; 10.4 lists "still in the future" as a no-effect case | Interpretation: accept, ACK, no effect |
| C7 | FRAUD verdict on a transfer that was never processed/stale/rejected: payee marked? | PS §10.4: lists those cases only under "no money effect"; the payee clause says "whatever you decided" | Interpretation: only processed transfers mark |
| C8 | LEGIT after FRAUD clears payee? | PS §10.4: "cannot" stated only for freeze (§10.5); not for payee | Interpretation: stays marked |
| C9 | Empty strings, seq 0 / negative, seq != 1 for SESSION_START, SESSION_START repeated | Types only (PS §7.2). Not specified | Interpretation |
| C10 | Events after SESSION_END; stored sessions' lifetime | Not specified | Interpretation |
| C11 | Order of validation checks (UNKNOWN_SESSION vs field errors) | PS §8.4: "Each invalid test event has exactly one problem" so order should not matter | Low risk |
| C12 | Is "account_id always the account of the event's customer" validated? | PS §7.4 p9 states it as a data fact; no error code is assigned | Do not validate |
| C13 | Hosting / restarts / AI tool use | PS §12 "Hosting: your choice"; Guidelines missing | You |

## D. Recommended implementation order
1. **M1-fix** (small): exact error body `{"error":CODE}`; customer/counterparty/beneficiary/merchant/config blocks; all enums; received_at as timestamp; geo/memo strings; UNKNOWN_ACCOUNT (needs config); body-parser errors => JSON; remove 501 by routing to a stub that is clearly non-graded; rewrite tests using Night 0 shapes. Requirements: VAL-01..08, API-04.
2. **M2 ordering + idempotency** (per-session queue, gap timer from config.gap_timeout_ms, STALE_SEQ, replay, PAYLOAD_MISMATCH, 422 stored).
3. **M3 ledger + pipeline** with default-only rules.
4. **M4 rule evaluator**, then **M5 facts/features**, then **M6 compiler** (the highest-risk piece), checked against N0 as regression only.
5. **M7** deploy + load, with a skeleton deployed early.

Items C1, C4 and C5 should be decided before M2/M3; C1 in particular before M4.
