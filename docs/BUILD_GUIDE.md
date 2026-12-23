# Build guide: how this was built, and why

This guide goes deeper than the [README](../README.md). Each step has **what to do**, **why**, and **how to prove it works**. Dashboard clicks are given alongside the script that automates the same thing (`tenant/setup.mjs`).

---

## 0. The mental model

```
 Browser / Phone                    Auth0 tenant                              Your code
 ───────────────                    ─────────────                             ─────────
 Baseline App  ──/authorize──▶  Universal Login (Identifier First)
 Sensitive App ──/authorize──▶    ├─ first factor: passkey OR password       ◀─ DB connection
 Native App    ──/authorize──▶    ├─ SSO session cookie (tenant domain)
                                  ├─ post-login Action  ◀── acr_values?     ◀─ step-up-mfa.action.js
                                  │     └─ MFA needed & not fresh? → challenge (OTP / WebAuthn)
                                  └─ ID token: amr=[…,"mfa"], last_mfa_at   ──▶ app checks claims
```

The design separates three layers:

1. **First factor**: who are you? (passkey or password, from a database connection)
2. **Session**: do we have to ask again? (Auth0 SSO session at the tenant, plus each app's own session)
3. **Assurance level**: how strongly, and how recently, did you prove it? (MFA, requested per operation via `acr_values`)

Step-up is layer 3 only. It must not re-do layer 1 and must not be satisfied by layer 2 alone.

## 1. Requirements and open questions

**Requirements, as testable statements**

- **R1:** Both apps accept a passkey or a password.
- **R2:** Logging in to one app means no login prompt in the other.
- **R3:** One operation demands MFA (not email), even with a live session.
- **Bonus A:** a native app does R3.
- **Bonus B:** users live outside Auth0's default store.

**Questions to answer first**

- How do I ask for MFA *for one operation only*? (→ `acr_values` + Action)
- How does the app know MFA happened, and *when*? (→ `amr` has no timestamp → custom claim)
- Does a passkey login count as MFA? (→ no, by default it's a first factor)
- What prerequisites do passkeys have? (→ Identifier First, password kept on, no required usernames, import mode for a custom DB in the standard setup)
- How do I stop "remember this browser" from silently satisfying MFA? (→ `allowRememberBrowser:false`)

The step-up loop was the riskiest part, because the rest is mostly configuration. The tenant setup is scripted so it can be repeated and repaired.

## 2. Prerequisites

- Node 22.5+ (`node:sqlite` for the bonus store). `node -v`.
- An Auth0 test tenant (https://auth0.com/signup). Custom databases (Bonus B) aren't in the free plan; see Auth0's pricing page for current limits. Note the domain, e.g. `dev-xxxx.us.auth0.com`.
- An authenticator app (for TOTP) and either a security key or a laptop/phone with a platform authenticator (Touch ID, Windows Hello, Android).
- For Bonus A: Xcode (iOS simulator) and/or Android Studio. For Bonus B: a tunnel (`cloudflared` or `ngrok`).

## 3. Step 1: Tenant, Universal Login, Identifier First

**Do:** Dashboard → Branding → Universal Login → select **New** experience. Then Authentication → Authentication Profile → **Identifier First**. (Script: `PATCH /api/v2/prompts {universal_login_experience:"new", identifier_first:true}`.)

**Why:** Passkeys in Universal Login are only offered on the Identifier First flow. The email is collected first, then Auth0 decides whether to offer a password, a passkey, or both.

**Prove it:** open any app's login → you see an email-only first screen.

## 4. Step 2: Database connection with passkey **and** password

**Do:** Authentication → Database → your connection → **Authentication Methods**: enable **Passkey**, keep **Password** on. Leave Progressive Enrollment on (offers a passkey after a password login). Make sure *Requires Username* is off. (Script: `PATCH /api/v2/connections/{id}` with `options.authentication_methods` and `options.passkey_options`.)

**Why these knobs:**

| Setting | Reason |
|---|---|
| Password stays on | The brief says passkey **or** password. Turning password off would force passkeys. |
| Requires Username off | Passkey prerequisite per Auth0's docs (Flexible Identifiers is the alternative). |
| Progressive enrollment | This is how real users get a passkey: after a successful password login. |
| Don't pass `login_hint` to `/authorize` | It skips the identifier screen, so passkeys wouldn't be offered. |

**Prove it:** create a user with a password → log in with it → accept the "create a passkey" prompt → log out → log in again choosing the passkey. Check Dashboard → User Management → Users → your user → *Authentication Methods* shows the passkey.

## 5. Step 3: Two Auth0 applications

**Do:** Applications → Create → *Regular Web Application*, twice.

| | Baseline App | Sensitive App |
|---|---|---|
| Allowed Callback URLs | `http://localhost:3000/callback` | `http://localhost:3001/callback` |
| Allowed Logout URLs | `http://localhost:3000` | `http://localhost:3001` |
| Allowed Web Origins | `http://localhost:3000` | `http://localhost:3001` |
| Grant types | Authorization Code | Authorization Code |

Then on the database connection → Applications tab → enable **both**.

**Why separate applications (not one app, two routes)?** The brief asks for SSO *between* two apps. SSO only means something when two clients share a tenant session. Separate clients also give separate consent, logs, secrets and policy hooks.

## 6. Step 4: The apps

Both use Authorization Code flow with a confidential client via `express-openid-connect`. The SDK handles `state`, `nonce`, ID-token signature validation, and the encrypted session cookie.

Key choices in `apps/*/server.js`:
- `authRequired:false` and per-route `requiresAuth()`, so the home page is public.
- `auth0Logout:true`, so `/logout` ends the Auth0 session too.
- **Distinct `session.name` per app.** Both run on `localhost`; cookies aren't port-scoped, so with the default name the apps would overwrite each other's session.

**Prove SSO (R2):** log in on :3000, open :3001 and click **Log in** → no password or passkey prompt; `/account` shows you signed in. On `localhost`, Auth0 may show an "Authorize App" consent page the first time. After that, `/authorize` redirects straight to `/callback`.

## 7. Step 5: MFA factors and policy

**Do:** Security → Multi-factor Auth. Enable **One-time Password** and **WebAuthn (Security Keys and Device Biometrics)**. Disable **Email**, SMS, Push, Duo. Set policy to **Never**. (Script: `PUT /guardian/factors/*`, `PUT /guardian/policies []`.)

**Why policy = Never?** "Always" challenges at every login, and "Adaptive" challenges when Auth0 judges a login risky. We want MFA to happen only when an app asks for it. The *Action* is the single place that decides.

**Why email off?** Required by the brief, and it's also a real security stance: email is the account-recovery channel, so using it as a second factor weakens independence between factors. SMS is off because it needs a telephony provider and is the weakest remaining option.

## 8. Step 6: The step-up Action (the heart of it)

**Do:** Actions → Library → Build Custom → name `step-up-mfa`, trigger **Login / Post Login**. Paste `tenant/step-up-mfa.action.js`. Add secret `STEP_UP_MAX_AGE_SECONDS=300`. **Deploy**, then Actions → Flows → Login → drag it in → **Apply**. (Script does all of it, including keeping other bindings.)

**What the code does and why:**

```js
const requested = (event.transaction?.acr_values || []).includes(MFA_ACR);
```
The app signals "I need MFA now" via the standard `acr_values` parameter. Apps that don't send it (Baseline, normal logins) are never challenged.

```js
const mfaTimes = event.authentication.methods.filter(m => m.name === 'mfa') ...
const fresh = lastMfa !== null && now - lastMfa <= maxAge;
```
The SSO session **remembers** that `mfa` happened. Without a freshness check, one step-up would satisfy the screen for the whole session. This is the "even with an active session" requirement.

```js
if (requested && !fresh) { api.multifactor.enable('any', { allowRememberBrowser: false }); api.idToken.setCustomClaim(CLAIM, now); return; }
```
Forces the challenge (and enrollment if needed), and stamps the new MFA time into the ID token. The token is only issued if the challenge succeeds. `allowRememberBrowser:false` prevents a 30-day cookie from skipping the challenge.

**Prove it (without a browser):** `npm test` runs six unit tests of this logic (no MFA yet → challenge; fresh → no challenge; stale → challenge; passkey/password methods never count; no `acr_values` → never challenge).

**Prove it (live):** Monitoring → Logs shows the login, then MFA events. Actions → Real-time Logs lets you `console.log` inside the Action.

## 9. Step 7: Gate the sensitive operation in the app

`apps/sensitive/server.js`:

```js
stepUpState(req):  amr includes "mfa"  AND  now - last_mfa_at <= MAX_AGE
requireStepUp:     ok → next()
                   else → res.oidc.login({ returnTo:'/transfer?stepup=attempted',
                                           authorizationParams:{ acr_values: MFA_ACR } })
                   already attempted and still not ok → 403 (fail closed, no redirect loop)
```

Design choices:
- **The operation is "initiate a funds transfer".** Obvious value at risk; everyone understands why it should be re-authenticated.
- **Gate the POST, not just the page.** Hidden UI is not a control.
- **Trust only signed claims.** `amr` and `last_mfa_at` come from the ID token validated by the SDK, and the session cookie is encrypted. The browser can't forge them.
- **Fail closed with a diagnosis.** If the Action isn't bound, the app says so instead of looping.

## 10. Test matrix

These are the expected results. The [README](../README.md#what-was-tested) lists what was tested by hand.

| # | Scenario | Expected |
|---|---|---|
| 1 | Password login at Baseline | No MFA prompt. `/profile` `amr` has no `mfa`. |
| 2 | Passkey login at Baseline | Same. |
| 3 | Open Sensitive App after #1 and click Log in | No password or passkey prompt (SSO). |
| 4 | `/transfer`, user has no MFA factor | Auth0 shows MFA enrollment, then back at `/transfer`. |
| 5 | `/transfer`, user enrolled in OTP | OTP prompt, no password prompt. |
| 6 | Same, enrolled WebAuthn | WebAuthn prompt. |
| 7 | Transfer again within 5 min | No new prompt. |
| 8 | Transfer after 5 min (or set a shorter window; 120 s works well for testing) | New MFA prompt. |
| 9 | Passkey login, then `/transfer` | Still prompts for MFA (passkey ≠ step-up). |
| 10 | Unbind the Action, then `/transfer` | 403 "tenant did not provide it", not a loop. |
| 11 | `curl -X POST /transfer` with no session | Redirects to login; nothing recorded. |
| 12 | Email factor | Never offered. |

## 11. Bonus B: External user store

**Goal:** users for the two web apps live in a store you control, not Auth0's default.

**Approach:**

1. **Pick the integration mechanism.** Options: (a) Custom Database connection with scripts that call your store, (b) lazy migration (custom DB with *import* on), (c) bulk import into Auth0, (d) federate to your own OIDC IdP as an enterprise connection. For "users stored outside Auth0 and Auth0 still does the login UI and MFA", (a)/(b) fit; (d) moves authentication itself out of Auth0.
2. **Account for passkeys:** in the standard setup, Auth0's docs require user import to be on before a custom database can use passkeys. That gives two modes:

| Mode | Where the user lives | Passwords | Passkeys |
|---|---|---|---|
| `external` (import OFF) | Your store. Auth0 creates **a basic user record** at first login (needed for MFA), without a password hash | Verified by your store on every login | ❌ not available |
| `external-import` (import ON) | Your store, **plus a copy in Auth0 with a password hash** after first login | Verified by your store until migrated | ✅ |

   The `external` mode matches the bonus most closely, but has no passkeys. Import mode allows passkeys, but puts the credentials in Auth0 too.

   Auth0's docs also describe an **Early Access** option: passkeys with your own database and import off. It needs context object support and different Get User and Create scripts. It isn't built or tested here.
3. **Build the store** (`user-store/`): a small Express API over SQLite (`node:sqlite`), scrypt password hashing, shared-secret auth. Endpoints: find, create, authenticate, change-password, verify-email, delete.
4. **Write the Auth0 scripts** (`tenant/custom-db/*.js`): `login`, `get_user` (and `create`, `verify`, `change_password`, `delete` when import is off). Two rules: **`login` and `get_user` must return the same `user_id`** or you get duplicates, and `get_user` returns `null` (not an error) for "no such user".
5. **Make it reachable.** Auth0 scripts run in Auth0's cloud, so `localhost` won't work. Use a tunnel for the demo:
   ```bash
   cp user-store/.env.example user-store/.env     # set USER_STORE_API_KEY (>=24 chars)
   npm run store                                    # :4000
   cloudflared tunnel --url http://localhost:4000   # or: ngrok http 4000   → https://xxxx...
   npm run store:seed -- demo@example.com 'A-long-passw0rd!' 'Demo User'
   ```
6. **Point the tenant at it:** in `tenant/.env` set `USER_STORE=external` (or `external-import`), `USER_STORE_PUBLIC_URL=https://xxxx…`, `USER_STORE_API_KEY=…`, then `npm run setup:tenant`. This creates the `External-Users` connection, enables the apps on it, and **removes** them from the default connection so there's no back door.
7. **Prove it:** log in as `demo@example.com` → success. Change the password in the store (`/users/change-password`) → old password now fails. Dashboard → Users: the user appears after first login in both modes, on the `External-Users` connection. **To switch back,** set `USER_STORE=default` and run setup again: it takes the apps off `External-Users`.
8. **Step-up still works.** MFA enrollments are keyed to the Auth0 user id, so OTP/WebAuthn step-up applies to external users as well. (Confirmed on a real tenant with an authenticator app, in `external` mode.)

`npm test` runs the real script files against the real store API (happy path, duplicates, wrong password, unknown user, null-on-missing, change password, verify, delete, wrong API key).

**Production notes:** mTLS or signed requests instead of a shared secret, allowlist Auth0 egress IPs, rate limit and lock out on the store side, store availability becomes login availability (timeouts, retries, circuit breaker), keep scripts small, no PII in script logs, plan the migration off the shim.

## 12. Bonus A: Native step-up app

**Approach:** the same step-up *protocol* with a different client. Everything server-side (the Action, factors, `acr_values`) is reused unchanged. Only the client differs.

1. **Choose the stack:** React Native + Expo with `react-native-auth0`. One codebase, a mature SDK, and a config plugin that wires the redirect scheme.
2. **Choose the flow:** Authorization Code + **PKCE** in the **system browser** (ASWebAuthenticationSession / Custom Tabs). Not an embedded web view (RFC 8252), and not a client secret (a public client can't keep one).
3. **Create a Native application** in Auth0 (script does it): callbacks `stepupdemo://<domain>/ios/com.stepupdemo.app/callback` and `…/android/…/callback`; grants Authorization Code + Refresh Token; no secret. Enable it on the database connection.
4. **Run it** (needs a *development build*, not Expo Go, because the SDK is a native module):
   ```bash
   cd apps/native && npm install
   npx expo prebuild
   npx expo run:ios        # or run:android
   ```
5. **The gated operation:** "Approve $250 payment". The app decodes the ID token, runs `stepUpState` (the same rule as the web app, in `stepUp.js`, unit-tested), and if not satisfied calls `authorize` again with `additionalParameters: { acr_values: MFA_ACR }`.
6. **Expected result (not run on a device yet):** log in (password or passkey, no MFA) → tap Approve → system browser opens, **no password prompt**, MFA challenge → app shows "Payment approved" and how long the step-up stays valid → tap again within 5 min → no prompt.

**Limitation:** the client-side check is a UX gate. Anything can be skipped on a device the attacker controls. The authoritative enforcement belongs on the API that moves money, which should require an access token carrying the MFA assurance (e.g., via an `acr`/`amr`-bearing token, or a short-lived scope granted only after step-up). Not built here; listed in the README under production.

## 13. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| No passkey option on login | Not Identifier First / passkey not enabled / `login_hint` passed / custom DB without import (standard setup) | Steps 1-2; check connection → Authentication Methods |
| Two apps keep logging each other out | Same session cookie name on `localhost` | Distinct `session.name` (already done) |
| `Callback URL mismatch` | URL typo or wrong app | Match `<BASE_URL>/callback` exactly; native: scheme/domain/package must match |
| Step-up loops or `/transfer?stepup=attempted` 403 | Action not deployed, not bound, or `acr_values` not reaching it | Actions → Flows → Login; Real-time Logs |
| MFA prompt never appears for a returning user | Fresh `mfa` already in the SSO session, or "remember browser" | Wait out the window / use a private window; `allowRememberBrowser:false` |
| Email offered as a factor | Factor still enabled | Security → MFA → Email off |
| Custom DB users duplicated | `login` and `get_user` return different `user_id` | Return the identical profile from both |
| Custom DB login hangs | Store not reachable from Auth0 (localhost) | Use the https tunnel |
| `Cannot find module node:sqlite` | Node < 22.5 | Upgrade Node |
| Native: `invalid_scheme`/blank after login | `customScheme` mismatch across app.config, `authorize()`, Auth0 URLs | Make all three identical (`stepupdemo`) |

## 14. Technical notes

**Choices not covered in the README**

- **`acr_values` + Action vs. `max_age`.** `max_age` / `auth_time` is the OIDC-native way to ask for a recent login, but it forces the *first* factor again (password or passkey). Step-up only needs a second factor.
- **`api.multifactor.enable('any')` vs. `api.authentication.challengeWith*` / `enrollWith*`.** `enable('any')` is the documented step-up pattern and handles enrollment, but the user picks from all enabled factors. `challengeWith*` lets the Action choose the factor, at the cost of writing the enrolled / not-enrolled branches yourself.
- **Server-side sessions vs. a single-page app.** Authorization Code flow with a confidential client keeps tokens out of the browser.
- **Setup script vs. Terraform or the Deploy CLI.** The script has no dependencies and is readable in one file. Terraform would be the production choice.
- **When the clock starts.** The Action stamps `last_mfa_at` when it asks for MFA, because the token is built then. Time spent entering the code counts against the window.
- **Hardening left out:** CSRF tokens (relies on the SDK's `SameSite=Lax` cookie), rate limiting, persistent storage for transfers, CSP, and audit logging of step-up events.

**Enrolling Touch ID as a second factor**

Auth0's docs describe progressive enrollment: after a user completes another factor, Auth0 offers to enroll the device. That offer didn't appear in testing (Safari on a Mac), and the cause wasn't found. Touch ID was enrolled instead with a temporary Action placed before `step-up-mfa`, after turning on Security → Multi-factor Auth → "Customize MFA Factors using Actions":

```js
api.authentication.challengeWith({ type: 'otp' });            // prove an existing factor first
api.authentication.enrollWith({ type: 'webauthn-platform' }); // then add Touch ID
```

The temporary Action was removed afterwards and is not part of this repo.

**What the 30 automated tests cover**

| Area | Tests |
|---|---|
| Action decision logic | 6 |
| Native step-up check, and constants in sync with the Action | 6 |
| `setup.mjs` against a **mock** Management API: user store modes, re-runs, keeping other Actions bound, https enforcement, switching back, failing safely, rate-limit retry, missing scope | 10 |
| Custom database scripts against the real user-store API | 8 |

The Sensitive App's own `requireStepUp` check has no automated test; it was tested by hand. The mock checks the script's own logic, not Auth0's real schema. The default setup was also run on a real tenant, and its settings were read back and checked.

**Still unconfirmed**

- The passkey option names (`passkey_options.challenge_ui`, `progressive_enrollment_enabled`, `local_enrollment_enabled`) come from Terraform and Management API discussions, not a published schema page. The real tenant accepted them and returned the same values.
- The React Native SDK's `authorize` signature differs between major versions, so the native app passes `customScheme` in both positions. It hasn't been run on a device.
