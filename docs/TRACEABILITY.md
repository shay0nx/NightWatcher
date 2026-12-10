# Traceability Matrix (implementation status)

Source of requirements: Claude's audit only. The official PS/RL/Night 0/Guidelines are NOT in the workspace, so
nothing here is verified against official text. "Done" = implemented AND passing automated test.
Run tests: `npm test`  (note: tests bind a local port).

Legend: Done | Partial | Not started | Blocked (needs official doc)

## Milestone 1: foundation, API contract, session registry, validation (this commit)

| ID | Status | Implementation | Test | Notes |
|---|---|---|---|---|
| API-02 | Done (local) | src/app.js | foundation.test: health | Cold-start <=90 s not measured on host |
| API-03 | Partial | src/app.js | foundation.test | All types validated; only SESSION_START processed, others return a temporary 501 |
| API-04 | Partial | errors middleware, 404 | foundation.test | Temporary 501/INTERNAL/NOT_FOUND are not documented codes |
| VAL-01 | Done | app.js | VAL-01 test | |
| VAL-02 | Done (top-level) | validation/event.js | VAL-02 tests | Nested block fields not checked (Blocked: shapes unknown) |
| VAL-03 | Partial | validation/event.js | VAL-03 tests | Enum checks for rail, entry_mode, segment, age_band Blocked: values unknown |
| VAL-04 | Done | validation/event.js | VAL-04 | |
| VAL-05 | Done | app.js | VAL-05 | |
| VAL-06 | Not started | | | needs config.accounts parsing + ledger |
| VAL-07 | Partial | validate-before-state | VAL-07 (session start) | Seq-slot part needs M2 |
| VAL-08 | Done (ts) | validation/time.js | VAL-03 tests | received_at checked as non-empty string only (format unconfirmed) |
| SEQ-01 | Partial | session/registry.js | SEQ-01 | Registry isolation only; full per-session state later |
| SEQ-02 | Partial | registry nextSeq=2 | none | |
| RES-01 | Partial | ACK() for SESSION_START | SESSION_START ack test | Other non-money types in later milestones |
| U-08 | Done | validate strips unlisted fields | none direct | add test in M2 |

Assumptions encoded (all pending official confirmation, see src/config/constants.js PENDING_OFFICIAL_VALUES):
error body shape `{error, message}` (src/errors.js errorBody); `received_at` only non-empty string; ids must be non-empty strings.

## Not started (no code yet)

API-01, API-05..08, SEQ-03..08, LED-01..13, RES-02..05, RUL-01..12, FCT-01..09, SUB-01..05.
Planned order: M2 ordering/idempotency/gap queue, M3 ledger+pipeline, M4 rule evaluator, M5 facts+49 features, M6 compiler, M7 deploy/load.
Blocked on official documents: RUL-09..11 (compiler), FCT-09 (exact feature definitions), nested validation, exact response/error shapes.
