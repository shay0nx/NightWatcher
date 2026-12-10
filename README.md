# Night Watch — Fraud Rule Engine

Stateful, deterministic HTTP rule engine for RUET CSE Fest 2K27 Byte City AI Hackathon (Mission 01).

## Endpoints
- `GET /health` -> `200 {"status":"ok"}`
- `POST /decide` -> synchronous event evaluation (`200`, `400`, `409`, `422`)

## Run & Test
```bash
npm install
npm test
npm start
```
Environment variables:
- `PORT` (default `3000`)
- `LLM_API_KEY` (optional): if set, rule texts are compiled via LLM (4 s timeout, cached by rule text, `422 COMPILATION_FAILED` on error). If unset, uses the built-in deterministic English parser.
- `LLM_MODEL` / `LLM_BASE_URL` (optional overrides for OpenAI-compatible or Gemini endpoints).

## Deploy (Single Always-On Instance — Do Not Use Cluster/Serverless/Sleeping Free Tiers)
Because session state is held in memory, run **exactly one** Node.js process on an always-on host:
1. **Render (Starter paid instance, $7/mo, no spin-down)** or **Railway / Fly.io (1 machine, min_machines_running=1)** or **VPS (Ubuntu + systemd/pm2, behind Caddy/Nginx HTTPS)**:
   - Build command: `npm install`
   - Start command: `node src/server.js`
   - Health check path: `/health`
   - Instances: `1` (never scale horizontally)
2. Verify after deploy:
   - `curl https://<your-base-url>/health` -> `{"status":"ok"}`
