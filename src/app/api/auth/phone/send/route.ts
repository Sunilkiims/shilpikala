import { NextResponse } from "next/server";
import { limitAttempts, readJson } from "@/lib/auth/guard";
import { isPhoneLoginAvailable, issueAndSend, parsePhone, smsDisabledResponse } from "@/lib/auth/phoneHttp";

/**
 * Mobile sign-in / sign-up, step 1: text a six-digit code to the number.
 * The answer is the same whether or not the number has an account.
 */
export async function POST(request: Request) {
  if (!isPhoneLoginAvailable()) return smsDisabledResponse();
  const limited = limitAttempts(request, "phone-otp-send", 10, 60 * 60 * 1000);
  if (limited) return limited;

  const body = await readJson(request);
  const phone = parsePhone(body?.phone);
  if (!phone) return NextResponse.json({ error: "invalid_phone" }, { status: 400 });
  return issueAndSend(phone, "login");
}
