import { after, NextResponse } from "next/server";
import { audit } from "@/lib/auth/audit";
import { authSecretProblem } from "@/lib/auth/secret";
import { getCustomerByMobile } from "@/lib/auth/customers";
import { maskMobile } from "@/lib/auth/mobile";
import {
  issueOtp, releaseOtpCooldown, OTP_RESEND_COOLDOWN_MS, OTP_TTL_MS, type OtpPurpose,
} from "@/lib/auth/otp";
import { otpFlowCookieHeader } from "@/lib/auth/session";
import { sendOtpSms } from "@/lib/sms/send";

export type SendOutcome =
  | { status: "sent"; resendInSeconds: number }
  | { status: "cooldown" | "limit"; retryAfterSeconds: number }
  | { status: "failed" };

/** Issues a code and sends it by SMS now, so a delivery failure can be reported. */
export async function issueAndSend(
  request: Request,
  input: { purpose: OtpPurpose; mobile: string; customerId?: number | null }
): Promise<SendOutcome> {
  const issued = await issueOtp(input);
  if (issued.status !== "issued") return issued;
  const sent = await sendOtpSms(input.mobile, issued.code, OTP_TTL_MS / 60000, input.purpose);
  if (!sent) {
    await releaseOtpCooldown(input.purpose, input.mobile);
    await audit(request, "otp_send_failed", "failure", { customerId: input.customerId, subject: input.mobile, detail: { purpose: input.purpose } });
    return { status: "failed" };
  }
  await audit(request, "otp_sent", "success", { customerId: input.customerId, subject: input.mobile, detail: { purpose: input.purpose } });
  return { status: "sent", resendInSeconds: OTP_RESEND_COOLDOWN_MS / 1000 };
}

/**
 * Runs `task` after the response has gone out, so how long it takes (an SMS
 * round trip) can't hint at anything. Tests run it inline.
 */
export async function afterResponse(task: () => Promise<unknown>): Promise<void> {
  const run = () => task().catch((error) => console.error("[auth] background task failed:", (error as Error).message));
  if (process.env.VITEST) {
    await run();
    return;
  }
  try {
    after(run);
  } catch {
    void run(); // outside a request (scripts)
  }
}

/** The "code sent" answer: masked number, timers, and the cookie that carries the step. */
export function otpSentResponse(
  mobile: string,
  purpose: OtpPurpose,
  resendInSeconds = OTP_RESEND_COOLDOWN_MS / 1000,
  extra: Record<string, unknown> = {}
): NextResponse {
  const now = Date.now();
  const body = {
    status: "otp_sent",
    purpose,
    mobile: maskMobile(mobile),
    expiresInSeconds: OTP_TTL_MS / 1000,
    resendInSeconds,
    ...extra,
  };
  const response = NextResponse.json(body);
  response.headers.append(
    "Set-Cookie",
    otpFlowCookieHeader({ mobile, purpose, expiresAt: now + OTP_TTL_MS, resendAt: now + resendInSeconds * 1000 })
  );
  return response;
}

export function sendFailureResponse(outcome: Exclude<SendOutcome, { status: "sent" }>): NextResponse {
  if (outcome.status === "failed") return NextResponse.json({ error: "sms_failed" }, { status: 502 });
  return NextResponse.json(
    { error: outcome.status === "cooldown" ? "cooldown" : "otp_limit", retryAfterSeconds: outcome.retryAfterSeconds },
    { status: 429, headers: { "Retry-After": String(outcome.retryAfterSeconds) } }
  );
}

/**
 * Password reset by SMS. The answer is identical whether or not the number has
 * an account, and the SMS is sent after the response, so neither the reply nor
 * its timing reveals who is registered. Cooldowns and hourly caps still apply
 * (silently) to real accounts.
 */
export async function startPasswordReset(request: Request, mobile: string): Promise<NextResponse> {
  const customer = await getCustomerByMobile(mobile);
  if (customer) {
    await afterResponse(() => issueAndSend(request, { purpose: "PASSWORD_RESET", mobile, customerId: customer.id }));
  } else {
    await audit(request, "otp_skipped", "success", { subject: mobile, detail: { purpose: "PASSWORD_RESET", reason: "no_account" } });
  }
  return otpSentResponse(mobile, "PASSWORD_RESET");
}

/**
 * Codes can't be issued or checked without the server key (AUTH_SECRET) in
 * production: answer 503 with a clear log line rather than failing obscurely.
 */
export function otpServiceUnavailable(): NextResponse | null {
  const problem = authSecretProblem();
  if (!problem) return null;
  console.error(`[otp] ${problem}. Set it to a long random value (e.g. openssl rand -base64 48) and restart.`);
  return NextResponse.json({ error: "service_unavailable" }, { status: 503 });
}
