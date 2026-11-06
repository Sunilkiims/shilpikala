import { NextResponse } from "next/server";
import { audit } from "@/lib/auth/audit";
import { addVerifiedMobile } from "@/lib/auth/customers";
import { limitByIpAndSubject, readJson, rejectCrossSite } from "@/lib/auth/guard";
import { formatMobile } from "@/lib/auth/mobile";
import { otpServiceUnavailable } from "@/lib/auth/otpFlow";
import { consumeTicket, verifyOtp } from "@/lib/auth/otp";
import {
  clearOtpCookieHeaders, getCustomerFromRequest, otpFlowFromRequest, otpTicketCookieHeader,
} from "@/lib/auth/session";
import { parse, verifyOtpSchema } from "@/lib/auth/validation";
import { getDb } from "@/lib/db";

const STATUS = { invalid_code: 400, expired: 400, too_many_attempts: 429 } as const;
const NEXT = { REGISTRATION: "/create-account", PASSWORD_RESET: "/reset-password" } as const;

/**
 * Checks the SMS code. For sign-up and password reset a correct code sets a
 * short-lived, single-use ticket cookie for the next step; for ADD_MOBILE the
 * number is added to the signed-in account straight away.
 */
export async function POST(request: Request) {
  const blocked = await rejectCrossSite(request);
  if (blocked) return blocked;

  const unavailable = otpServiceUnavailable();
  if (unavailable) return unavailable;

  const parsed = parse(verifyOtpSchema, await readJson(request));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { purpose, code } = parsed.data;
  const flow = otpFlowFromRequest(request);
  const mobile = parsed.data.mobile ?? (flow?.purpose === purpose ? flow.mobile : undefined);
  if (!mobile) return NextResponse.json({ error: "invalid_mobile" }, { status: 400 });

  const limited = await limitByIpAndSubject(request, "verify-otp", { limit: 30, windowMs: 15 * 60 * 1000 }, {
    value: mobile,
    limit: { limit: 10, windowMs: 15 * 60 * 1000 },
  });
  if (limited) return limited;

  const customer = purpose === "ADD_MOBILE" ? await getCustomerFromRequest(request) : undefined;
  if (purpose === "ADD_MOBILE" && !customer) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const result = await verifyOtp({ purpose, mobile, code });
  if (!result.ok) {
    await audit(request, "otp_failed", "failure", { customerId: customer?.id, subject: mobile, detail: { purpose, reason: result.error } });
    return NextResponse.json({ error: result.error }, { status: STATUS[result.error] });
  }
  await audit(request, "otp_verified", "success", { customerId: customer?.id ?? result.customerId, subject: mobile, detail: { purpose } });

  if (purpose === "ADD_MOBILE") {
    const db = await getDb();
    const outcome = await db.transaction(async (tx) => {
      const ticket = await consumeTicket(tx, result.ticket, "ADD_MOBILE");
      if (!ticket || ticket.customerId !== customer!.id) return "invalid_code" as const;
      return addVerifiedMobile(tx, customer!.id, ticket.mobile);
    });
    if (outcome !== "ok") {
      const status = outcome === "invalid_code" ? 400 : 409;
      return NextResponse.json({ error: outcome }, { status });
    }
    await audit(request, "mobile_added", "success", { customerId: customer!.id, subject: mobile });
    const response = NextResponse.json({ verified: true, mobile: formatMobile(mobile) });
    for (const c of clearOtpCookieHeaders()) response.headers.append("Set-Cookie", c);
    return response;
  }

  const response = NextResponse.json({ verified: true, next: NEXT[purpose] });
  response.headers.append("Set-Cookie", otpTicketCookieHeader(result.ticket));
  return response;
}
