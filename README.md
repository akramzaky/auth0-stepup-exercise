# Auth0 step-up exercise

Two web apps share one login. Users sign in once with a **passkey or a password**. Moving between the apps needs no second login, but **transferring funds always needs a recent second factor**, even for someone already signed in.

## At a glance

| What the brief asked for | Result |
|---|---|
| Sign in with a passkey or a password | ✅ Works on a real Auth0 tenant |
| Single sign-on (SSO) between the two apps | ✅ Works in both directions |
| Step-up for one sensitive operation, no email factor | ✅ Works with an authenticator app and with Touch ID |
| Bonus A: native app | 🟡 Code written, not run on a device |
| Bonus B: external user store | ✅ Password mode works on a real tenant. Passkey mode is written, not run |

**The sensitive operation is "Transfer funds".** I chose it because everyone understands why you should prove it's you before money moves. The transfer is simulated.

## How it works for the user

1. They sign in to the **Baseline App** with a passkey or a password.
2. They open the **Sensitive App** and are already signed in.
3. They click **Transfer funds**. Auth0 asks for a second factor, but not for their password or passkey again.
4. They can make transfers for the next 5 minutes (the default, set in one place). After that, they're asked again.

**What happens at step 3:** Auth0 asks for the second factor, and the app decides whether to allow the transfer.

```mermaid
flowchart TD
    A["User clicks Transfer funds"] --> B{{"App: recent second factor?"}}
    B -- Yes --> F["Transfer page opens"]
    B -- No --> C["Auth0 asks for a second factor"]
    C --> D["Auth0 returns signed proof, with the time"]
    D --> E{{"App: is the proof valid and recent?"}}
    E -- Yes --> F
    E -- No --> G["Transfer refused"]
```

The app checks again when the transfer is submitted. If the proof has expired by then, the user goes back to Auth0.

## Key decisions

### 1. Ask for a second factor only when it matters
- **Chose:** the app requests MFA for the transfer only. An Auth0 Action handles that request.
- **Instead of:** requiring MFA at every login.
- **Why:** it puts the friction where the risk is. Everyday sign-in stays quick.
- **Trade-off:** each sensitive operation has to be protected on purpose.

### 2. Make the proof expire
- **Chose:** a 5-minute limit, checked by both Auth0 and the app.
- **Instead of:** accepting any second factor used during the session.
- **Why:** Auth0's token says that MFA happened, but not when. Without a time limit, one check could unlock transfers for the whole session.
- **Trade-off:** I had to add a signed timestamp to the token, and people are asked more often.

### 3. If anything is unclear, refuse
- **Chose:** the app checks the signed token itself, both when the page opens and when the transfer is submitted.
- **Instead of:** trusting that the user came back from Auth0.
- **Why:** when I removed the Auth0 Action as a test, the app refused the transfer instead of letting it through.
- **Trade-off:** if Auth0 is set up wrongly, real users are blocked too.

### 4. Treat a passkey as sign-in, not as step-up
- **Chose:** passkey users still complete a second factor before a transfer.
- **Instead of:** letting a passkey login count for both.
- **Why:** the brief asks for a step-up even in an active session, and this is Auth0's default.
- **Trade-off:** passkeys are already strong, so this may be too much friction for low-risk actions. I'd want to test that with users.

### 5. Offer strong factors, with a fallback
- **Chose:** authenticator app codes, Touch ID and security keys.
- **Instead of:** SMS, push or email. The brief rules out email, and SMS is weaker and needs a phone provider.
- **Why:** Touch ID and security keys resist phishing, and codes work on almost any phone.
- **Trade-off:** the user picks the factor. For large payments, I'd have the policy choose.

## What building it taught me

1. **Turning a factor on doesn't mean people will use it.** Touch ID was enabled, but Auth0 never offered it to me during testing. I had to trigger the setup with a temporary Action. If users aren't offered a factor, they can't adopt it.
2. **"MFA happened" isn't enough.** For a sensitive operation, *when* it happened matters just as much.
3. **Passkeys and a fully external user store conflict.** Auth0 needs a copy of the user before it can offer passkeys. Choosing between them is a product decision, not only a technical one.

## What I'd do for production

**First: security**
- Tie each approval to one payment: this amount, to this person.
- Enforce the check in the API that moves the money, not only in the web app.
- Require a phishing-resistant factor for large transfers.

**Next: user experience**
- Offer second-factor setup before people need it, not in the middle of a payment.
- Design account recovery for lost devices.
- Keep the form filled in when someone has to step up again.

**Then: operations**
- Manage the tenant with Terraform, with separate development and production environments.
- Automate the browser tests, including passkeys.
- Sign users out of every app at once.

**What I'd measure:** step-up completion rate, where people drop off when setting up a factor, and how often they need account recovery.

**Questions I'd want answered first:** How long should approval last for each type of operation? Should a passkey be enough for low-value ones?

## Bonus items

**B works on a real tenant in its main mode. A is written but hasn't been run on a device.**

- **A. Native app** (`apps/native`): a React Native app that asks for step-up before "Approve $250 payment". It uses the same Auth0 Action as the web apps.
- **B. External user store** (`user-store`, `tenant/custom-db`): keeps users in a database I control. Auth0 still runs the login page and MFA, but asks my database to check each password. Neither app needed a code change.
  - **Password mode (tested):** my database checks the password at every sign-in. Auth0 keeps a basic user record, but not the password. Passkeys aren't available.
  - **Passkey mode (not run):** Auth0 imports the user at first sign-in, including a password hash, so passkeys can work.
  - **The product question:** which matters more to the customer, keeping credentials in their own database or offering passkeys?

## Where and how I used AI tools

I used Claude (Claude Code) throughout this exercise.

- **What AI did:** It wrote the first draft of the apps, the Auth0 Action, the setup script, the tests and the docs, including this README. It also helped me diagnose errors, wrote most of the fixes, and explained the concepts as I went.
- **What I did:** I created and configured the Auth0 tenant, ran the setup, and tested the flows by hand. With AI's guidance, I also changed the Sensitive App so users only see their own transfers, and checked it with two accounts.
- **What real testing caught:** The automated tests passed, but the real tenant showed two problems they had missed. The setup script needed two more permissions, and Auth0 signed tokens with a different method (HS256) from the one the app expected (RS256). Both are fixed. Later, running Bonus B corrected my assumption that Auth0 would keep no record of an external user.

## What was tested

**On a real Auth0 tenant, by hand (Safari on a Mac)**
- Password login, passkey login, and SSO in both directions
- Step-up with an authenticator app and with Touch ID
- An expired step-up, a wrong code, and opening the transfer link directly: each one was challenged or refused
- Auth0 Action removed: the app refused the transfer
- Users in my own database (Bonus B, password mode): login, a refused wrong password, SSO, and step-up with an authenticator app

**Automatically**
- 30 tests cover the step-up rules, the setup script (against a mock of Auth0) and the external user store. All pass.

**Not tested yet**
- Step-up with a physical security key
- Bonus A on a device, and Bonus B's passkey mode

## Run it yourself

You need Node 22.5 or later and a free Auth0 tenant.

1. Install the packages and create your settings file:

   ```bash
   npm install
   cp tenant/.env.example tenant/.env
   ```

2. Add your Auth0 domain and credentials to `tenant/.env`. The file lists the permissions needed.
3. Configure the tenant. It's safe to run this more than once:

   ```bash
   npm run setup:tenant
   ```

4. Start each app in its own terminal:

   ```bash
   npm run baseline
   npm run sensitive
   ```

5. Open http://localhost:3000 (Baseline App) and http://localhost:3001 (Sensitive App).

To run the tests, use `npm test`.

## Where to find things

| Looking for | Go to |
|---|---|
| The step-up rule in Auth0 | `tenant/step-up-mfa.action.js` |
| The check inside the app | `apps/sensitive/server.js` |
| The Auth0 tenant configuration | `tenant/setup.mjs` |
| Build steps, Dashboard steps and technical notes | [`docs/BUILD_GUIDE.md`](docs/BUILD_GUIDE.md) |
