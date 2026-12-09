/**
 * Auth0 Action: step-up-mfa            Trigger: post-login (Login flow)
 *
 * Contract with the apps
 * ----------------------
 * - An app asks for step-up by adding  acr_values=<MFA_ACR>  to /authorize.
 *   Apps that don't ask (the Baseline App, normal logins) are never challenged.
 * - If MFA was not completed within the last STEP_UP_MAX_AGE_SECONDS, we force an
 *   MFA challenge with any enabled factor (OTP, WebAuthn security key / platform
 *   authenticator). Email, SMS, push and Duo are disabled at tenant level by
 *   tenant/setup.mjs, so they are never offered.
 * - We add a signed custom claim with the epoch-seconds time of the latest MFA, so the
 *   app can enforce *freshness* and not just "MFA happened at some point in this SSO
 *   session". (The standard `amr` claim has no timestamp.)
 *
 * Keep MFA_ACR and CLAIM in sync with shared/constants.js.
 *
 * Why we check event.authentication.methods ourselves: the SSO session persists
 * `mfa` as an authentication method, so without a freshness check a user who stepped
 * up once would never be challenged again for the life of the session.
 */

const MFA_ACR = 'http://schemas.openid.net/pape/policies/2007/06/multi-factor';
const CLAIM = 'https://stepup-demo.example/last_mfa_at';

exports.onExecutePostLogin = async (event, api) => {
  const maxAge = parseInt(event.secrets.STEP_UP_MAX_AGE_SECONDS || '300', 10);
  const now = Math.floor(Date.now() / 1000);

  const requested = (event.transaction?.acr_values || []).includes(MFA_ACR);

  const mfaTimes = (event.authentication?.methods || [])
    .filter((m) => m.name === 'mfa')
    .map((m) => Math.floor(new Date(m.timestamp).getTime() / 1000))
    .filter((t) => Number.isFinite(t));
  const lastMfa = mfaTimes.length ? Math.max(...mfaTimes) : null;
  const fresh = lastMfa !== null && now - lastMfa <= maxAge;

  if (requested && !fresh) {
    // Forces the MFA challenge (and enrollment, if the user has no factor yet) after
    // the Action pipeline finishes. allowRememberBrowser:false => no "remember me
    // for 30 days" shortcut, which would defeat the point of step-up.
    api.multifactor.enable('any', { allowRememberBrowser: false });

    // The ID token is only issued if the challenge succeeds, so "now" is the
    // time of the MFA that is about to happen.
    api.idToken.setCustomClaim(CLAIM, now);
    return;
  }

  // Not asked, or MFA is still fresh: just report the most recent MFA time (if any).
  if (lastMfa !== null) {
    api.idToken.setCustomClaim(CLAIM, lastMfa);
  }
};
