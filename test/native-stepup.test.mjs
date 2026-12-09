import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { stepUpState, LAST_MFA_CLAIM, MFA_ACR } from '../apps/native/stepUp.js';

const now = 1_000_000;
test('fresh mfa passes', () => assert.equal(stepUpState({ amr: ['pwd', 'mfa'], [LAST_MFA_CLAIM]: now - 10 }, now, 300).ok, true));
test('amr without mfa fails (passkey/password only)', () => assert.equal(stepUpState({ amr: ['pwd'], [LAST_MFA_CLAIM]: now }, now, 300).ok, false));
test('stale mfa fails', () => assert.equal(stepUpState({ amr: ['mfa'], [LAST_MFA_CLAIM]: now - 301 }, now, 300).ok, false));
test('missing claim fails closed', () => assert.equal(stepUpState({ amr: ['mfa'] }, now, 300).ok, false));
test('missing claims object fails closed', () => assert.equal(stepUpState(undefined, now, 300).ok, false));
test('ACR and claim name match the Action', () => {
  const action = fs.readFileSync(new URL('../tenant/step-up-mfa.action.js', import.meta.url), 'utf8');
  assert.ok(action.includes(MFA_ACR));
  assert.ok(action.includes(LAST_MFA_CLAIM));
});
