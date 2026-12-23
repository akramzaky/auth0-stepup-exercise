#!/usr/bin/env node
/**
 * Idempotent Auth0 tenant setup via the Management API (no dependencies; Node 18+).
 *
 *   cp tenant/.env.example tenant/.env   # fill in
 *   npm run setup:tenant
 *
 * What it does (safe to re-run):
 *   1. Universal Login: new experience + Identifier First (prerequisite for passkeys)
 *   2. Two Regular Web Applications (Baseline, Sensitive) with callbacks/logout/web origins
 *   3. Database connection: password AND passkey enabled; both apps enabled on it
 *   4. MFA factors: OTP + WebAuthn (security key, platform) ON; email/SMS/push/Duo OFF
 *      MFA policy: "Never" (no blanket MFA). The Action decides when to challenge.
 *   5. Deploys the step-up-mfa post-login Action and binds it to the Login flow
 *   6. Writes apps/baseline/.env and apps/sensitive/.env with client IDs/secrets
 *
 * Bonus A (native app): also creates a "Native App" client (set INCLUDE_NATIVE=false to skip)
 *   and writes apps/native/.env.
 * Bonus B (external user store): USER_STORE=default | external | external-import
 *   default          users live in Auth0's default store (passkeys work)
 *   external         custom DB connection, import OFF: your store checks every password. Auth0 creates a
 *                    basic user record. No passkeys here (they need import mode in the standard setup)
 *   external-import  custom DB connection, import ON: lazy migration copies the user into Auth0 on
 *                    first login, including a password hash. Allows passkeys. Not run on a real tenant
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
// Test hooks: point at a mock Management API and a scratch output dir (never touches real .env files).
const root = process.env.SETUP_OUTPUT_ROOT || join(here, '..');

// ---- tiny .env loader (avoid a dependency for a setup script) ----------------------
function loadEnv(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}
loadEnv(join(here, '.env'));

const {
  AUTH0_DOMAIN,
  AUTH0_M2M_CLIENT_ID,
  AUTH0_M2M_CLIENT_SECRET,
  AUTH0_MGMT_TOKEN,
  BASELINE_URL = 'http://localhost:3000',
  SENSITIVE_URL = 'http://localhost:3001',
  DB_CONNECTION_NAME = 'Username-Password-Authentication',
  STEP_UP_MAX_AGE_SECONDS = '300',
  INCLUDE_NATIVE = 'true',
  USER_STORE = 'default',
  EXTERNAL_CONNECTION_NAME = 'External-Users',
  USER_STORE_PUBLIC_URL, // public https URL of user-store (Auth0's cloud must reach it)
  USER_STORE_API_KEY,
} = process.env;
const NATIVE_SCHEME = 'stepupdemo';
const NATIVE_ID = 'com.stepupdemo.app';
const EXTERNAL = USER_STORE !== 'default';

const ORIGIN = process.env.AUTH0_API_ORIGIN || `https://${AUTH0_DOMAIN}`;
if (!AUTH0_DOMAIN) die('AUTH0_DOMAIN is required (see tenant/.env.example)');

function die(msg) {
  console.error(`\n✖ ${msg}`);
  process.exit(1);
}
const log = (m) => console.log(`✔ ${m}`);
let incomplete = false; // set when a step only warned, so the last line doesn't claim success

// ---- Management API plumbing -------------------------------------------------------
let token = AUTH0_MGMT_TOKEN;
async function getToken() {
  if (token) return token;
  if (!AUTH0_M2M_CLIENT_ID || !AUTH0_M2M_CLIENT_SECRET) die('Set AUTH0_M2M_CLIENT_ID/SECRET or AUTH0_MGMT_TOKEN');
  const res = await fetch(`${ORIGIN}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'client_credentials',
      client_id: AUTH0_M2M_CLIENT_ID,
      client_secret: AUTH0_M2M_CLIENT_SECRET,
      audience: `https://${AUTH0_DOMAIN}/api/v2/`,
    }),
  });
  if (!res.ok) die(`Token request failed: ${res.status} ${await res.text()}`);
  token = (await res.json()).access_token;
  return token;
}

// Free/trial tenants allow only a few Management API calls per second, and this script makes
// dozens. On 429 (Too Many Requests), wait and try the same call again instead of giving up.
const MAX_RETRIES = 6;
function retryDelayMs(res, attempt) {
  const after = Number(res.headers.get('retry-after') ?? NaN); // seconds to wait
  const reset = Number(res.headers.get('x-ratelimit-reset') ?? NaN); // unix time the limit resets
  const hinted = Number.isFinite(after) ? after * 1000 : Number.isFinite(reset) ? reset * 1000 - Date.now() : 0;
  const backoff = 500 * 2 ** attempt; // 0.5s, 1s, 2s, ... if Auth0 gives no usable hint
  return Math.min(Math.max(hinted, backoff), 30_000);
}

async function api(method, path, body, { allow = [] } = {}) {
  let res;
  for (let attempt = 0; ; attempt++) {
    res = await fetch(`${ORIGIN}/api/v2${path}`, {
      method,
      headers: { authorization: `Bearer ${await getToken()}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status !== 429 || attempt >= MAX_RETRIES) break;
    const ms = retryDelayMs(res, attempt);
    console.log(`… Auth0 rate limit reached, waiting ${(ms / 1000).toFixed(1)}s`);
    await new Promise((r) => setTimeout(r, ms));
  }
  const text = await res.text();
  const data = text ? safeJson(text) : null;
  if (!res.ok && !allow.includes(res.status)) {
    throw new Error(`${method} ${path} -> ${res.status}: ${typeof data === 'string' ? data : JSON.stringify(data)}`);
  }
  return data;
}
const safeJson = (t) => {
  try {
    return JSON.parse(t);
  } catch {
    return t;
  }
};

// ---- 1. Universal Login: new experience + Identifier First -------------------------
async function configurePrompts() {
  await api('PATCH', '/prompts', { universal_login_experience: 'new', identifier_first: true });
  log('Universal Login: new experience, Identifier First enabled');
}

// ---- 2. Applications ---------------------------------------------------------------
async function upsertClient(name, baseUrl) {
  const desired = {
    name,
    app_type: 'regular_web',
    callbacks: [`${baseUrl}/callback`],
    allowed_logout_urls: [baseUrl],
    web_origins: [baseUrl], // not needed by the redirect login used here; allows silent auth checks
    allowed_origins: [baseUrl],
    grant_types: ['authorization_code'],
    oidc_conformant: true,
    jwt_configuration: { alg: 'RS256' }, // clients created by API default to HS256, which the SDKs reject
  };
  const existing = (await api('GET', `/clients?fields=client_id,name&include_fields=true&per_page=100`)).find(
    (c) => c.name === name
  );
  let client;
  if (existing) {
    client = await api('PATCH', `/clients/${existing.client_id}`, desired);
    log(`Updated application "${name}"`);
  } else {
    client = await api('POST', '/clients', desired);
    log(`Created application "${name}"`);
  }
  // The PATCH response omits the secret unless read:client_keys is granted; fetch explicitly.
  const withSecret = await api('GET', `/clients/${client.client_id}?fields=client_id,client_secret&include_fields=true`);
  return { client_id: withSecret.client_id, client_secret: withSecret.client_secret };
}

// ---- 2b. Bonus A: Native application ---------------------------------------------
async function upsertNativeClient() {
  const name = 'Native App';
  const cb = (os) => `${NATIVE_SCHEME}://${AUTH0_DOMAIN}/${os}/${NATIVE_ID}/callback`;
  const desired = {
    name,
    app_type: 'native',
    callbacks: [cb('ios'), cb('android')],
    allowed_logout_urls: [cb('ios'), cb('android')],
    grant_types: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_method: 'none', // public client: PKCE, no secret
    oidc_conformant: true,
    jwt_configuration: { alg: 'RS256' }, // clients created by API default to HS256, which the SDKs reject
  };
  const existing = (await api('GET', `/clients?fields=client_id,name&include_fields=true&per_page=100`)).find((c) => c.name === name);
  const client = existing ? await api('PATCH', `/clients/${existing.client_id}`, desired) : await api('POST', '/clients', desired);
  log(`${existing ? 'Updated' : 'Created'} application "${name}"`);
  return { client_id: client.client_id };
}

// ---- 3. Database connections --------------------------------------------------------
// PATCH replaces `options` as a whole, so we must read the current ones first. Without the
// read:connections_options scope Auth0 silently leaves them out; stop rather than wipe them.
async function getConnection(id) {
  const full = await api('GET', `/connections/${id}`);
  if (!full.options) throw new Error('Auth0 did not return the connection options. Add the scopes read:connections_options and update:connections_options to the M2M app.');
  return full;
}

// Turn a connection on or off for our apps. This has its own endpoint: Auth0 retired the
// `enabled_clients` field on PATCH /connections/{id} in July 2026. Only the apps listed here
// change; any other app on the connection keeps its setting.
async function setConnectionClients(connectionId, clientIds, status) {
  await api('PATCH', `/connections/${connectionId}/clients`, clientIds.map((client_id) => ({ client_id, status })));
}

// Default (Auth0-hosted) store: password + passkey. When USER_STORE != default, the apps are
// *removed* from this connection so the only way in is the external store.
async function configureDefaultConnection(clientIds, active) {
  const list = await api('GET', `/connections?strategy=auth0&name=${encodeURIComponent(DB_CONNECTION_NAME)}`);
  const conn = list?.[0];
  if (!conn) die(`Database connection "${DB_CONNECTION_NAME}" not found`);

  try {
    if (active) {
      const full = await getConnection(conn.id);
      // PATCH on `options` replaces the whole object, so merge into what's there.
      const options = {
        ...full.options,
        requires_username: false, // passkey prerequisite: usernames not required
        authentication_methods: {
          ...(full.options?.authentication_methods || {}),
          password: { enabled: true },
          passkey: { enabled: true },
        },
        passkey_options: {
          ...(full.options?.passkey_options || {}),
          challenge_ui: 'both', // passkey button + browser autofill
          progressive_enrollment_enabled: true, // offer a passkey after a password login
          local_enrollment_enabled: true,
        },
      };
      await api('PATCH', `/connections/${conn.id}`, { options });
    }
    await setConnectionClients(conn.id, clientIds, active);
    log(active ? `Connection "${DB_CONNECTION_NAME}": password + passkey enabled, apps enabled` : `Connection "${DB_CONNECTION_NAME}": apps disabled (external store in use)`);
  } catch (e) {
    incomplete = true;
    console.warn(`! Could not update connection automatically:\n  ${e.message}`);
    console.warn(
      '  Do it by hand: Dashboard > Authentication > Database > ' +
        `${DB_CONNECTION_NAME} > Authentication Methods (Passkey on, Password on) and Applications (toggle the apps).`
    );
  }
}

// Stop before changing anything if the external store settings are wrong. Otherwise the apps
// would already be off the default connection, and nobody could sign in.
function checkExternalSettings() {
  if (!['external', 'external-import'].includes(USER_STORE)) die('USER_STORE must be default, external or external-import');
  if (!USER_STORE_PUBLIC_URL || !USER_STORE_API_KEY) die('USER_STORE_PUBLIC_URL and USER_STORE_API_KEY are required when USER_STORE != default');
  if (!USER_STORE_PUBLIC_URL.startsWith('https://')) die('USER_STORE_PUBLIC_URL must be https:// (Auth0 scripts run in the cloud; use a tunnel for local dev)');
}

// Back to the default store: take the apps off the external connection if one was created,
// so only one user store is ever active.
async function disableExternalConnection(clientIds) {
  const existing = (await api('GET', `/connections?strategy=auth0&name=${encodeURIComponent(EXTERNAL_CONNECTION_NAME)}`))?.[0];
  if (!existing) return;
  await setConnectionClients(existing.id, clientIds, false);
  log(`Connection "${EXTERNAL_CONNECTION_NAME}": apps disabled (default store in use)`);
}

// Bonus B: custom database connection backed by user-store/ (see tenant/custom-db/*.js).
async function configureExternalConnection(clientIds, importMode) {
  const read = (f) => readFileSync(join(here, 'custom-db', f), 'utf8');
  const customScripts = { login: read('login.js'), get_user: read('get_user.js') };
  if (!importMode) {
    // Import OFF: Auth0 delegates every operation to the store, so all scripts are required.
    Object.assign(customScripts, {
      create: read('create.js'),
      verify: read('verify.js'),
      change_password: read('change_password.js'),
      delete: read('delete.js'),
    });
  }
  const options = {
    enabledDatabaseCustomization: true,
    import_mode: importMode,
    requires_username: false,
    customScripts,
    configuration: { USER_STORE_URL: USER_STORE_PUBLIC_URL.replace(/\/$/, ''), USER_STORE_API_KEY },
    // Passkeys need import mode (Auth0 docs: disable custom DB, or enable user import).
    authentication_methods: { password: { enabled: true }, passkey: { enabled: importMode } },
    ...(importMode ? { passkey_options: { challenge_ui: 'both', progressive_enrollment_enabled: true, local_enrollment_enabled: true } } : {}),
  };
  const existing = (await api('GET', `/connections?strategy=auth0&name=${encodeURIComponent(EXTERNAL_CONNECTION_NAME)}`))?.[0];
  if (existing) {
    const full = await getConnection(existing.id);
    await api('PATCH', `/connections/${existing.id}`, {
      options: { ...full.options, ...options },
    });
    await setConnectionClients(existing.id, clientIds, true);
    log(`Updated custom DB connection "${EXTERNAL_CONNECTION_NAME}" (import ${importMode ? 'ON' : 'OFF'})`);
  } else {
    const created = await api('POST', '/connections', { name: EXTERNAL_CONNECTION_NAME, strategy: 'auth0', options });
    await setConnectionClients(created.id, clientIds, true);
    log(`Created custom DB connection "${EXTERNAL_CONNECTION_NAME}" (import ${importMode ? 'ON' : 'OFF'})`);
  }
}

// ---- 4. MFA factors + policy -------------------------------------------------------
async function configureMfa() {
  const factors = {
    otp: true,
    'webauthn-roaming': true,
    'webauthn-platform': true,
    email: false, // explicitly excluded by the exercise
    sms: false, // needs a provider; not needed for the demo
    'push-notification': false,
    duo: false,
  };
  for (const [name, enabled] of Object.entries(factors)) {
    try {
      await api('PUT', `/guardian/factors/${name}`, { enabled });
    } catch (e) {
      console.warn(`! factor ${name}: ${e.message}`);
    }
  }
  // Empty policy list = MFA "Never" at tenant level. The Action triggers MFA only on step-up.
  await api('PUT', '/guardian/policies', []);
  log('MFA: OTP + WebAuthn on; email/SMS/push/Duo off; tenant policy = Never (Action-driven)');
}

// ---- 5. Action ---------------------------------------------------------------------
async function deployAction() {
  const name = 'step-up-mfa';
  const code = readFileSync(join(here, 'step-up-mfa.action.js'), 'utf8');
  const secrets = [{ name: 'STEP_UP_MAX_AGE_SECONDS', value: String(STEP_UP_MAX_AGE_SECONDS) }];

  const found = await api('GET', `/actions/actions?actionName=${name}&per_page=50`);
  let action = (found?.actions || []).find((a) => a.name === name);
  if (action) {
    action = await api('PATCH', `/actions/actions/${action.id}`, { code, secrets });
    log(`Updated Action "${name}"`);
  } else {
    action = await api('POST', '/actions/actions', {
      name,
      supported_triggers: [{ id: 'post-login', version: 'v3' }],
      code,
      secrets,
    });
    log(`Created Action "${name}"`);
  }

  // Wait for the build to finish, then deploy.
  for (let i = 0; i < 30; i++) {
    const a = await api('GET', `/actions/actions/${action.id}`);
    if (a.status === 'built') break;
    if (a.status === 'failed') die(`Action build failed: ${JSON.stringify(a)}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  await api('POST', `/actions/actions/${action.id}/deploy`);
  log(`Deployed Action "${name}"`);

  // Bind to the Login flow, keeping any bindings that already exist.
  const current = (await api('GET', '/actions/triggers/post-login/bindings'))?.bindings || [];
  const already = current.some((b) => b.action?.id === action.id || b.ref?.value === action.id);
  if (!already) {
    const bindings = [
      ...current.map((b) => ({ ref: { type: 'action_id', value: b.action?.id ?? b.ref?.value }, display_name: b.display_name })),
      { ref: { type: 'action_id', value: action.id }, display_name: name },
    ];
    await api('PATCH', '/actions/triggers/post-login/bindings', { bindings });
    log('Bound Action to the Login (post-login) flow');
  } else {
    log('Action already bound to the Login flow');
  }
}

// ---- 6. App .env files -------------------------------------------------------------
function writeAppEnv(dir, { client_id, client_secret }, baseUrl, otherUrl, port, extra = '') {
  const file = join(root, 'apps', dir, '.env');
  const secret = existsSync(file)
    ? (readFileSync(file, 'utf8').match(/^SESSION_SECRET=(.+)$/m) || [])[1]
    : null;
  writeFileSync(
    file,
    [
      `AUTH0_ISSUER_BASE_URL=https://${AUTH0_DOMAIN}`,
      `AUTH0_CLIENT_ID=${client_id}`,
      `AUTH0_CLIENT_SECRET=${client_secret}`,
      `SESSION_SECRET=${secret || randomBytes(32).toString('hex')}`,
      `BASE_URL=${baseUrl}`,
      `OTHER_APP_URL=${otherUrl}`,
      `PORT=${port}`,
      extra,
    ]
      .filter(Boolean)
      .join('\n') + '\n'
  );
  log(`Wrote apps/${dir}/.env`);
}

// ---- main --------------------------------------------------------------------------
try {
  if (EXTERNAL) checkExternalSettings();
  await configurePrompts();
  const baseline = await upsertClient('Baseline App', BASELINE_URL);
  const sensitive = await upsertClient('Sensitive App', SENSITIVE_URL);
  const native = INCLUDE_NATIVE === 'true' ? await upsertNativeClient() : null;
  const clientIds = [baseline.client_id, sensitive.client_id, ...(native ? [native.client_id] : [])];

  if (EXTERNAL) {
    // External first: if this fails, the apps still have the default connection to sign in with.
    await configureExternalConnection(clientIds, USER_STORE === 'external-import');
    await configureDefaultConnection(clientIds, false);
  } else {
    await configureDefaultConnection(clientIds, true);
    await disableExternalConnection(clientIds);
  }

  await configureMfa();
  await deployAction();
  writeAppEnv('baseline', baseline, BASELINE_URL, SENSITIVE_URL, new URL(BASELINE_URL).port || 3000);
  writeAppEnv(
    'sensitive',
    sensitive,
    SENSITIVE_URL,
    BASELINE_URL,
    new URL(SENSITIVE_URL).port || 3001,
    `STEP_UP_MAX_AGE_SECONDS=${STEP_UP_MAX_AGE_SECONDS}`
  );
  if (native) {
    writeFileSync(
      join(root, 'apps', 'native', '.env'),
      [
        `EXPO_PUBLIC_AUTH0_DOMAIN=${AUTH0_DOMAIN}`,
        `EXPO_PUBLIC_AUTH0_CLIENT_ID=${native.client_id}`,
        `EXPO_PUBLIC_STEP_UP_MAX_AGE_SECONDS=${STEP_UP_MAX_AGE_SECONDS}`,
      ].join('\n') + '\n'
    );
    log('Wrote apps/native/.env');
  }
  console.log(`\nUser store mode: ${USER_STORE}`);
  if (incomplete) die('Finished, but one step above (marked !) did not work. Fix it and run this again.');
  console.log('Done. Start the apps:\n  npm run baseline\n  npm run sensitive\n  (native) cd apps/native && npm install && npx expo run:ios   # or run:android\n');
} catch (e) {
  die(e.message);
}
