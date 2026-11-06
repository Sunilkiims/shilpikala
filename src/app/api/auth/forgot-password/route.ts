import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { audit } from "@/lib/auth/audit";
import { createAuthToken, getCustomerByEmail } from "@/lib/auth/customers";
import { limitByIpAndSubject, readJson, rejectCrossSite } from "@/lib/auth/guard";
import { afterResponse, startPasswordReset, otpServiceUnavailable } from "@/lib/auth/otpFlow";
import { cleanIdentifier, forgotPasswordSchema, identifierError, parse, withIdentifier } from "@/lib/auth/validation";
import { emailLink } from "@/lib/config/emailLinks";
import { senderFor } from "@/lib/email/config";
import { deliver } from "@/lib/email/outbox";
import { passwordResetEmail } from "@/lib/email/templates";
import { smsOtpAvailable } from "@/lib/sms/send";

const HOUR = 60 * 60 * 1000;

/**
 * Forgot password. A mobile number gets an SMS code (then /verify-otp →
 * /reset-password); an email address gets a reset link, as before.
 * The answer never says whether the number or address has an account.
 */
export async function POST(request: Request) {
  const blocked = await rejectCrossSite(request);
  if (blocked) return blocked;

  const body = withIdentifier(await readJson(request));
  const parsed = parse(forgotPasswordSchema, body);
  const identifier = parsed.ok ? cleanIdentifier(parsed.data.identifier) : null;
  if (!identifier) return NextResponse.json({ error: identifierError(body) }, { status: 400 });

  const limited = await limitByIpAndSubject(request, "forgot-password", { limit: 5, windowMs: HOUR }, {
    value: identifier.value,
    limit: { limit: 3, windowMs: HOUR },
  });
  if (limited) return limited;

  if (identifier.channel === "mobile") {
    const unavailable = otpServiceUnavailable();
    if (unavailable) return unavailable;
    if (!smsOtpAvailable()) return NextResponse.json({ error: "sms_failed" }, { status: 503 });
    return startPasswordReset(request, identifier.value);
  }

  const email = identifier.value;
  const customer = await getCustomerByEmail(email);
  if (customer?.email) {
    const to = customer.email;
    await afterResponse(async () => {
      const token = await createAuthToken(customer.id, "reset-password");
      await deliver({
        kind: "password-reset",
        key: `password-reset:${customer.id}:${randomUUID()}`,
        to,
        from: senderFor("account"),
        ...passwordResetEmail(emailLink(`/account/reset-password?token=${token}`)),
        customerId: customer.id,
      }).catch((error) => console.error("[email] Password reset email failed:", error));
    });
  }
  await audit(request, "password_reset", "success", { customerId: customer?.id, subject: email, detail: { step: "requested", channel: "email" } });
  return NextResponse.json({ ok: true, channel: "email" });
}
