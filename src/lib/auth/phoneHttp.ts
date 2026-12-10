import { NextResponse } from "next/server";
import { issuePhoneCode, phoneOtpTtlMs, releasePhoneCooldown, PHONE_OTP_RESEND_COOLDOWN_MS, type PhonePurpose } from "@/lib/auth/phoneOtp";
import { defaultCountryCode, isSmsOtpEnabled } from "@/lib/sms/config";
import { maskPhone, normalizePhone } from "@/lib/sms/phone";
import { sendOtpSms } from "@/lib/sms/send";

/** Shared by the sign-in and the "verify my number" endpoints. */

export function smsDisabledResponse(): NextResponse {
  return NextResponse.json({ error: "phone_login_disabled" }, { status: 404 });
}

export function parsePhone(value: unknown): string | null {
  return normalizePhone(value, defaultCountryCode());
}

export const isPhoneLoginAvailable = isSmsOtpEnabled;

/** Issues a code (respecting cooldown / hourly cap) and sends it by SMS. */
export async function issueAndSend(phone: string, purpose: PhonePurpose, customerId?: number): Promise<NextResponse> {
  const accepted = {
    status: "otp_sent",
    phone,
    maskedPhone: maskPhone(phone),
    expiresInSeconds: phoneOtpTtlMs() / 1000,
    resendInSeconds: PHONE_OTP_RESEND_COOLDOWN_MS / 1000,
  };
  const issued = await issuePhoneCode({ phone, purpose, customerId });
  if (issued.status === "limit") {
    return NextResponse.json(
      { error: "otp_limit", retryAfterSeconds: issued.retryAfterSeconds },
      { status: 429, headers: { "Retry-After": String(issued.retryAfterSeconds) } }
    );
  }
  if (issued.status === "cooldown") {
    return NextResponse.json({ error: "cooldown", retryAfterSeconds: issued.retryAfterSeconds }, { status: 429 });
  }
  const sent = await sendOtpSms(phone, issued.code, purpose);
  if (!sent.ok) {
    await releasePhoneCooldown(phone, purpose);
    if (sent.error === "daily_limit") return NextResponse.json({ error: "sms_unavailable" }, { status: 503 });
    return NextResponse.json({ error: "sms_failed" }, { status: 502 });
  }
  return NextResponse.json(accepted);
}

export const PHONE_VERIFY_STATUS = { invalid_code: 400, expired: 400, too_many_attempts: 429 } as const;
