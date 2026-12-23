// Runs tenant/setup.mjs end-to-end against an in-memory mock of the Auth0 Management API.
// This validates OUR script's logic and request sequencing (idempotency, merging, ordering).
// It cannot validate Auth0's real schema; that needs a live tenant.
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

function mockAuth0() {
  const calls = [];
  const db = {
    clients: [],
    conns: [{ id: 'con_default', name: 'Username-Password-Authentication', strategy: 'auth0', enabled_clients: ['pre_existing'], options: { brute_force_protection: true } }],
    actions: [], bindings: [{ display_name: 'other-action', action: { id: 'act_other' } }], factors: {}, policies: null, prompts: null,
  };
  let n = 0;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { calls.push(`${req.method} ${req.path}`); next(); });
  // Set db.rateLimit = { path, times } to answer 429 that many times for one path.
  app.use((req, res, next) => {
    if (db.rateLimit?.path === req.path && db.rateLimit.times-- > 0) return res.status(429).json({ statusCode: 429, errorCode: 'too_many_requests' });
    next();
  });
  app.post('/oauth/token', (_q, r) => r.json({ access_token: 'tok' }));
  app.patch('/api/v2/prompts', (q, r) => { db.prompts = q.body; r.json(q.body); });
  app.get('/api/v2/clients', (_q, r) => r.json(db.clients));
  app.post('/api/v2/clients', (q, r) => { const c = { client_id: `cid_${++n}`, client_secret: `sec_${n}`, ...q.body }; db.clients.push(c); r.json(c); });
  app.get('/api/v2/clients/:id', (q, r) => r.json(db.clients.find((c) => c.client_id === q.params.id)));
  app.patch('/api/v2/clients/:id', (q, r) => { const c = db.clients.find((x) => x.client_id === q.params.id); Object.assign(c, q.body); r.json(c); });
  app.get('/api/v2/connections', (q, r) => r.json(db.conns.filter((c) => c.name === q.query.name)));
  app.get('/api/v2/connections/:id', (q, r) => {
    const { options, ...rest } = db.conns.find((c) => c.id === q.params.id);
    r.json(db.hideOptions ? rest : { ...rest, options }); // Auth0 omits options without the scope
  });
  app.patch('/api/v2/connections/:id/clients', (q, r) => {
    const c = db.conns.find((x) => x.id === q.params.id);
    const ids = new Set(c.enabled_clients || []);
    for (const { client_id, status } of q.body) status ? ids.add(client_id) : ids.delete(client_id);
    c.enabled_clients = [...ids]; r.status(204).end();
  });
  app.patch('/api/v2/connections/:id', (q, r) => {
    // Real Auth0 rejects this retired field; the mock must too.
    if ('enabled_clients' in q.body) return r.status(400).json({ errorCode: 'invalid_body', message: 'Additional properties not allowed: enabled_clients' });
    const c = db.conns.find((x) => x.id === q.params.id); Object.assign(c, q.body); r.json(c); });
  app.post('/api/v2/connections', (q, r) => {
    if (db.denyCreateConnection) return r.status(403).json({ errorCode: 'insufficient_scope', message: 'Insufficient scope, expected any of: create:connections' });
    const c = { id: `con_${++n}`, ...q.body }; db.conns.push(c); r.json(c); });
  app.put('/api/v2/guardian/factors/:name', (q, r) => { db.factors[q.params.name] = q.body.enabled; r.json(q.body); });
  app.put('/api/v2/guardian/policies', (q, r) => { db.policies = q.body; r.json(q.body); });
  app.get('/api/v2/actions/actions', (q, r) => r.json({ actions: db.actions.filter((a) => a.name === q.query.actionName) }));
  app.post('/api/v2/actions/actions', (q, r) => { const a = { id: `act_${++n}`, status: 'built', ...q.body }; db.actions.push(a); r.json(a); });
  app.get('/api/v2/actions/actions/:id', (q, r) => r.json(db.actions.find((a) => a.id === q.params.id)));
  app.patch('/api/v2/actions/actions/:id', (q, r) => { const a = db.actions.find((x) => x.id === q.params.id); Object.assign(a, q.body); r.json(a); });
  app.post('/api/v2/actions/actions/:id/deploy', (q, r) => { db.actions.find((a) => a.id === q.params.id).deployed = true; r.json({}); });
  app.get('/api/v2/actions/triggers/post-login/bindings', (_q, r) => r.json({ bindings: db.bindings }));
  app.patch('/api/v2/actions/triggers/post-login/bindings', (q, r) => {
    db.bindings = q.body.bindings.map((b) => ({ display_name: b.display_name, action: { id: b.ref.value } })); r.json({});
  });
  return { app, db, calls };
}

function runSetup(origin, extraEnv = {}) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-'));
  for (const d of ['baseline', 'sensitive', 'native']) fs.mkdirSync(path.join(out, 'apps', d), { recursive: true });
  // Must be async: the mock API lives in this process, so a blocking spawn would deadlock.
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(__dirname, '../tenant/setup.mjs')], {
      env: {
        PATH: process.env.PATH, AUTH0_DOMAIN: 'mock.auth0.test', AUTH0_MGMT_TOKEN: 'tok', AUTH0_API_ORIGIN: origin, SETUP_OUTPUT_ROOT: out,
        // Set explicitly so a developer's own tenant/.env can't change the results.
        BASELINE_URL: 'http://localhost:3000', SENSITIVE_URL: 'http://localhost:3001',
        DB_CONNECTION_NAME: 'Username-Password-Authentication',
        STEP_UP_MAX_AGE_SECONDS: '300', USER_STORE: 'default', INCLUDE_NATIVE: 'true',
        ...extraEnv,
      },
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (status) => resolve({ status, stdout, stderr, out }));
  });
}

async function withMock(fn) {
  const m = mockAuth0();
  const server = await new Promise((res) => { const s = m.app.listen(0, () => res(s)); });
  try { return await fn(m, `http://127.0.0.1:${server.address().port}`); } finally { server.close(); }
}

test('default mode: configures everything, preserves other bindings, writes env files', async () => {
  await withMock(async (m, origin) => {
    const r = await runSetup(origin);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.deepEqual(m.db.prompts, { universal_login_experience: 'new', identifier_first: true });
    assert.equal(m.db.clients.length, 3, 'baseline, sensitive, native');
    assert.ok(m.db.clients.every((c) => c.jwt_configuration?.alg === 'RS256'), 'ID tokens signed with RS256');
    const conn = m.db.conns[0];
    assert.equal(conn.options.authentication_methods.passkey.enabled, true);
    assert.equal(conn.options.authentication_methods.password.enabled, true);
    assert.equal(conn.options.brute_force_protection, true, 'existing options preserved (merge, not replace)');
    assert.ok(conn.enabled_clients.includes('pre_existing') && conn.enabled_clients.length === 4);
    assert.equal(m.db.factors.email, false);
    assert.equal(m.db.factors.otp, true);
    assert.equal(m.db.factors['webauthn-roaming'], true);
    assert.deepEqual(m.db.policies, []);
    assert.equal(m.db.actions[0].deployed, true);
    assert.deepEqual(m.db.bindings.map((b) => b.display_name), ['other-action', 'step-up-mfa']);
    const env = fs.readFileSync(path.join(r.out, 'apps/sensitive/.env'), 'utf8');
    assert.match(env, /AUTH0_CLIENT_SECRET=sec_/);
    assert.match(env, /STEP_UP_MAX_AGE_SECONDS=300/);
    assert.match(fs.readFileSync(path.join(r.out, 'apps/native/.env'), 'utf8'), /EXPO_PUBLIC_AUTH0_CLIENT_ID=cid_/);
  });
});

test('idempotent: second run creates nothing new and does not duplicate the binding', async () => {
  await withMock(async (m, origin) => {
    const a = await runSetup(origin); assert.equal(a.status, 0, a.stderr);
    const b = await runSetup(origin); assert.equal(b.status, 0, b.stderr);
    assert.equal(m.db.clients.length, 3);
    assert.equal(m.db.actions.length, 1);
    assert.equal(m.db.bindings.filter((x) => x.display_name === 'step-up-mfa').length, 1);
  });
});

test('external mode: custom DB (import OFF, all 6 scripts, no passkey); apps removed from default connection', async () => {
  await withMock(async (m, origin) => {
    const r = await runSetup(origin, { USER_STORE: 'external', USER_STORE_PUBLIC_URL: 'https://store.example.com/', USER_STORE_API_KEY: 'k'.repeat(40) });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const ext = m.db.conns.find((c) => c.name === 'External-Users');
    assert.equal(ext.options.import_mode, false);
    assert.deepEqual(Object.keys(ext.options.customScripts).sort(), ['change_password', 'create', 'delete', 'get_user', 'login', 'verify']);
    assert.equal(ext.options.authentication_methods.passkey.enabled, false);
    assert.equal(ext.options.configuration.USER_STORE_URL, 'https://store.example.com');
    assert.equal(ext.enabled_clients.length, 3);
    assert.deepEqual(m.db.conns[0].enabled_clients, ['pre_existing'], 'apps removed from default store');
  });
});

test('external-import mode: only login+get_user scripts, import ON, passkey ON', async () => {
  await withMock(async (m, origin) => {
    const r = await runSetup(origin, { USER_STORE: 'external-import', USER_STORE_PUBLIC_URL: 'https://store.example.com', USER_STORE_API_KEY: 'k'.repeat(40) });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const ext = m.db.conns.find((c) => c.name === 'External-Users');
    assert.equal(ext.options.import_mode, true);
    assert.deepEqual(Object.keys(ext.options.customScripts).sort(), ['get_user', 'login']);
    assert.equal(ext.options.authentication_methods.passkey.enabled, true);
  });
});

test('switching back to default: apps leave the external connection and return to the default one', async () => {
  await withMock(async (m, origin) => {
    const a = await runSetup(origin, { USER_STORE: 'external', USER_STORE_PUBLIC_URL: 'https://store.example.com', USER_STORE_API_KEY: 'k'.repeat(40) });
    assert.equal(a.status, 0, a.stderr + a.stdout);
    const b = await runSetup(origin);
    assert.equal(b.status, 0, b.stderr + b.stdout);
    assert.deepEqual(m.db.conns.find((c) => c.name === 'External-Users').enabled_clients, []);
    assert.equal(m.db.conns[0].enabled_clients.length, 4);
  });
});

test('external connection cannot be created: apps keep the default connection', async () => {
  await withMock(async (m, origin) => {
    const a = await runSetup(origin); assert.equal(a.status, 0, a.stderr);
    m.db.denyCreateConnection = true;
    const b = await runSetup(origin, { USER_STORE: 'external', USER_STORE_PUBLIC_URL: 'https://store.example.com', USER_STORE_API_KEY: 'k'.repeat(40) });
    assert.notEqual(b.status, 0);
    assert.match(b.stderr, /create:connections/);
    assert.equal(m.db.conns[0].enabled_clients.length, 4);
  });
});

test('external mode without a store URL changes nothing', async () => {
  await withMock(async (m, origin) => {
    const r = await runSetup(origin, { USER_STORE: 'external', USER_STORE_PUBLIC_URL: '', USER_STORE_API_KEY: 'k'.repeat(40) });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /USER_STORE_PUBLIC_URL/);
    assert.deepEqual(m.calls, []);
  });
});

test('external mode refuses a non-https store URL', async () => {
  await withMock(async (_m, origin) => {
    const r = await runSetup(origin, { USER_STORE: 'external', USER_STORE_PUBLIC_URL: 'http://localhost:4000', USER_STORE_API_KEY: 'k'.repeat(40) });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /https/);
  });
});

test('rate limited (429): waits, retries the same call and finishes', async () => {
  await withMock(async (m, origin) => {
    m.db.rateLimit = { path: '/api/v2/connections/con_default', times: 2 };
    const r = await runSetup(origin);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(r.stdout.match(/rate limit reached/g).length, 2);
    assert.equal(m.db.conns[0].options.authentication_methods.passkey.enabled, true);
    assert.equal(m.db.actions[0].deployed, true);
  });
});

test('missing connections_options scope: leaves existing options alone and reports failure', async () => {
  await withMock(async (m, origin) => {
    m.db.hideOptions = true;
    const r = await runSetup(origin);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /read:connections_options/);
    assert.deepEqual(m.db.conns[0].options, { brute_force_protection: true });
  });
});
