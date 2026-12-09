// Pure step-up logic: no React Native imports, so it is unit-testable in plain Node.
// Mirrors apps/sensitive/server.js and tenant/step-up-mfa.action.js.
export const MFA_ACR = 'http://schemas.openid.net/pape/policies/2007/06/multi-factor';
export const LAST_MFA_CLAIM = 'https://stepup-demo.example/last_mfa_at';

/** claims = decoded ID token payload. Returns { ok, remaining, reason }. */
export function stepUpState(claims, nowSeconds = Math.floor(Date.now() / 1000), maxAge = 300) {
  const amr = Array.isArray(claims?.amr) ? claims.amr : [];
  if (!amr.includes('mfa')) return { ok: false, remaining: 0, reason: 'no mfa in amr' };
  const last = Number(claims?.[LAST_MFA_CLAIM]);
  if (!Number.isFinite(last)) return { ok: false, remaining: 0, reason: 'no last_mfa_at claim' };
  const age = nowSeconds - last;
  if (age > maxAge) return { ok: false, remaining: 0, reason: `mfa is ${age}s old (max ${maxAge}s)` };
  return { ok: true, remaining: maxAge - age, reason: 'fresh' };
}
