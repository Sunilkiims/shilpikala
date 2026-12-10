import { NextResponse } from "next/server";
import { getCustomerById } from "@/lib/auth/customers";
import { limitAttempts, readJson } from "@/lib/auth/guard";
import { getCustomerFromRequest } from "@/lib/auth/session";
import { linkVerifiedPhone, verifyPhoneCode } from "@/lib/auth/phoneOtp";
import { isPhoneLoginAvailable, parsePhone, PHONE_VERIFY_STATUS, smsDisabledResponse } from "@/lib/auth/phoneHttp";

/** Account settings: a correct code makes the number this account's verified sign-in number. */
export async function POST(request: Request) {
  if (!isPhoneLoginAvailable()) return smsDisabledResponse();
  const customer = await getCustomerFromRequest(request);
  if (!customer) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const limited = limitAttempts(request, "phone-link-verify", 30, 15 * 60 * 1000);
  if (limited) return limited;

  const body = await readJson(request);
  const phone = parsePhone(body?.phone);
  const code = typeof body?.code === "string" ? body.code.trim() : "";
  if (!phone) return NextResponse.json({ error: "invalid_phone" }, { status: 400 });
  if (!/^\d{6}$/.test(code)) return NextResponse.json({ error: "invalid_code" }, { status: 400 });

  const result = await verifyPhoneCode(phone, "link", code, customer.id);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: PHONE_VERIFY_STATUS[result.error] });

  if ((await linkVerifiedPhone(customer.id, phone)) === "phone_taken") {
    return NextResponse.json({ error: "phone_taken" }, { status: 409 });
  }
  return NextResponse.json({ customer: await getCustomerById(customer.id) });
}
