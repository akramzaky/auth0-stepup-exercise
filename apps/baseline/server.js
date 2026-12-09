// Baseline App: passkey-or-password login, SSO with the Sensitive App, no step-up.
require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const express = require('express');
const { auth, requiresAuth } = require('express-openid-connect');
const { layout, esc } = require('../../shared/html');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(
  auth({
    authRequired: false,
    auth0Logout: true, // /logout also ends the Auth0 SSO session
    secret: process.env.SESSION_SECRET,
    baseURL: process.env.BASE_URL,
    clientID: process.env.AUTH0_CLIENT_ID,
    clientSecret: process.env.AUTH0_CLIENT_SECRET,
    issuerBaseURL: process.env.AUTH0_ISSUER_BASE_URL,
    authorizationParams: { response_type: 'code', scope: 'openid profile email' },
    // Both apps run on "localhost" and cookies are not port-scoped, so give each its own name.
    session: { name: 'baselineSession' },
  })
);

const page = (req, body) =>
  layout({
    appName: 'Baseline App',
    accent: '#2563eb',
    user: req.oidc.user,
    nav: [{ href: '/', label: 'Home' }, { href: '/profile', label: 'Profile (login required)' }],
    otherApp: { name: 'Sensitive App', url: process.env.OTHER_APP_URL },
    body,
  });

app.get('/', (req, res) => {
  res.send(
    page(
      req,
      req.oidc.isAuthenticated()
        ? `<h2>Welcome back</h2><p>You are logged in. Now open the Sensitive App: you should <b>not</b> see a login prompt (SSO).</p>`
        : `<h2>Baseline App</h2><p>Log in with a passkey or a password. No MFA is required here.</p>`
    )
  );
});

app.get('/profile', requiresAuth(), (req, res) => {
  const c = req.oidc.idTokenClaims || {};
  res.send(
    page(
      req,
      `<h2>Your session</h2>
       <p><code>amr</code> (how you authenticated): <b>${esc(JSON.stringify(c.amr || []))}</b></p>
       <pre>${esc(JSON.stringify(c, null, 2))}</pre>`
    )
  );
});

app.listen(PORT, () => console.log(`Baseline App on ${process.env.BASE_URL || 'http://localhost:' + PORT}`));
