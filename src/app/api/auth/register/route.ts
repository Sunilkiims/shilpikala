import { NextResponse } from "next/server";
import { audit } from "@/lib/auth/audit";
import { createSession, createVerifiedMobileCustomer } from "@/lib/auth/customers";
import { limitByIpAndSubject, readJson, rejectCrossSite } from "@/lib/auth/guard";
import { hashPassword, validatePassword } from "@/lib/auth/password";
import { consumeTicket, peekTicket } from "@/lib/auth/otp";
import {
  clearOtpCookieHeaders, otpTicketFromRequest, sessionCookieHeader, sessionTokenFromRequest,
} from "@/lib/auth/session";
import { parse, registerSchema } from "@/lib/auth/validation";
import { getDb } from "@/lib/db";

/**
 * Last step of sign-up: the mobile was verified by SMS code (ticket cookie);
 * now set the name and password. The ticket is consumed and the account
 * created in one transaction, and the person is signed in.
 */
export async function POST(request: Request) {
  const blocked = await rejectCrossSite(request);
  if (blocked) return blocked;

  const limited = await limitByIpAndSubject(request, "register", { limit: 10, windowMs: 60 * 60 * 1000 });
  if (limited) return limited;

  const parsed = parse(registerSchema, await readJson(request));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { name, password } = parsed.data;

  const ticket = otpTicketFromRequest(request);
  const pending = await peekTicket(ticket, "REGISTRATION");
  if (!pending) return NextResponse.json({ error: "verification_required" }, { status: 400 });

  const passwordError = validatePassword(password, [pending.mobile, name]);
  if (passwordError) return NextResponse.json({ error: passwordError }, { status: 400 });

  // Hashing is deliberately slow, so it happens before the transaction opens.
  const passwordHash = await hashPassword(password);
  const db = await getDb();
  const outcome = await db.transaction(async (tx) => {
    const used = await consumeTicket(tx, ticket, "REGISTRATION");
    if (!used) return "verification_required" as const;
    return createVerifiedMobileCustomer(tx, { mobile: used.mobile, name, passwordHash });
  });

  if (outcome === "verification_required") return NextResponse.json({ error: outcome }, { status: 400 });
  if (outcome === "mobile_taken") {
    await audit(request, "register", "failure", { subject: pending.mobile, detail: { reason: "mobile_taken" } });
    const response = NextResponse.json({ error: "mobile_taken" }, { status: 409 });
    for (const c of clearOtpCookieHeaders()) response.headers.append("Set-Cookie", c);
    return response;
  }

  const session = await createSession(outcome.id, { persistent: true, request, replaces: sessionTokenFromRequest(request) });
  await audit(request, "register", "success", { customerId: outcome.id, subject: outcome.mobile });
  const response = NextResponse.json({ customer: outcome }, { status: 201 });
  response.headers.append("Set-Cookie", sessionCookieHeader(session, { persistent: true }));
  for (const c of clearOtpCookieHeaders()) response.headers.append("Set-Cookie", c);
  return response;
}
