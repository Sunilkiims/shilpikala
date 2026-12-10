import { NextResponse } from "next/server";
import { createSession, getCustomerById } from "@/lib/auth/customers";
import { limitAttempts, readJson } from "@/lib/auth/guard";
import { sessionCookieHeader } from "@/lib/auth/session";
import { createSignupTicket, findCustomerIdByVerifiedPhone, verifyPhoneCode } from "@/lib/auth/phoneOtp";
import { isPhoneLoginAvailable, parsePhone, PHONE_VERIFY_STATUS, smsDisabledResponse } from "@/lib/auth/phoneHttp";

/**
 * Mobile sign-in, step 2. A correct code either signs in the account that owns
 * this (verified) number, or — for a new number — returns a short-lived ticket
 * to finish sign-up with a name and email (/api/auth/phone/complete).
 */
export async function POST(request: Request) {
  if (!isPhoneLoginAvailable()) return smsDisabledResponse();
  const limited = limitAttempts(request, "phone-otp-verify", 30, 15 * 60 * 1000);
  if (limited) return limited;

  const body = await readJson(request);
  const phone = parsePhone(body?.phone);
  const code = typeof body?.code === "string" ? body.code.trim() : "";
  if (!phone) return NextResponse.json({ error: "invalid_phone" }, { status: 400 });
  if (!/^\d{6}$/.test(code)) return NextResponse.json({ error: "invalid_code" }, { status: 400 });

  const result = await verifyPhoneCode(phone, "login", code);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: PHONE_VERIFY_STATUS[result.error] });

  const customerId = await findCustomerIdByVerifiedPhone(phone);
  if (customerId) {
    const customer = await getCustomerById(customerId);
    const response = NextResponse.json({ status: "signed_in", customer });
    response.headers.append("Set-Cookie", sessionCookieHeader(await createSession(customerId)));
    return response;
  }
  return NextResponse.json({ status: "signup_required", signupToken: await createSignupTicket(phone), phone });
}
