import { NextResponse } from "next/server";
import { audit } from "@/lib/auth/audit";
import { authenticate, createSession, isAccountVerified } from "@/lib/auth/customers";
import { failureLimitReached, limitByIpAndSubject, readJson, recordFailure, rejectCrossSite, tooMany } from "@/lib/auth/guard";
import { issueCodeForExistingAccount, releaseCooldown, sendOtpEmail, OTP_RESEND_COOLDOWN_MS, OTP_TTL_MS } from "@/lib/auth/emailOtp";
import { sessionCookieHeader, sessionTokenFromRequest } from "@/lib/auth/session";
import { cleanIdentifier, loginSchema, parse, withIdentifier } from "@/lib/auth/validation";

const WINDOW = 15 * 60 * 1000;
const PER_IP = { limit: 20, windowMs: WINDOW };
/** Wrong passwords for one account (from anywhere) before it is paused. */
const PER_ACCOUNT_FAILURES = { limit: 10, windowMs: WINDOW };

/**
 * Sign in with a mobile number (or, for older accounts, an email) and password.
 * "Remember me" keeps the session for 30 days; otherwise it ends with the
 * browser session. The answer for "no such account" and "wrong password" is
 * the same.
 */
export async function POST(request: Request) {
  const blocked = await rejectCrossSite(request);
  if (blocked) return blocked;

  const limited = await limitByIpAndSubject(request, "login", PER_IP);
  if (limited) return limited;

  const parsed = parse(loginSchema, withIdentifier(await readJson(request)));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { password, remember } = parsed.data;

  // Something that is neither a valid email nor a mobile still goes through a
  // (failing) password check, so it answers like any other wrong sign-in.
  const identifier = cleanIdentifier(parsed.data.identifier) ?? { channel: "email" as const, value: "invalid@invalid.invalid" };
  const failureKey = `login-fail:${identifier.value}`;
  const wait = await failureLimitReached(failureKey, PER_ACCOUNT_FAILURES);
  if (wait) {
    await audit(request, "rate_limited", "blocked", { subject: identifier.value, detail: { bucket: "login", by: "subject" } });
    return tooMany(wait);
  }

  const customer = await authenticate(identifier, password);
  if (!customer) {
    await recordFailure(failureKey, PER_ACCOUNT_FAILURES);
    await audit(request, "login", "failure", { subject: identifier.value, detail: { reason: "invalid_credentials" } });
    return NextResponse.json({ error: "invalid_credentials" }, { status: 401 });
  }

  // Older email accounts that never confirmed their address get an emailed
  // code instead of a session. Only someone who knows the password triggers it.
  if (!isAccountVerified(customer) && customer.email) {
    const email = customer.email;
    const issued = await issueCodeForExistingAccount(email);
    const pending = {
      error: "email_not_verified",
      channel: "email",
      email,
      expiresInSeconds: OTP_TTL_MS / 1000,
      resendInSeconds: OTP_RESEND_COOLDOWN_MS / 1000,
    };
    if (issued?.status === "issued") {
      if (!(await sendOtpEmail(email, issued.name, issued.code))) {
        await releaseCooldown({ channel: "email", value: email });
        return NextResponse.json({ error: "email_failed" }, { status: 502 });
      }
    } else if (issued?.status === "cooldown") {
      pending.resendInSeconds = issued.retryAfterSeconds;
    } else if (issued?.status === "limit") {
      return NextResponse.json({ error: "otp_limit", retryAfterSeconds: issued.retryAfterSeconds }, { status: 429 });
    }
    return NextResponse.json(pending, { status: 403 });
  }
  if (!isAccountVerified(customer)) return NextResponse.json({ error: "invalid_credentials" }, { status: 401 });

  // A new session for every sign-in; any session token the browser already had is retired.
  const session = await createSession(customer.id, { persistent: remember, request, replaces: sessionTokenFromRequest(request) });
  await audit(request, "login", "success", { customerId: customer.id, subject: identifier.value, detail: { remember } });
  const response = NextResponse.json({ customer });
  response.headers.append("Set-Cookie", sessionCookieHeader(session, { persistent: remember }));
  return response;
}
