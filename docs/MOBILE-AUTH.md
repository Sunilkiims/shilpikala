# Mobile OTP + password sign-in

New customers create an account with an Indian mobile number that is verified by
an SMS code. They sign in with that number and a password, and reset a forgotten
password with another SMS code. Customers who registered with an email before this
change keep signing in with their email, and can add a mobile number in
**My Account → Profile Settings**.

## How it works

```
Sign-up      /register  ──send-otp──▶  /verify-otp  ──verify-otp──▶  /create-account  ──register──▶  signed in
             (mobile)      SMS code     (6 digits)     ticket cookie   (name, password)   account created

Reset        /forgot-password ──▶ /verify-otp ──▶ /reset-password ──▶ every session signed out ──▶ /login
Sign in      /login (mobile number or email + password, optional "keep me signed in for 30 days")
```

* **No account exists until the number is verified.** A correct code gives the browser a
  ticket (an HttpOnly, SameSite=Strict cookie, valid 10 minutes, single use, stored only
  as a SHA-256 hash). Creating the account consumes the ticket and inserts the customer in
  **one database transaction**; the same goes for setting a new password.
* **Codes**: 6 digits from `crypto.randomInt`, valid 5 minutes, used once, at most 5
  guesses each, a 60-second resend cooldown and at most 5 codes an hour per number and
  purpose. Only an **HMAC keyed with `AUTH_SECRET`** of each code is stored, so a stolen copy
  of the database alone is not enough to recover codes.
  A correct code is accepted by a single `UPDATE … WHERE verified_at IS NULL`, so two
  simultaneous submissions can never both succeed (no replay, no double sign-up).
* **Passwords**: Argon2id (64 MiB, 3 passes, 4 lanes) via the `argon2` package, verified with
  `argon2.verify()`. At least 8 characters, and common passwords or the person's own number
  or name are refused. Hashes from before this change (scrypt) still work and are
  upgraded to Argon2id automatically the next time that person signs in.
* **Sessions**: random 256-bit tokens in an HttpOnly, `SameSite=Lax` cookie (`Secure` in
  production); only their SHA-256 is stored and every request checks the database. With
  "keep me signed in" the cookie and session last 30 days; otherwise the cookie ends with the
  browser and the server-side session expires after a day. Every sign-in creates a new
  session and retires any token the browser already had. A password reset signs out every
  session.
* **No account enumeration where it matters**: sign-in gives the same answer for an unknown
  number and a wrong password; forgot-password gives the same answer (and the same timing:
  the SMS is sent after the response) whether or not the number is registered. Sign-up *does*
  say "already registered" so nobody waits for a code that will never come; the per-IP and
  per-number limits below stop that being used to check numbers in bulk.
* **Rate limits** (stored in PostgreSQL, shared by every server process):

  | Action | Per IP | Per number / account |
  |---|---|---|
  | Send a code | 10 / hour | 8 / hour (plus the 5-per-hour code cap) |
  | Check a code | 30 / 15 min | 10 / 15 min (plus 5 guesses per code) |
  | Sign in | 20 / 15 min | 10 wrong passwords / 15 min, then paused (not locked) |
  | Forgot password | 5 / hour | 3 / hour |
  | Create account, set new password | 10 / hour | — |

* **CSRF**: on top of SameSite cookies, every auth endpoint requires a JSON body and refuses
  requests whose `Origin` is another site (or `Sec-Fetch-Site: cross-site`).
* **Logs**: `auth_audit_log` records sign-ins, codes, resets and blocks with the IP and a
  masked number (`+91 ••••• •3210`); `sms_log` records every SMS attempt with AWS's message
  id or error. Neither ever holds a code, password or token.

## API

| Endpoint | Body | Notes |
|---|---|---|
| `POST /api/auth/send-otp` | `{ mobile, purpose }` — purpose `REGISTRATION`, `PASSWORD_RESET` or `ADD_MOBILE` | Omit `mobile` to resend to the current step's number. |
| `POST /api/auth/verify-otp` | `{ code, purpose }` (`mobile` optional) | Sets the ticket cookie; answers `{ next }`. |
| `POST /api/auth/register` | `{ name, password, confirmPassword }` | Needs the ticket. Creates the account, signs in. |
| `POST /api/auth/login` | `{ identifier, password, remember? }` | `identifier` = mobile number or email. |
| `POST /api/auth/forgot-password` | `{ identifier }` | Mobile → SMS code; email → reset link, as before. |
| `POST /api/auth/reset-password` | `{ password, confirmPassword }` | Needs the ticket (or `token` from an emailed link). |
| `POST /api/auth/logout` | — | |
| `GET /api/auth/me` | — | Name, email, masked-format mobile of the signed-in person. |

Every body is validated with Zod (`src/lib/auth/validation.ts`). Errors are short codes
(`invalid_code`, `expired`, `too_many_attempts`, `mobile_taken`, `rate_limited`, …) that the
forms translate (`src/components/forms/fields.tsx`).

## Where the code is

| Path | What |
|---|---|
| `src/app/(auth)/…` | The six pages: register, verify-otp, create-account, login, forgot-password, reset-password |
| `src/components/auth/` | The screens' forms and shared fields |
| `src/app/api/auth/…` | The endpoints above |
| `src/lib/auth/otp.ts` | Codes, attempts, tickets |
| `src/lib/auth/password.ts` | Argon2id, legacy scrypt, password rules |
| `src/lib/auth/session.ts`, `customers.ts` | Cookies, sessions, accounts |
| `src/lib/auth/guard.ts`, `src/lib/security/rateLimitStore.ts` | CSRF check, rate limits |
| `src/lib/auth/audit.ts` | Audit log |
| `src/lib/aws/sms.ts` | AWS End User Messaging SMS service |
| `src/lib/sms/send.ts` | Picks the provider, writes `sms_log` |
| `src/lib/db/migrations.ts` (`010_mobile_otp_auth`) | Tables |

### Database

Migration `010_mobile_otp_auth` adds `otp_verifications`, `sms_log`, `auth_audit_log` and
`rate_limits`, adds `ip`, `user_agent` and `persistent` to `sessions`, and `updated_at` to
`customers` (which got `mobile` and `mobile_verified` in `009_mobile_auth`). Migrations run
**automatically** when the app starts, under a lock, so there is nothing to run by hand; to
apply them before starting you can run `npm run db:migrate`. They only add tables and
columns, so existing customers, orders and sessions are untouched.

The project uses its own SQL migrations rather than Prisma. Moving the whole app to Prisma is
planned as a separate step (Prisma can adopt these tables as they are).

## Settings

Put these in `/var/www/shilpikala/.env.production` (the template in
`deploy/hostinger/env.production.template` lists them all). Nothing existing needs to change.

| Variable | Required | Value |
|---|---|---|
| `AUTH_SECRET` | **Yes** | 32+ random characters: `openssl rand -base64 48`. New servers get one from `setup-server.sh`; on an existing server add it by hand. |
| `SMS_PROVIDER` | Yes | `aws` |
| `AWS_REGION` | Yes | `ap-south-1` (Mumbai) |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Yes | The IAM user below. Server-side only; never exposed to the browser. |
| `AWS_SMS_SENDER_ID` | Yes | Your DLT-registered sender ID (header), or its ARN / a pool ID |
| `AWS_SMS_ENTITY_ID` | Yes | DLT principal entity ID |
| `AWS_SMS_TEMPLATE_ID` | Yes | DLT content template ID |
| `AWS_SMS_CONFIGURATION_SET` | No | For delivery events (CloudWatch / SNS / Firehose) |
| `AWS_SMS_DRY_RUN` | No | `true` = AWS validates each message but does not deliver or charge |
| `SMS_OTP_TEMPLATE` | No | Only if your DLT template wording differs (use `{code}` and `{minutes}`) |

Earlier names from the first version (`AWS_SMS_ORIGINATION_IDENTITY`, `AWS_SMS_IN_ENTITY_ID`,
`AWS_SMS_IN_TEMPLATE_ID`, `AWS_SMS_REGION`) still work.

Without the sender ID, entity ID and template ID, nothing is sent (India's DLT rules are never
bypassed) and the sign-up and reset forms say SMS is unavailable. Email customers are not
affected. Under `npm run dev` with no SMS settings, codes are printed in the terminal instead.

## AWS End User Messaging setup

1. **DLT registration (India)** on a DLT portal (Jio, Airtel, Vodafone Idea, BSNL…):
   * your business → **entity ID**;
   * a 6-character **sender ID** header (e.g. `SHLPKL`);
   * this **content template**, category *Service Implicit*, linked to the header:

     `{#var#} is your ShilpiKala verification code. It expires in {#var#} minutes. Never share it with anyone.`

     → **template ID**. The SMS must match it word for word or carriers drop it.
2. **AWS console → AWS End User Messaging SMS**, region **Asia Pacific (Mumbai)**:
   * *Configurations → Sender IDs → Request sender ID*: country India, your header, and enter
     the DLT entity ID and template ID when asked.
   * *Account settings*: **request production access** and raise the **monthly spend limit**
     (new accounts start in the SMS sandbox with a small limit; sandbox accounts can only text
     numbers added under *Verified destination numbers*, which is handy for testing).
   * Optional: create a *configuration set* with an event destination to record delivery
     receipts; put its name in `AWS_SMS_CONFIGURATION_SET`.
3. **IAM**: create a user `shilpikala-sms` with only this policy, then create an access key
   for it:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Effect": "Allow",
       "Action": "sms-voice:SendTextMessage",
       "Resource": "*"
     }]
   }
   ```

   (To restrict further, replace `*` with your sender ID's ARN and, if used, the configuration
   set's ARN.)
4. **Test before going live**: set `AWS_SMS_DRY_RUN=true`, restart, and register with your own
   number. The server log should say AWS validated the message, and `sms_log` shows
   `DRY_RUN`. Then set it to `false`. While still in the sandbox, add your own number as a
   verified destination and do a real sign-up.

If AWS refuses a message, the reason and a hint (sandbox, permissions, spend limit, wrong
sender ID) are in the server log, and `sms_log` has the error code:

```
sudo -u postgres psql shilpikala -c "SELECT created_at, purpose, status, error_code FROM sms_log ORDER BY id DESC LIMIT 20"
```

## Deploying on the Hostinger VPS

1. Generate the key and add the settings above to `/var/www/shilpikala/.env.production`:
   `echo "AUTH_SECRET=$(openssl rand -base64 48 | tr -d '\n')" >> /var/www/shilpikala/.env.production`
   then edit the file to fill in the AWS values (`nano /var/www/shilpikala/.env.production`).
2. Deploy as usual: `bash /var/www/shilpikala/deploy/hostinger/deploy.sh`. It installs the new
   packages (`argon2` ships ready-built for Linux x64, so no compiler is needed), builds, and
   restarts. The database changes apply on start.
3. Check: open `/register` and sign up with your own number; then `/login`, `/forgot-password`.
4. `sudo -u shilpikala pm2 logs shilpikala --lines 50` shows any `[sms]` or `[otp]` problem.

**Redis is not needed.** Rate limits and code limits live in PostgreSQL, which already runs on
the server, so they hold across restarts and across several app processes.

**Backups**: the nightly `backup-db.sh` dumps the whole database, so the new tables are
included automatically. To keep the audit and SMS logs from growing for ever, you can prune
them occasionally, e.g. keep 180 days:

```
sudo -u postgres psql shilpikala -c "DELETE FROM auth_audit_log WHERE created_at < now() - interval '180 days'; DELETE FROM sms_log WHERE created_at < now() - interval '180 days';"
```

## Production checklist

- [ ] `AUTH_SECRET` set (32+ random characters) and kept out of git
- [ ] `SITE_URL` / `NEXT_PUBLIC_SITE_URL` are the real `https://` address (cookies are `Secure` in production)
- [ ] DLT entity, sender ID and template approved; template wording matches exactly
- [ ] AWS: sender ID registered in Mumbai, production access granted, spend limit raised
- [ ] IAM user has only `sms-voice:SendTextMessage`; its key is only in `.env.production`
- [ ] `AWS_SMS_DRY_RUN=false` after testing
- [ ] Real sign-up, sign-in, wrong-password and password-reset tested with your own number
- [ ] nginx still sets `X-Forwarded-For` itself (it does in `nginx.conf.template`), so IP limits can't be dodged
- [ ] Nightly backups running (`ls -lh /var/backups/shilpikala`) and copied off the server weekly
- [ ] Check `auth_audit_log` now and then for bursts of `rate_limited` or `login` failures
