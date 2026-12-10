import { NextResponse } from "next/server";
import { limitAttempts, readJson } from "@/lib/auth/guard";
import { getCustomerFromRequest } from "@/lib/auth/session";
import { findCustomerIdByVerifiedPhone } from "@/lib/auth/phoneOtp";
import { isPhoneLoginAvailable, issueAndSend, parsePhone, smsDisabledResponse } from "@/lib/auth/phoneHttp";

/** Account settings: text a code to prove a mobile number before it can be used to sign in. */
export async function POST(request: Request) {
  if (!isPhoneLoginAvailable()) return smsDisabledResponse();
  const customer = await getCustomerFromRequest(request);
  if (!customer) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const limited = limitAttempts(request, "phone-link-send", 10, 60 * 60 * 1000);
  if (limited) return limited;

  const body = await readJson(request);
  const phone = parsePhone(body?.phone);
  if (!phone) return NextResponse.json({ error: "invalid_phone" }, { status: 400 });

  const owner = await findCustomerIdByVerifiedPhone(phone);
  if (owner === customer.id) return NextResponse.json({ error: "phone_already_verified" }, { status: 409 });
  if (owner) return NextResponse.json({ error: "phone_taken" }, { status: 409 });
  return issueAndSend(phone, "link", customer.id);
}
