# Night Watch — Fraud Rule Engine

Stateful, deterministic HTTP rule engine for RUET CSE Fest 2K27 Byte City AI Hackathon (Mission 01).

## Endpoints
- `GET /health` -> `200 {"status":"ok"}`
- `POST /decide` -> synchronous event evaluation (`200`, `400`, `409`, `422`)

## Sample API Requests & Responses

### `GET /health`
Response (`200`):
```json
{"status":"ok"}
```

### `POST /decide` — `SESSION_START`
Request:
```json
{
  "session_id": "S-014",
  "seq": 1,
  "type": "SESSION_START",
  "ts": "2026-12-10T22:30:00+06:00",
  "received_at": "2026-12-10T22:30:00+06:00",
  "config": {
    "night_start": "2026-12-10T22:30:00+06:00",
    "night_end": "2026-12-11T04:00:00+06:00",
    "hold_capacity_per_hour": 5,
    "gap_timeout_ms": 1500,
    "accounts": [{ "account_id": "A-113", "customer_id": "C-113", "balance": 80000 }],
    "rules": { "version": "R-1", "default": { "decision": "APPROVE", "reason": "NONE" }, "rules": [] }
  }
}
```
Response (`200`):
```json
{"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}
```

### `POST /decide` — `TRANSFER` (`HOLD`)
Response (`200`):
```json
{
  "decision": "HOLD",
  "reason_codes": ["ACCOUNT_TAKEOVER"],
  "matched_rules": ["R-ATO-03"],
  "actions": [],
  "balance_after": 65000,
  "facts": {
    "f.mins_since_sim_swap": 15,
    "counterparty.is_new": true,
    "f.out_count_10m": 0,
    "f.failed_logins_45m": 2
  },
  "explanation": "HOLD by R-ATO-03 (ACCOUNT_TAKEOVER); balance after 65000."
}
```

### `POST /decide` — Validation / Sequencing Error
Response (`400`, `409`, or `422`):
```json
{"error":"MISSING_FIELD"}
```

## Run & Test

Install dependencies:

```bash
npm install
```

Run all automated tests (`node --test "test/**/*.test.js"`):

```bash
npm test
```

You can also run a single test suite directly, e.g. `node --test test/night0_e2e.test.js`.

Start the server:

```bash
npm start
```

The server runs `node src/server.js` and listens on port 3000 by default.

## Environment Variables

- `PORT`: Server port (default: 3000).
- `LLM_API_KEY`: Optional API key for external English-rule compilation. When unset, the built-in deterministic parser is used.
- `LLM_MODEL` / `LLM_BASE_URL`: Optional model and API endpoint configuration.

The external LLM integration has not been verified against a live provider. The tested configuration uses the deterministic parser.

## Deployment & State Limitations

Deploy **exactly one** always-on Node.js instance.

Recommended configuration:

- Build command: `npm install`
- Start command: `node src/server.js`
- Health check: `/health`
- Port: Use the hosting platform's `PORT` environment variable.
- Instance count: 1
- HTTPS: Required.

**Single-instance & in-memory limitations:** All session state (balances, holds, freezes, ordering queues, and event history) is stored in process memory. Do not use serverless functions, multiple instances/clustering, or auto-sleep/scale-to-zero plans—traffic splitting or restarts will lose active session state.

After deployment, verify:

```bash
curl https://YOUR-BASE-URL/health
```

Expected response:

```json
{"status":"ok"}
```
