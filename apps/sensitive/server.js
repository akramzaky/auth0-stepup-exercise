// Sensitive App: same login as the Baseline App (SSO), plus a step-up gate on /transfer.
//
// The sensitive operation here represents: "initiate an outbound funds transfer".
require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const express = require('express');
const { auth, requiresAuth } = require('express-openid-connect');
const { layout, esc } = require('../../shared/html');
const { MFA_ACR, LAST_MFA_CLAIM } = require('../../shared/constants');

const app = express();
const PORT = process.env.PORT || 3001;
const MAX_AGE = parseInt(process.env.STEP_UP_MAX_AGE_SECONDS || '300', 10);

app.use(express.urlencoded({ extended: false }));
app.use(
  auth({
    authRequired: false,
    auth0Logout: true,
    secret: process.env.SESSION_SECRET,
    baseURL: process.env.BASE_URL,
    clientID: process.env.AUTH0_CLIENT_ID,
    clientSecret: process.env.AUTH0_CLIENT_SECRET,
    issuerBaseURL: process.env.AUTH0_ISSUER_BASE_URL,
    authorizationParams: { response_type: 'code', scope: 'openid profile email' },
    session: { name: 'sensitiveSession' },
  })
);

/**
 * Is the step-up still valid?
 * Both conditions come from the *signed* ID token (verified by the SDK at callback, then
 * held in the encrypted session cookie), so the browser can't forge them:
 *   1. amr contains "mfa"        -> an MFA factor was used in this login
 *   2. last_mfa_at within window -> and recently (amr alone carries no timestamp)
 */
function stepUpState(req) {
  const c = req.oidc.idTokenClaims || {};
  const hasMfa = Array.isArray(c.amr) && c.amr.includes('mfa');
  const last = Number(c[LAST_MFA_CLAIM]);
  const age = Number.isFinite(last) ? Math.floor(Date.now() / 1000) - last : Infinity;
  return { ok: hasMfa && age <= MAX_AGE, hasMfa, age, remaining: Math.max(0, MAX_AGE - age) };
}

function requireStepUp(req, res, next) {
  if (!req.oidc.isAuthenticated()) {
    return res.oidc.login({ returnTo: req.path });
  }
  const s = stepUpState(req);
  const justReturned = req.method === 'GET' && req.query.stepup === 'attempted';

  if (s.ok) {
    // Drop the one-shot ?stepup=attempted marker from the address bar, so a later reload
    // (after the window expires) re-challenges instead of hitting the fail-closed branch below.
    if (justReturned) return res.redirect(req.path);
    return next();
  }

  // We bounced through /authorize with acr_values moments ago and still don't have a fresh
  // MFA claim => the tenant isn't doing its half (Action not deployed/bound?). Fail closed
  // and say why, instead of looping forever. "Moments ago" = the ID token was just issued;
  // an old token means this is a stale reload of the URL, so fall through and step up again.
  const iat = Number((req.oidc.idTokenClaims || {}).iat);
  const tokenIsFresh = Number.isFinite(iat) && Math.floor(Date.now() / 1000) - iat <= 60;
  if (justReturned && tokenIsFresh) {
    return res
      .status(403)
      .send(
        page(
          req,
          `<h2 class="bad">Step-up required, but the tenant did not provide it</h2>
           <p>We sent <code>acr_values</code> to Auth0 and came back without a fresh MFA claim.
           Check that the <code>step-up-mfa</code> Action is deployed and bound to the Login flow.</p>
           <pre>${esc(JSON.stringify(req.oidc.idTokenClaims, null, 2))}</pre>`
        )
      );
  }

  // Step-up: new /authorize request asking for MFA. Auth0 reuses the SSO session (no password
  // or passkey prompt) and the Action adds the MFA challenge.
  return res.oidc.login({
    returnTo: `${req.path}?stepup=attempted`, // back to whichever page asked
    authorizationParams: { acr_values: MFA_ACR },
  });
}

const page = (req, body) =>
  layout({
    appName: 'Sensitive App',
    accent: '#b91c1c',
    user: req.oidc.user,
    nav: [
      { href: '/', label: 'Home' },
      { href: '/account', label: 'Account (login only)' },
      { href: '/transfer', label: 'Transfer funds (step-up)' },
    ],
    otherApp: { name: 'Baseline App', url: process.env.OTHER_APP_URL },
    body,
  });

app.get('/', (req, res) =>
  res.send(
    page(
      req,
      `<h2>Sensitive App</h2>
       <p>Logging in works exactly like the Baseline App (and is shared with it via SSO).
       <b>Transfer funds</b> additionally demands a fresh MFA challenge, even if you are already logged in.</p>`
    )
  )
);

app.get('/account', requiresAuth(), (req, res) => {
  const c = req.oidc.idTokenClaims || {};
  const s = stepUpState(req);
  res.send(
    page(
      req,
      `<h2>Account</h2>
       <p>Reachable with a normal login (no step-up).</p>
       <div class="card">
         <div>amr: <b>${esc(JSON.stringify(c.amr || []))}</b></div>
         <div>Step-up status: ${
           s.ok ? `<span class="ok">valid for ${s.remaining}s more</span>` : `<span class="warn">not satisfied</span>`
         }</div>
       </div>
       <pre>${esc(JSON.stringify(c, null, 2))}</pre>`
    )
  );
});

const transfers = []; // in-memory demo store

app.get('/transfer', requireStepUp, (req, res) => {
  const s = stepUpState(req);
  res.send(
    page(
      req,
      `<h2>Transfer funds</h2>
       <p class="ok">Step-up satisfied. Valid for another <b>${s.remaining}s</b>; after that the next transfer re-challenges.</p>
       <form method="post" action="/transfer">
         <div><label>To account <input name="to" required placeholder="e.g. 0123456"></label></div>
         <div><label>Amount <input name="amount" type="number" min="1" step="0.01" required></label></div>
         <button>Send</button>
       </form>
       <h3>Submitted (demo only, nothing moves)</h3>
       <ul>${transfers.filter((t) => t.user === req.oidc.user.sub).map((t) => `<li>${esc(t.at)}: $${esc(t.amount)} to ${esc(t.to)}</li>`).join('') || '<li>none</li>'}</ul>`
    )
  );
});

// The POST is gated too. Never rely on the page being hidden: check on the operation itself.
app.post('/transfer', requireStepUp, (req, res) => {
  const amount = Number(req.body.amount);
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).send('Invalid amount');
  transfers.push({ user: req.oidc.user.sub, at: new Date().toISOString(), to: String(req.body.to).slice(0, 40), amount: amount.toFixed(2) });
  res.redirect('/transfer');
});

app.listen(PORT, () => console.log(`Sensitive App on ${process.env.BASE_URL || 'http://localhost:' + PORT}`));
