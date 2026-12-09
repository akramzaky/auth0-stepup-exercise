// Tiny user-store API called by Auth0 Custom Database scripts. Not a general IdP:
// it only answers "does this user exist / do these credentials match".
// Auth0 scripts run in Auth0's cloud, so this must be reachable over public HTTPS
// (tunnel for the demo; see docs/BUILD_GUIDE.md).
const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const crypto = require('node:crypto');
const express = require('express');
const { openStore } = require('./store');

function createApp({ store, apiKey }) {
  if (!apiKey || apiKey.length < 24) throw new Error('USER_STORE_API_KEY must be set (>= 24 chars)');
  const app = express();
  app.use(express.json({ limit: '10kb' }));

  app.get('/healthz', (_req, res) => res.json({ ok: true }));

  // Shared-secret auth. Production: mTLS / signed requests + allowlist Auth0 egress IPs.
  app.use((req, res, next) => {
    const given = Buffer.from((req.get('authorization') || '').replace(/^Bearer /, ''));
    const want = Buffer.from(apiKey);
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return res.status(401).json({ error: 'unauthorized' });
    next();
  });

  const need = (res, ...vals) => (vals.every((v) => typeof v === 'string' && v.length) ? true : (res.status(400).json({ error: 'bad_request' }), false));

  app.get('/users', (req, res) => {
    if (!need(res, req.query.email)) return;
    const u = store.findByEmail(req.query.email);
    u ? res.json(u) : res.status(404).json({ error: 'not_found' });
  });
  app.post('/users', (req, res) => {
    const { email, password, name } = req.body || {};
    if (!need(res, email, password)) return;
    if (store.findByEmail(email)) return res.status(409).json({ error: 'exists' });
    res.status(201).json(store.create({ email, password, name }));
  });
  app.post('/users/authenticate', (req, res) => {
    const { email, password } = req.body || {};
    if (!need(res, email, password)) return;
    const u = store.authenticate(email, password);
    u ? res.json(u) : res.status(401).json({ error: 'invalid_credentials' });
  });
  app.post('/users/change-password', (req, res) => {
    const { email, password } = req.body || {};
    if (!need(res, email, password)) return;
    store.changePassword(email, password) ? res.json({ ok: true }) : res.status(404).json({ error: 'not_found' });
  });
  app.post('/users/verify-email', (req, res) => {
    if (!need(res, req.body?.email)) return;
    store.verifyEmail(req.body.email) ? res.json({ ok: true }) : res.status(404).json({ error: 'not_found' });
  });
  app.delete('/users/:id', (req, res) => (store.remove(req.params.id) ? res.json({ ok: true }) : res.status(404).json({ error: 'not_found' })));
  return app;
}

module.exports = { createApp };

if (require.main === module) {
  const store = openStore(process.env.USER_STORE_DB || path.join(__dirname, 'users.db'));
  const port = process.env.USER_STORE_PORT || 4000;
  createApp({ store, apiKey: process.env.USER_STORE_API_KEY }).listen(port, () => console.log(`User store on :${port}`));
}
