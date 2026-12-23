# Auth0 take-home: two SSO apps + MFA step-up

Two web apps on one Auth0 tenant. Users sign in with a **passkey or a password**, SSO carries them between the apps, and one operation in the Sensitive App (**"Transfer funds"**) demands a **fresh MFA challenge** even though the user already has a live session.

| | Baseline App | Sensitive App |
|---|---|---|
| URL | http://localhost:3000 | http://localhost:3001 |
| Login | passkey or password | passkey or password (SSO, no second prompt) |
| Step-up | none | `/transfer` (GET and POST) |

The code for bonuses **A (native step-up app)** and **B (external user store)** is written, but neither has been run on a device or real tenant yet; see below.

**Docs:** [`docs/BUILD_GUIDE.md`](docs/BUILD_GUIDE.md) (step-by-step build + approach)

## Quick start

```bash
npm install
cp tenant/.env.example tenant/.env      # add tenant domain + a Management API M2M app (scopes listed in the file)
npm run setup:tenant                    # idempotent: configures the tenant, writes apps/*/.env
npm run baseline                        # terminal 1
npm run sensitive                       # terminal 2
npm test                                # 27 tests: Action logic, native predicate, setup script vs mock API, user store + scripts
```

Bonus runs: external store `USER_STORE=external npm run setup:tenant` after `npm run store` + a tunnel; native app `cd apps/native && npm install && npx expo run:ios`. Details in [`docs/BUILD_GUIDE.md`](docs/BUILD_GUIDE.md) sections 11-12.

`npm run setup:tenant` is the "tenant configuration" deliverable. It is a plain Management API script with no dependencies, so every call is readable in one file (`tenant/setup.mjs`). The Action source is `tenant/step-up-mfa.action.js`.

**Manual alternative** (if you'd rather click): Dashboard → create two Regular Web Apps (callback `<url>/callback`, logout URL `<url>`, web origin `<url>`) → Authentication → Database → enable *Passkey* and keep *Password*, enable both apps → Authentication → Multi-factor Auth: enable One-time Password and WebAuthn, disable Email/SMS/Push/Duo, set policy to **Never** → Actions → create `step-up-mfa` from `tenant/step-up-mfa.action.js`, add secret `STEP_UP_MAX_AGE_SECONDS=300`, deploy, drag into the Login flow → Branding → Universal Login: New experience, Identifier First.

## What I built, and the key decisions

**1. Passkey *or* password as first factor.** One database connection with both authentication methods enabled. Passkeys on Auth0 require Universal Login (new) with **Identifier First**, so the setup script turns that on. Progressive enrollment is on: a user who logs in with a password is offered a passkey afterwards, which is how people end up with one in practice.

**2. SSO.** Nothing custom. Both apps are separate Auth0 applications in the same tenant, so the Auth0 session cookie on the tenant domain provides SSO. Opening the other app triggers an `/authorize` that Auth0 answers silently. Each app needs its own session-cookie name (`baselineSession` / `sensitiveSession`) because both run on `localhost`, and cookies aren't port-scoped; with the default name they would overwrite each other's session.

**3. Step-up: how it works end to end.**

1. User hits `/transfer`. The app inspects its session's ID token claims. It needs `amr` to contain `mfa` **and** a custom claim `last_mfa_at` within the last 5 minutes.
2. If not satisfied, it starts a new `/authorize` with `acr_values=http://schemas.openid.net/pape/policies/2007/06/multi-factor` (the standard step-up signal). The user is *not* asked for a password or passkey again, since the SSO session is reused.
3. The post-login Action sees that `acr_values`, checks `event.authentication.methods` for a recent `mfa` entry, and if none, calls `api.multifactor.enable('any', { allowRememberBrowser: false })`.
4. The user completes OTP or WebAuthn (or enrolls first, if they have no factor). Auth0 issues a new ID token with `amr: ["mfa"]` and our `last_mfa_at` claim. The app verifies the signed token, stores it in the session, and returns the user to `/transfer`.
5. The POST is gated by the same check. Hiding the page isn't a control; the operation is.

**4. What "sensitive" means here:** initiating an outbound funds transfer (simulated, nothing moves). It was chosen because "re-prove it's you right before money moves" is the canonical step-up case and it makes the demo obvious.

**5. Factors:** OTP (authenticator app) and WebAuthn (security key + platform authenticator/Touch ID/Windows Hello). Email is off as required. SMS is off because it needs a telephony provider and is the weakest option anyway. Push and Duo are off to keep the demo self-contained.

## Trade-offs considered

- **Action + `acr_values` vs. tenant-wide "Always require MFA".** Always-on MFA challenges everyone at every login, which would break the Baseline App requirement. The Action makes MFA a *request from the app*, so the step-up is scoped to the operation, not the login.
- **Where the freshness rule lives.** `amr` says MFA happened *sometime in this session*, with no timestamp. Without a freshness check, one step-up would unlock the sensitive screen for the entire SSO session (days). I add a signed `last_mfa_at` claim from the Action and enforce the window in both places: the Action re-challenges if the last MFA is older than the window, and the app rejects a token whose claim is too old. `max_age` / `auth_time` is the OIDC-native alternative, but `max_age` forces *primary* re-authentication (password/passkey again), which is heavier than the "just prove MFA" experience wanted here.
- **`api.multifactor.enable('any')` vs. `api.authentication.challengeWithAny/enrollWith`.** `enable('any')` is the documented step-up pattern and handles enrollment for you, but the user picks from all enabled factors. `challengeWith*` lets the Action choose the factor (e.g., require WebAuthn for high-value transfers), at the cost of writing the enrolled/not-enrolled branching yourself. I took the simpler one and would move to `challengeWith*` if product wanted to dictate the factor.
- **`allowRememberBrowser: false`.** "Remember this browser for 30 days" would silently satisfy MFA and defeat step-up, so it is off for this path.
- **Server-side session app + `express-openid-connect`.** Authorization-code flow with a confidential client; tokens never reach the browser. An SPA would have worked but would complicate the "is this check trustworthy?" story for no gain here.
- **Fail closed, not loop.** If we come back from a step-up round trip still unsatisfied (e.g., the Action isn't bound), `/transfer?stepup=attempted` returns a 403 explaining why instead of redirecting forever.
- **Management API script vs. Terraform / Deploy CLI.** Chosen for zero dependencies and readability in a walkthrough. Terraform would be my production choice (see below).

## What I'd do differently with more time / for production

- **Infra as code:** Terraform (`auth0` provider) or Deploy CLI in a pipeline with a dev → prod promotion. Keep secrets out of `.env`.
- **Bind the step-up to the operation, not just the session.** Today any operation in the window rides one MFA. For money movement I'd want per-transaction binding (OAuth Rich Authorization Requests / transaction signing) so approval is for *this* amount and payee, and I'd put the check in an API (access-token `acr`/scope) rather than only in the web app.
- **Let policy choose the factor** (`challengeWith*`), require phishing-resistant WebAuthn above a value threshold, and offer a recovery path (recovery codes, support-assisted reset with its own risk controls).
- **Preserve form state across the step-up round trip** (today a failed POST bounces to a blank form).
- **Logout:** logging out of one app ends the Auth0 session, but the other app's local session lives until it expires. Production would use OIDC Back-Channel Logout.
- **Tests:** Playwright with a CDP *virtual authenticator* to automate passkey and WebAuthn step-up end to end. The Action's decision logic already has unit tests (`npm test`).
- **Hardening deliberately skipped (not graded):** CSRF tokens (relying on the SDK's `SameSite=Lax` cookie), rate limiting, persistent store for transfers, CSP, structured audit logging of step-up events, monitoring on MFA failure rates.
- **Product questions I'd want answered before building this for real:** should passkey login count as a strong factor and skip step-up in some contexts (Auth0 supports skipping MFA after a passkey via an Action, but the default is to still require it)? What's the right freshness window per operation? What are the enrollment-drop-off numbers when step-up is the first time someone sees MFA?

## Where and how I used AI tools

I used Claude (Claude Code) throughout this exercise.

- **What AI did:** It wrote the first draft of the apps, the Auth0 Action, the setup script, the tests and the docs. It also helped me diagnose errors, wrote most of the fixes, and explained the concepts as I went.
- **What I did:** I created and configured the Auth0 tenant, ran the setup, and tested the flows by hand: password, passkey, SSO, step-up and the failure cases. With AI's guidance, I also changed the Sensitive App so users only see their own transfers, and checked it with two accounts.
- **What real testing caught:** The automated tests passed against a mock, but the real tenant showed problems they had missed. The setup script was missing two permissions (403). My first login also failed because the ID token was signed with HS256 and the app expected RS256. Both are fixed.
- **What I learned:** How SSO works through Auth0's session, why `amr` alone isn't enough for step-up without a timestamp, and why the app has to check the token itself instead of trusting the redirect.

## Verification status

| Item | Status |
|---|---|
| Syntax check of all scripts (`npm run check`) | ✅ |
| `npm test`: 27 tests | ✅ all pass |
| ↳ Action decision logic (6) | ✅ |
| ↳ Native step-up predicate + Action constants in sync (6) | ✅ |
| ↳ `setup.mjs` end to end against a **mock** Management API: default / external / external-import modes, idempotency, binding preservation, https enforcement, rate-limit retry, missing scope (7) | ✅ (validates my script's logic, **not** Auth0's real schema) |
| ↳ Real custom-DB script files against the real user-store API (8) | ✅ |
| Web apps boot; unauthenticated `/transfer` serves nothing and starts a login | ✅ (dummy issuer) |
| `setup:tenant` against a real tenant (default user store) | ✅ runs clean, settings read back and checked |
| Password login, passkey login, SSO in both directions and step-up with OTP on a real tenant | ✅ run by hand (Safari, macOS) |
| Failure paths on a real tenant: expired step-up re-challenges (opening the page and submitting the form), wrong OTP refused, direct URL to `/transfer` challenged, Action unbound → app refuses (403) | ✅ run by hand |
| Step-up with Touch ID (WebAuthn device biometrics) on a real tenant | ✅ run by hand. Auth0 never offered enrollment by itself, so I enrolled it with a temporary Action (`challengeWith` OTP, then `enrollWith` `webauthn-platform`), after turning on "Customize MFA Factors using Actions". That Action is not part of this repo |
| Step-up with a hardware security key on a real tenant | ⬜ **not yet run** |
| Custom DB connection on a real tenant via tunnel; MFA step-up for an external user | ⬜ **not yet run** |
| Native app on a simulator/device (JSX not compiled or run here) | ⬜ **not yet run** |

Management API field names for passkey options (`passkey_options.challenge_ui`, `progressive_enrollment_enabled`, `local_enrollment_enabled`) come from Terraform/Management API discussions, not a published schema page; the real tenant accepted them and returned the same values when read back. The React Native SDK's `authorize` signature differs between major versions, so the app passes `customScheme` in both positions. That part is still unconfirmed.

## Bonus items

Code written for both. Neither has been run on a device or real tenant yet (see Verification status).

### Bonus A: Native step-up app (`apps/native`)
React Native (Expo) app using `react-native-auth0`: Authorization Code + **PKCE** in the **system browser**, no client secret. The gated operation is **"Approve $250 payment"**. The app decodes the ID token, applies the same rule as the web app (`amr` has `mfa` **and** `last_mfa_at` is fresh; `apps/native/stepUp.js`, unit-tested), and if not satisfied sends a new `authorize` with `acr_values`. The Auth0 side (Action, factors) is reused unchanged. It does not share SSO with the web apps (a separate system-browser session), which the brief allows.
- **Known limit:** the check is a UX gate. The authoritative check for a money-moving call must be on the API (token carrying the MFA assurance). Not built.
- Needs a development build (native module), not Expo Go. Custom URL scheme for the callback; production should use universal/app links.

### Bonus B: External user store (`user-store/`, `tenant/custom-db/`)
Users live in a store I control (SQLite via `node:sqlite`, scrypt hashes) behind a small authenticated API. Auth0 reaches it through **Custom Database** scripts (`login`, `get_user`, plus `create`, `verify`, `change_password`, `delete` when import is off). `USER_STORE` in `tenant/.env` selects the mode:

| Mode | Users stored | Passkeys |
|---|---|---|
| `default` | Auth0 | yes |
| `external` (import off) | **only my store** | **no**: Auth0 requires import mode (or no custom DB) for passkeys |
| `external-import` (lazy migration) | my store, plus a copy in Auth0 after first login | yes |

The tension is the finding: "no user data in Auth0" and "passkeys" can't both hold with a custom database. Which one wins is a product decision, so I built both and documented it. In the external modes the setup script removes the apps from the default connection so there is no back door. Auth0's cloud must reach the store, so the demo uses an https tunnel.

### Why this design for the bonuses
Both reuse the core mechanism instead of building parallel ones: the native app is the same step-up protocol with a different client; the store plugs in under the same connection abstraction, so the Action, factors and apps don't change.

