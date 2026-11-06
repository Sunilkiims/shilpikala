import { NextResponse } from "next/server";
import { limitAttempts, readJson, rejectCrossSite } from "@/lib/auth/guard";
import { identifierError, identifierFromBody } from "@/lib/auth/validation";
import { sessionCookieHeader } from "@/lib/auth/session";
import { verifyCode } from "@/lib/auth/emailOtp";
import { emailLink } from "@/lib/config/emailLinks";
import { senderFor } from "@/lib/email/config";
import { deliver } from "@/lib/email/outbox";
import { welcomeEmail } from "@/lib/email/templates";

const STATUS = { invalid_code: 400, expired: 400, too_many_attempts: 429, email_taken: 409 } as const;

/**
 * Emailed codes for older email accounts that never confirmed their address
 * (signing in to one emails a code; this checks it and signs the person in).
 * Mobile numbers use /api/auth/verify-otp.
 */
export async function POST(request: Request) {
  const blocked = await rejectCrossSite(request);
  if (blocked) return blocked;
  const limited = limitAttempts(request, "otp-verify", 30, 15 * 60 * 1000);
  if (limited) return limited;

  const body = await readJson(request);
  const identifier = identifierFromBody(body);
  const code = typeof body?.code === "string" ? body.code.trim() : "";
  if (!identifier || identifier.channel !== "email") return NextResponse.json({ error: identifier ? "invalid_email" : identifierError(body) }, { status: 400 });
  if (!/^\d{6}$/.test(code)) return NextResponse.json({ error: "invalid_code" }, { status: 400 });

  const result = await verifyCode(identifier, code);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: STATUS[result.error] });
  }

  // Welcome email (accounts with an email only) is best effort: it must never undo a successful verification.
  const to = result.customer.email;
  if (to) {
    try {
      await deliver({
        kind: "welcome",
        key: `welcome:${result.customer.id}`,
        to,
        from: senderFor("account"),
        ...welcomeEmail(result.customer.name, emailLink("/shop")),
        customerId: result.customer.id,
      });
    } catch (error) {
      console.error("[email] Welcome email failed:", (error as Error).message);
    }
  }

  const response = NextResponse.json({ customer: result.customer }, { status: 201 });
  response.headers.append("Set-Cookie", sessionCookieHeader(result.sessionToken));
  return response;
}
