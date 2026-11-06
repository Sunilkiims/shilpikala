import { NextResponse } from "next/server";
import { limitAttempts, readJson, rejectCrossSite } from "@/lib/auth/guard";
import { identifierError, identifierFromBody } from "@/lib/auth/validation";
import {
  OTP_RESEND_COOLDOWN_MS, OTP_TTL_MS, reissueCode, releaseCooldown, sendOtpEmail,
} from "@/lib/auth/emailOtp";
import { otpAccepted } from "@/lib/auth/otpResponse";

/**
 * "Resend code" for the emailed code of an older, unconfirmed email account: a
 * fresh code replaces the old one (which stops working). One per minute, five
 * per hour. Mobile numbers resend through /api/auth/send-otp.
 */
export async function POST(request: Request) {
  const blocked = await rejectCrossSite(request);
  if (blocked) return blocked;
  const limited = limitAttempts(request, "otp-resend", 10, 60 * 60 * 1000);
  if (limited) return limited;

  const body = await readJson(request);
  const identifier = identifierFromBody(body);
  if (!identifier || identifier.channel !== "email") return NextResponse.json({ error: identifier ? "invalid_email" : identifierError(body) }, { status: 400 });

  const result = await reissueCode(identifier);
  const accepted = otpAccepted(identifier, OTP_TTL_MS / 1000, OTP_RESEND_COOLDOWN_MS / 1000);
  // Nothing pending (for instance it already has an account): same answer, nothing sent.
  if (result === "no_pending") return NextResponse.json(accepted);

  if (result.status === "cooldown" || result.status === "limit") {
    return NextResponse.json(
      { error: result.status === "cooldown" ? "cooldown" : "otp_limit", retryAfterSeconds: result.retryAfterSeconds },
      { status: 429, headers: { "Retry-After": String(result.retryAfterSeconds) } }
    );
  }
  if (!(await sendOtpEmail(identifier.value, result.name ?? "there", result.code))) {
    await releaseCooldown(identifier);
    return NextResponse.json({ error: "email_failed" }, { status: 502 });
  }
  return NextResponse.json(accepted);
}
