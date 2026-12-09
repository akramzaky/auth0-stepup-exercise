// Unit tests for the step-up Action decision logic (no Auth0 needed). Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const { onExecutePostLogin } = require('../tenant/step-up-mfa.action.js');

const ACR = 'http://schemas.openid.net/pape/policies/2007/06/multi-factor';
const CLAIM = 'https://stepup-demo.example/last_mfa_at';

function run({ acr = [], methods = [], maxAge = '300' }) {
  const calls = { mfa: null, claims: {} };
  const event = {
    secrets: { STEP_UP_MAX_AGE_SECONDS: maxAge },
    transaction: { acr_values: acr },
    authentication: { methods },
  };
  const api = {
    multifactor: { enable: (...a) => (calls.mfa = a) },
    idToken: { setCustomClaim: (k, v) => (calls.claims[k] = v) },
  };
  return onExecutePostLogin(event, api).then(() => calls);
}
const ago = (s) => new Date(Date.now() - s * 1000).toISOString();

test('normal login (no acr_values): no challenge, even with no MFA', async () => {
  const c = await run({});
  assert.equal(c.mfa, null);
});
test('step-up requested, no MFA yet: challenge with any factor, no remember-browser', async () => {
  const c = await run({ acr: [ACR], methods: [{ name: 'pwd', timestamp: ago(5) }] });
  assert.deepEqual(c.mfa, ['any', { allowRememberBrowser: false }]);
  assert.ok(Math.abs(c.claims[CLAIM] - Math.floor(Date.now() / 1000)) <= 2);
});
test('step-up requested, MFA 60s ago: still fresh, no new challenge, claim = old time', async () => {
  const c = await run({ acr: [ACR], methods: [{ name: 'mfa', timestamp: ago(60) }] });
  assert.equal(c.mfa, null);
  assert.ok(Math.abs(c.claims[CLAIM] - (Math.floor(Date.now() / 1000) - 60)) <= 2);
});
test('step-up requested, MFA 10 min ago in SSO session: re-challenge', async () => {
  const c = await run({ acr: [ACR], methods: [{ name: 'mfa', timestamp: ago(600) }] });
  assert.ok(c.mfa);
});
test('passkey/password first factor never counts as MFA', async () => {
  const c = await run({ acr: [ACR], methods: [{ name: 'phr', timestamp: ago(1) }, { name: 'pwd', timestamp: ago(1) }] });
  assert.ok(c.mfa);
});
test('no acr_values + old MFA in session: no challenge', async () => {
  const c = await run({ methods: [{ name: 'mfa', timestamp: ago(9999) }] });
  assert.equal(c.mfa, null);
});
