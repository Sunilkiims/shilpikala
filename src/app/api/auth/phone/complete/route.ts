import { NextResponse } from "next/server";
import { createAuthToken } from "@/lib/auth/customers";
import { limitAttempts, readJson } from "@/lib/auth/guard";
import { sessionCookieHeader } from "@/lib/auth/session";
import { cleanEmail, cleanName } from "@/lib/auth/validation";
import { completePhoneSignup } from "@/lib/auth/phoneOtp";
import { isPhoneLoginAvailable, smsDisabledResponse } from "@/lib/auth/phoneHttp";
import { emailLink } from "@/lib/config/emailLinks";
import { senderFor } from "@/lib/email/config";
import { deliver } from "@/lib/email/outbox";
import { verifyEmailEmail } from "@/lib/email/templates";

/**
 * Mobile sign-up, step 3: the number is already verified (signup ticket), so
 * create the account with a name and email and sign the person in. A link to
 * confirm the email address is sent (best effort).
 */
export async function POST(request: Request) {
  if (!isPhoneLoginAvailable()) return smsDisabledResponse();
  const limited = limitAttempts(request, "phone-signup", 10, 60 * 60 * 1000);
  if (limited) return limited;

  const body = await readJson(request);
  if (!body || typeof body.signupToken !== "string" || !body.signupToken) {
    return NextResponse.json({ error: "invalid_or_expired_token" }, { status: 400 });
  }
  const name = cleanName(body.name);
  const email = cleanEmail(body.email);
  if (!name) return NextResponse.json({ error: "invalid_name" }, { status: 400 });
  if (!email) return NextResponse.json({ error: "invalid_email" }, { status: 400 });

  const result = await completePhoneSignup({ token: body.signupToken, name, email });
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error === "email_taken" ? "email_taken_link_phone" : result.error },
      { status: result.error === "email_taken" ? 409 : 400 }
    );
  }

  if (result.created) {
    try {
      const token = await createAuthToken(result.customer.id, "verify-email");
      await deliver({
        kind: "verify-email",
        key: `verify-email:${result.customer.id}:${token.slice(0, 12)}`,
        to: result.customer.email,
        from: senderFor("account"),
        ...verifyEmailEmail(result.customer.name, emailLink(`/account/verify-email?token=${encodeURIComponent(token)}`)),
        customerId: result.customer.id,
      });
    } catch (error) {
      console.error("[phone-signup] Could not send the email confirmation link:", (error as Error).message);
    }
  }

  const response = NextResponse.json({ status: "signed_in", customer: result.customer }, { status: result.created ? 201 : 200 });
  response.headers.append("Set-Cookie", sessionCookieHeader(result.sessionToken));
  return response;
}
