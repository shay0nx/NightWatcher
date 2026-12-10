'use strict';
const express = require('express');
const { ApiError, errorBody } = require('./errors');
const { SessionRegistry } = require('./session/registry');
const { validateEvent } = require('./validation/event');
const { MONEY_IN, MONEY_OUT } = require('./config/constants');
const { compileRuleset } = require('./rules/compiler');

// PS §8.4 UNKNOWN_ACCOUNT: a money event's account_id, or the counterparty of an INTERNAL transfer,
// must be in config.accounts.
function checkAccounts(session, event) {
  if (!MONEY_IN.includes(event.type) && !MONEY_OUT.includes(event.type)) return;
  if (!session.accountIds.has(event.account_id)) throw new ApiError('UNKNOWN_ACCOUNT', 'account_id not in config.accounts');
  if (event.type === 'TRANSFER' && event.rail === 'INTERNAL' && !session.accountIds.has(event.counterparty.account_id)) {
    throw new ApiError('UNKNOWN_ACCOUNT', 'counterparty.account_id not in config.accounts');
  }
}

function createApp({ compiler = compileRuleset, logger = console, now, registry = new SessionRegistry({ compiler, logger, now }) } = {}) {
  const app = express();
  app.disable('x-powered-by');

  app.get('/health', (req, res) => res.status(200).json({ status: 'ok' }));

  // Read the raw body ourselves so malformed JSON maps to our exact error code (VAL-01).
  app.post('/decide', express.text({ type: () => true, limit: '1mb' }), async (req, res, next) => {
    try {
      let body;
      try { body = JSON.parse(typeof req.body === 'string' ? req.body : ''); } catch { throw new ApiError('MALFORMED_JSON', 'body is not valid JSON'); }
      const event = validateEvent(body);

      let session = registry.get(event.session_id);
      if (!session && event.type === 'SESSION_START') session = registry.create(event.session_id, event.config);
      if (!session) throw new ApiError('UNKNOWN_SESSION', 'no SESSION_START for this session');
      checkAccounts(session, event);
      const result = await session.submit(event, body);
      return res.status(result.status).json(result.body);
    } catch (e) { next(e); }
  });

  // VAL / API-04: always JSON, never an HTML error page.
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (err instanceof ApiError) return res.status(err.status).json(errorBody(err));
    // Body-reading failures (too large, unsupported charset/encoding, aborted): the body is unusable.
    if (err && err.status >= 400 && err.status < 500) return res.status(400).json(errorBody(new ApiError('MALFORMED_JSON', err.type)));
    logger.error('unexpected error', err && err.stack);
    return res.status(500).json({ error: 'INTERNAL' });
  });
  app.use((req, res) => res.status(404).json({ error: 'NOT_FOUND' }));
  return app;
}

module.exports = { createApp };
