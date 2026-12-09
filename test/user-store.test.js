// Runs the actual Auth0 custom-DB script files against the real user-store API,
// the same way Auth0 would (script source evaluated with injected globals).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { openStore } = require('../user-store/store');
const { createApp } = require('../user-store/server');

const KEY = 'k'.repeat(40);
let server, url;

test.before(async () => {
  const app = createApp({ store: openStore(':memory:'), apiKey: KEY });
  await new Promise((r) => (server = app.listen(0, r)));
  url = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

class WrongUsernameOrPasswordError extends Error {}
class ValidationError extends Error {}

function script(file, fnName, key = KEY) {
  const src = fs.readFileSync(path.join(__dirname, '../tenant/custom-db', file), 'utf8');
  const make = new Function('configuration', 'fetch', 'WrongUsernameOrPasswordError', 'ValidationError', `${src}\nreturn ${fnName};`);
  const fn = make({ USER_STORE_URL: url, USER_STORE_API_KEY: key }, fetch, WrongUsernameOrPasswordError, ValidationError);
  return (...args) => new Promise((resolve) => fn(...args, (err, res) => resolve({ err, res })));
}

test('create -> get_user -> login happy path; profiles match', async () => {
  assert.equal((await script('create.js', 'create')({ email: 'a@x.com', password: 'Correct-horse-9', name: 'A' })).err, null);
  const got = (await script('get_user.js', 'getByEmail')('a@x.com')).res;
  const login = (await script('login.js', 'login')('a@x.com', 'Correct-horse-9')).res;
  assert.deepEqual(got, login, 'get_user and login must return the same profile (same user_id)');
  assert.ok(got.user_id);
});
test('email lookup is case-insensitive; duplicate create -> ValidationError', async () => {
  assert.ok((await script('get_user.js', 'getByEmail')('A@X.COM')).res);
  assert.ok((await script('create.js', 'create')({ email: 'a@x.com', password: 'whatever-123' })).err instanceof ValidationError);
});
test('wrong password and unknown user -> WrongUsernameOrPasswordError', async () => {
  assert.ok((await script('login.js', 'login')('a@x.com', 'nope')).err instanceof WrongUsernameOrPasswordError);
  assert.ok((await script('login.js', 'login')('ghost@x.com', 'nope')).err instanceof WrongUsernameOrPasswordError);
});
test('get_user returns null (not an error) for unknown user', async () => {
  const r = await script('get_user.js', 'getByEmail')('ghost@x.com');
  assert.equal(r.err, null);
  assert.equal(r.res, null);
});
test('change_password, then old password fails and new works', async () => {
  assert.equal((await script('change_password.js', 'changePassword')('a@x.com', 'New-passw0rd-!')).res, true);
  assert.ok((await script('login.js', 'login')('a@x.com', 'Correct-horse-9')).err);
  assert.ok((await script('login.js', 'login')('a@x.com', 'New-passw0rd-!')).res);
});
test('verify marks email_verified; delete removes the user', async () => {
  await script('verify.js', 'verify')('a@x.com');
  const u = (await script('get_user.js', 'getByEmail')('a@x.com')).res;
  assert.equal(u.email_verified, true);
  assert.equal((await script('delete.js', 'remove')(u.user_id)).err, null);
  assert.equal((await script('get_user.js', 'getByEmail')('a@x.com')).res, null);
});
test('API rejects a wrong key', async () => {
  const r = await script('get_user.js', 'getByEmail', 'x'.repeat(40))('a@x.com');
  assert.ok(r.err);
});
test('password is stored hashed, never plaintext', () => {
  const { hashPassword, verifyPassword } = require('../user-store/store');
  const h = hashPassword('secret-pass');
  assert.ok(!h.includes('secret-pass'));
  assert.ok(verifyPassword('secret-pass', h));
  assert.ok(!verifyPassword('other', h));
});
