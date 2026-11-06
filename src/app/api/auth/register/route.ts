import { NextResponse } from "next/server";
import { getCustomerByEmail, getCustomerByMobile } from "@/lib/auth/customers";
import { limitAttempts, readJson } from "@/lib/auth/guard";
import { hashPassword } from "@/lib/auth/password";
import { cleanName, identifierError, identifierFromBody, validatePassword } from "@/lib/auth/validation";
import {
  issueCode, otpConfigured, releaseCooldown, sendAccountExistsEmail, sendOtp,
  OTP_RESEND_COOLDOWN_MS, OTP_TTL_MS,
} from "@/lib/auth/otp";
import { otpAccepted } from "@/lib/auth/otpResponse";

/**
 * Step 1 of sign-up: validate, then send a six-digit code — by email when the
 * person signs up with an email address, by SMS when they use a mobile number.
 * No account is created yet; that happens in /api/auth/register/verify.
 *
 * The answer is the same whether or not the email / mobile already has an
 * account, so this endpoint can't be used to discover who is registered. An
 * existing email owner gets a "you already have an account" email instead of a
 * code; for an existing mobile nothing is sent (and nothing is charged).
 */
export async function POST(request: Request) {
  const limited = limitAttempts(request, "register", 10, 60 * 60 * 1000);
  if (limited) return limited;

  const body = await readJson(request);
  if (!body) return NextResponse.json({ error: "invalid_body" }, { status: 400 });

  const identifier = identifierFromBody(body);
  const name = cleanName(body.name);
  const passwordError = validatePassword(body.password);
  if (!identifier) return NextResponse.json({ error: identifierError(body) }, { status: 400 });
  if (!name) return NextResponse.json({ error: "invalid_name" }, { status: 400 });
  if (passwordError) return NextResponse.json({ error: passwordError }, { status: 400 });

  const failed = identifier.channel === "mobile" ? "sms_failed" : "email_failed";
  if (!otpConfigured(identifier.channel)) {
    console.error(
      identifier.channel === "mobile"
        ? "[otp] Cannot register by mobile: SMS sending is not configured (AWS_SMS_*, MSG91_* or TWILIO_* variables)."
        : "[otp] Cannot register: email sending is not configured (RESEND_API_KEY + ACCOUNT_EMAIL_FROM)."
    );
    return NextResponse.json({ error: failed }, { status: 503 });
  }

  // Hash first, so every branch below costs about the same time.
  const passwordHash = await hashPassword(body.password as string);
  const accepted = otpAccepted(identifier, OTP_TTL_MS / 1000, OTP_RESEND_COOLDOWN_MS / 1000);

  if (identifier.channel === "email") {
    const existing = await getCustomerByEmail(identifier.value);
    if (existing?.emailVerified) {
      await sendAccountExistsEmail(identifier.value, existing.name);
      return NextResponse.json(accepted);
    }
  } else if (await getCustomerByMobile(identifier.value)) {
    return NextResponse.json(accepted);
  }

  const issued = await issueCode({ identifier, name, passwordHash });
  if (issued.status === "limit") {
    return NextResponse.json(
      { error: "otp_limit", retryAfterSeconds: issued.retryAfterSeconds },
      { status: 429, headers: { "Retry-After": String(issued.retryAfterSeconds) } }
    );
  }
  if (issued.status === "cooldown") {
    // A code went out moments ago (double-click, page reload): don't send another.
    return NextResponse.json({ ...accepted, resendInSeconds: issued.retryAfterSeconds });
  }

  if (!(await sendOtp(identifier, name, issued.code))) {
    await releaseCooldown(identifier);
    return NextResponse.json({ error: failed }, { status: 502 });
  }
  return NextResponse.json(accepted);
}
