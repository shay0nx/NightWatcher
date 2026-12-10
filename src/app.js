'use strict';
const express = require('express');
const { ApiError, errorBody } = require('./errors');
const { SessionRegistry } = require('./session/registry');
const { validateEvent } = require('./validation/event');

const ACK = () => ({ decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] });

function createApp({ registry = new SessionRegistry(), logger = console } = {}) {
  const app = express();
  app.disable('x-powered-by');

  app.get('/health', (req, res) => res.status(200).json({ status: 'ok' }));

  // Read the raw body ourselves so malformed JSON maps to our exact error code (VAL-01).
  app.post('/decide', express.text({ type: () => true, limit: '1mb' }), (req, res, next) => {
    try {
      let body;
      try { body = JSON.parse(typeof req.body === 'string' ? req.body : ''); } catch { throw new ApiError('MALFORMED_JSON', 'body is not valid JSON'); }
      const event = validateEvent(body);

      if (event.type === 'SESSION_START') {
        // M1 stub: ordering/idempotency arrive in milestone 2.
        if (!registry.has(event.session_id)) registry.create(event.session_id, event.config);
        return res.status(200).json(ACK());
      }
      if (!registry.has(event.session_id)) throw new ApiError('UNKNOWN_SESSION', 'no SESSION_START for this session');
      // Not yet implemented event processing (later milestones).
      return res.status(501).json({ error: 'NOT_IMPLEMENTED', message: 'pending milestone' });
    } catch (e) { next(e); }
  });

  // VAL / API-04: always JSON, never an HTML error page.
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (err instanceof ApiError) return res.status(err.status).json(errorBody(err));
    if (err && err.type === 'entity.too.large') return res.status(400).json(errorBody(new ApiError('MALFORMED_JSON', 'body too large')));
    logger.error('unexpected error', err && err.stack);
    return res.status(500).json({ error: 'INTERNAL', message: 'internal error' });
  });
  app.use((req, res) => res.status(404).json({ error: 'NOT_FOUND', message: 'not found' }));
  return app;
}

module.exports = { createApp };
