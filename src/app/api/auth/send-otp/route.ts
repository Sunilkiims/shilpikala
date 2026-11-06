import { NextResponse } from "next/server";
import { audit } from "@/lib/auth/audit";
import { getCustomerByMobile } from "@/lib/auth/customers";
import { limitByIpAndSubject, readJson, rejectCrossSite } from "@/lib/auth/guard";
import { issueAndSend, otpSentResponse, sendFailureResponse, startPasswordReset, otpServiceUnavailable } from "@/lib/auth/otpFlow";
import { getCustomerFromRequest, otpFlowFromRequest } from "@/lib/auth/session";
import { parse, sendOtpSchema } from "@/lib/auth/validation";
import { smsOtpAvailable } from "@/lib/sms/send";

const HOUR = 60 * 60 * 1000;

/**
 * Sends (or re-sends) a 6-digit code by SMS.
 *   { mobile, purpose: "REGISTRATION" }   step 1 of sign-up
 *   { mobile, purpose: "PASSWORD_RESET" } same as /api/auth/forgot-password
 *   { mobile, purpose: "ADD_MOBILE" }     signed in: add a number to the account
 * `mobile` may be omitted to resend to the number of the current OTP step.
 */
export async function POST(request: Request) {
  const blocked = await rejectCrossSite(request);
  if (blocked) return blocked;

  const unavailable = otpServiceUnavailable();
  if (unavailable) return unavailable;

  const parsed = parse(sendOtpSchema, await readJson(request));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { purpose } = parsed.data;
  const flow = otpFlowFromRequest(request);
  const mobile = parsed.data.mobile ?? (flow?.purpose === purpose ? flow.mobile : undefined);
  if (!mobile) return NextResponse.json({ error: "invalid_mobile" }, { status: 400 });

  const limited = await limitByIpAndSubject(request, "send-otp", { limit: 10, windowMs: HOUR }, {
    value: mobile,
    limit: { limit: 8, windowMs: HOUR },
  });
  if (limited) return limited;

  if (!smsOtpAvailable()) {
    console.error("[otp] SMS sending is not configured (AWS_SMS_*, MSG91_* or TWILIO_* variables).");
    return NextResponse.json({ error: "sms_failed" }, { status: 503 });
  }

  if (purpose === "PASSWORD_RESET") return startPasswordReset(request, mobile);

  let customerId: number | null = null;
  if (purpose === "ADD_MOBILE") {
    const customer = await getCustomerFromRequest(request);
    if (!customer) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    if (customer.mobile) return NextResponse.json({ error: "has_mobile" }, { status: 409 });
    customerId = customer.id;
  }

  // Sign-up says plainly when a number is already registered (so nobody waits
  // for a code that will never come); the limits above stop this being used to
  // check numbers in bulk. Sign-in and password reset never reveal it.
  if (await getCustomerByMobile(mobile)) {
    await audit(request, "otp_skipped", "failure", { customerId, subject: mobile, detail: { purpose, reason: "registered" } });
    return NextResponse.json({ error: "mobile_taken" }, { status: 409 });
  }

  const outcome = await issueAndSend(request, { purpose, mobile, customerId });
  if (outcome.status !== "sent") return sendFailureResponse(outcome);
  return otpSentResponse(mobile, purpose, outcome.resendInSeconds);
}
