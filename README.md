# Night Watch — Fraud Rule Engine

Stateful, deterministic HTTP rule engine for RUET CSE Fest 2K27 Byte City AI Hackathon (Mission 01).

## Endpoints
- `GET /health` -> `200 {"status":"ok"}`
- `POST /decide` -> synchronous event evaluation (`200`, `400`, `409`, `422`)

## Run & Test

Install dependencies:

```bash
npm install
```

Run automated tests:

```bash
npm test
```

Start the server:

```bash
node src/server.js
```

The server listens on port 3000 by default.

## Environment Variables

- `PORT`: Server port (default: 3000).
- `LLM_API_KEY`: Optional API key for external English-rule compilation. When unset, the built-in deterministic parser is used.
- `LLM_MODEL` / `LLM_BASE_URL`: Optional model and API endpoint configuration.

The external LLM integration has not been verified against a live provider. The tested configuration uses the deterministic parser.

## Deployment

Deploy exactly one always-on Node.js instance.

Recommended configuration:

- Build command: `npm install`
- Start command: `node src/server.js`
- Health check: `/health`
- Port: Use the hosting platform's `PORT` environment variable.
- Instance count: 1
- HTTPS: Required.

Do not use serverless deployment, multiple instances, or automatic scale-to-zero because session state is stored in memory.

After deployment, verify:

```bash
curl https://YOUR-BASE-URL/health
```

Expected response:

```json
{"status":"ok"}
```

**Important:** Restarting the server clears in-memory session state. Keep the service running throughout the evaluation window.
