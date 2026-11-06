import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { audit } from "@/lib/auth/audit";
import {
  consumeAuthToken, getCustomerById, markEmailVerified, replacePasswordHash, setPassword,
} from "@/lib/auth/customers";
import { limitByIpAndSubject, readJson, rejectCrossSite } from "@/lib/auth/guard";
import { hashPassword, validatePassword } from "@/lib/auth/password";
import { consumeTicket, peekTicket } from "@/lib/auth/otp";
import { clearOtpCookieHeaders, clearSessionCookieHeader, otpTicketFromRequest } from "@/lib/auth/session";
import { parse, resetPasswordSchema } from "@/lib/auth/validation";
import { getDb } from "@/lib/db";
import { senderFor } from "@/lib/email/config";
import { deliver } from "@/lib/email/outbox";
import { passwordChangedEmail } from "@/lib/email/templates";

/** "Your password was changed" email, for accounts that have an address. Best effort. */
async function notifyChanged(customerId: number): Promise<void> {
  try {
    const customer = await getCustomerById(customerId);
    if (customer?.email) {
      await deliver({
        kind: "password-changed",
        key: `password-changed:${customerId}:${randomUUID()}`,
        to: customer.email,
        from: senderFor("account"),
        ...passwordChangedEmail(),
        customerId,
      });
    }
  } catch (error) {
    console.error("[email] Password-changed notice failed:", error);
  }
}

/**
 * Sets a new password, either after a verified SMS code (the ticket cookie
 * from /api/auth/verify-otp) or from an emailed reset link (`token`). Either
 * way every existing session is signed out and the person signs in again.
 */
export async function POST(request: Request) {
  const blocked = await rejectCrossSite(request);
  if (blocked) return blocked;

  const limited = await limitByIpAndSubject(request, "reset-password", { limit: 10, windowMs: 60 * 60 * 1000 });
  if (limited) return limited;

  const parsed = parse(resetPasswordSchema, await readJson(request));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { password } = parsed.data;

  // ---- Emailed link ----------------------------------------------------
  if ("token" in parsed.data) {
    const passwordError = validatePassword(password);
    if (passwordError) return NextResponse.json({ error: passwordError }, { status: 400 });
    const customerId = await consumeAuthToken(parsed.data.token, "reset-password");
    if (!customerId) return NextResponse.json({ error: "invalid_or_expired_token" }, { status: 400 });
    await setPassword(customerId, password);
    // They proved control of the inbox, so the address is verified too.
    await markEmailVerified(customerId);
    await audit(request, "password_reset", "success", { customerId, detail: { step: "completed", channel: "email" } });
    await notifyChanged(customerId);
    return NextResponse.json({ ok: true, redirect: "/login?reset=1" });
  }

  // ---- Verified SMS code -----------------------------------------------
  const ticket = otpTicketFromRequest(request);
  const pending = await peekTicket(ticket, "PASSWORD_RESET");
  if (!pending?.customerId) return NextResponse.json({ error: "verification_required" }, { status: 400 });

  const passwordError = validatePassword(password, [pending.mobile]);
  if (passwordError) return NextResponse.json({ error: passwordError }, { status: 400 });

  const passwordHash = await hashPassword(password);
  const db = await getDb();
  const customerId = await db.transaction(async (tx) => {
    const used = await consumeTicket(tx, ticket, "PASSWORD_RESET");
    if (!used?.customerId) return null;
    // Only if the number still belongs to that account.
    const owner = await tx.query("SELECT 1 FROM customers WHERE id = $1 AND mobile = $2", [used.customerId, used.mobile]);
    if (owner.rows.length === 0) return null;
    await replacePasswordHash(tx, used.customerId, passwordHash); // also signs out every session
    return used.customerId;
  });
  if (!customerId) return NextResponse.json({ error: "verification_required" }, { status: 400 });

  await audit(request, "password_reset", "success", { customerId, subject: pending.mobile, detail: { step: "completed", channel: "mobile" } });
  await notifyChanged(customerId);
  const response = NextResponse.json({ ok: true, redirect: "/login?reset=1" });
  response.headers.append("Set-Cookie", clearSessionCookieHeader());
  for (const c of clearOtpCookieHeaders()) response.headers.append("Set-Cookie", c);
  return response;
}
