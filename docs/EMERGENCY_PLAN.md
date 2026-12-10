# Emergency plan (written 19:30, deadline 22:00 BST, ~2.5 h)

Marks (PS §11): Facts & features 18, Rule engine 14, Concurrency 12, Out-of-order 12, Consequences 12, Ledger 10, Idempotency 9, Validation 7, Isolation 6.
Almost every dimension needs the same spine (session engine + ledger + rules), so order is by dependency, not by marks alone.

| Step | Scope | Dimensions unlocked | Tests |
|---|---|---|---|
| E1 | Session engine: seq ordering, gap timer, STALE_SEQ, replay, PAYLOAD_MISMATCH, ledger, 7-step pipeline, holds, freeze, verdicts, responses | OOO 12, Idempotency 9, Ledger 10, Concurrency 12, Isolation 6, part of Consequences | integration tests, fake compiler |
| E2 | Rule evaluator (ops, all/any/not, priority, stop, combine) + facts + 49 features | Rule engine 14, Facts 18 | unit tests per operator, per feature |
| E3 | English rule compiler (hand-written parser, best effort) | Rule engine, Facts, Consequences | Night 0 texts + paraphrases; on failure => 422 per RL §1.8 |
| E4 | Deploy files (Dockerfile/Procfile/README), full Night 0 replay test | API-01/02/07 | Night 0 replay |

Provisional decisions for open items (NOT official; each isolated so it can be changed):
- C1 several matches: most severe decision wins (DECLINE > HOLD > APPROVE); reasons = distinct non-NONE reasons of matched rules carrying the final decision, else ["NONE"]. (`src/rules/combine.js`)
- C2 no match: decision = default.decision, reason_codes = [default.reason].
- C3 failed SESSION_START: default object from the JSON ruleset, no rules.
- C4 payload equality: parsed JSON of listed fields, ignoring key order and `received_at`.
- C5 gap timer: per missing slot, deadline = earliest arrival of a higher waiting seq + config.gap_timeout_ms (capped 6 s); expired slot is given up.
- C6 future/unknown ref_seq: accepted, ACK, no effect. C7 only processed transfers mark a payee. C8 LEGIT never clears the mark.

Cannot be completed by me before the deadline (needs you): public HTTPS hosting/deploy, GitHub push, explanation video, submission form, reading the Participant Guidelines, 48-hour uptime. A free host that sleeps loses in-memory state.
Rule compiler coverage will be best-effort for unseen wording (the largest risk).
