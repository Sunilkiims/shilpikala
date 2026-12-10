import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { getDb } from "@/lib/db";
import { iso, isUniqueViolation, num } from "@/lib/db/rows";
import { hashPassword } from "@/lib/auth/password";
import { generateCode } from "@/lib/auth/otp";
import { createSession, getCustomerById, normaliseEmail, type CustomerAccount } from "@/lib/auth/customers";
import { smsOtpTtlMinutes } from "@/lib/sms/config";

/**
 * SMS one-time codes for mobile sign-in, sign-up and linking a number to an
 * existing account. Same guarantees as the email codes in otp.ts:
 *  - crypto-random 6 digits, only a salted SHA-256 is stored, single use;
 *  - one live code per number and purpose (a new code replaces the old one);
 *  - 60 s resend cooldown, 5 sends per hour, 5 wrong tries per code —
 *    all enforced with atomic SQL so they hold across server processes.
 */

export type PhonePurpose = "login" | "link";

export const PHONE_OTP_RESEND_COOLDOWN_MS = 60 * 1000;
export const PHONE_OTP_MAX_ATTEMPTS = 5;
export const PHONE_OTP_MAX_SENDS_PER_HOUR = 5;
export const SIGNUP_TICKET_TTL_MS = 15 * 60 * 1000;
const SEND_WINDOW_MS = 60 * 60 * 1000;

export const phoneOtpTtlMs = () => smsOtpTtlMinutes() * 60 * 1000;

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
const hashCode = (salt: string, phone: string, purpose: string, code: string) => sha256(`${salt}:${purpose}:${phone}:${code}`);
const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
const seconds = (ms: number) => Math.max(1, Math.ceil(ms / 1000));

export type PhoneIssueResult =
  | { status: "issued"; code: string }
  | { status: "cooldown"; retryAfterSeconds: number }
  | { status: "limit"; retryAfterSeconds: number };

async function cleanup(): Promise<void> {
  try {
    const db = await getDb();
    const edge = new Date(Date.now() - SEND_WINDOW_MS).toISOString();
    await db.query("DELETE FROM phone_otps WHERE expires_at < $1", [edge]);
    await db.query("DELETE FROM phone_signup_tickets WHERE expires_at < now()");
  } catch (error) {
    console.warn("[phone-otp] cleanup failed:", (error as Error).message);
  }
}

/** Creates or replaces the code for this number + purpose, unless a limit applies. */
export async function issuePhoneCode(input: { phone: string; purpose: PhonePurpose; customerId?: number }): Promise<PhoneIssueResult> {
  const db = await getDb();
  await cleanup();
  const now = new Date();
  const code = generateCode();
  const salt = randomBytes(16).toString("hex");
  const nowIso = now.toISOString();
  const expires = new Date(now.getTime() + phoneOtpTtlMs()).toISOString();
  const cooldownEdge = new Date(now.getTime() - PHONE_OTP_RESEND_COOLDOWN_MS).toISOString();
  const windowEdge = new Date(now.getTime() - SEND_WINDOW_MS).toISOString();

  const res = await db.query(
    `INSERT INTO phone_otps (phone, purpose, customer_id, code_salt, code_hash, expires_at, attempts,
                             last_sent_at, send_window_started_at, sends_in_window)
     VALUES ($1,$2,$3,$4,$5,$6,0,$7,$7,1)
     ON CONFLICT (phone, purpose) DO UPDATE SET
       customer_id = EXCLUDED.customer_id, code_salt = EXCLUDED.code_salt, code_hash = EXCLUDED.code_hash,
       expires_at = EXCLUDED.expires_at, attempts = 0, last_sent_at = EXCLUDED.last_sent_at,
       send_window_started_at = CASE WHEN phone_otps.send_window_started_at < $8 THEN EXCLUDED.last_sent_at
                                     ELSE phone_otps.send_window_started_at END,
       sends_in_window = CASE WHEN phone_otps.send_window_started_at < $8 THEN 1
                              ELSE phone_otps.sends_in_window + 1 END
     WHERE phone_otps.last_sent_at <= $9
       AND (phone_otps.send_window_started_at < $8 OR phone_otps.sends_in_window < $10)
     RETURNING phone`,
    [
      input.phone, input.purpose, input.customerId ?? null, salt, hashCode(salt, input.phone, input.purpose, code),
      expires, nowIso, windowEdge, cooldownEdge, PHONE_OTP_MAX_SENDS_PER_HOUR,
    ]
  );
  if (res.rows.length > 0) return { status: "issued", code };

  const cur = await db.query<{ last_sent_at: Date | string; send_window_started_at: Date | string }>(
    "SELECT last_sent_at, send_window_started_at FROM phone_otps WHERE phone = $1 AND purpose = $2",
    [input.phone, input.purpose]
  );
  const row = cur.rows[0];
  if (!row) return { status: "cooldown", retryAfterSeconds: 1 };
  const sinceLast = now.getTime() - new Date(iso(row.last_sent_at)).getTime();
  if (sinceLast < PHONE_OTP_RESEND_COOLDOWN_MS) {
    return { status: "cooldown", retryAfterSeconds: seconds(PHONE_OTP_RESEND_COOLDOWN_MS - sinceLast) };
  }
  const windowEnds = new Date(iso(row.send_window_started_at)).getTime() + SEND_WINDOW_MS;
  return { status: "limit", retryAfterSeconds: seconds(windowEnds - now.getTime()) };
}

/** The SMS could not be sent: allow an immediate retry (it still counts toward the hourly cap). */
export async function releasePhoneCooldown(phone: string, purpose: PhonePurpose): Promise<void> {
  const db = await getDb();
  await db.query("UPDATE phone_otps SET last_sent_at = $3 WHERE phone = $1 AND purpose = $2", [
    phone,
    purpose,
    new Date(Date.now() - PHONE_OTP_RESEND_COOLDOWN_MS - 1000).toISOString(),
  ]);
}

export type PhoneVerifyResult =
  | { ok: true; customerId: number | null }
  | { ok: false; error: "invalid_code" | "expired" | "too_many_attempts" };

/** Spends one attempt atomically, compares in constant time, and consumes a correct code. */
export async function verifyPhoneCode(phone: string, purpose: PhonePurpose, code: string, customerId?: number): Promise<PhoneVerifyResult> {
  const db = await getDb();
  const spent = await db.query<{
    code_salt: string; code_hash: string; expires_at: Date | string; attempts: number; customer_id: number | null;
  }>(
    `UPDATE phone_otps SET attempts = attempts + 1
      WHERE phone = $1 AND purpose = $2 AND attempts < $3 RETURNING *`,
    [phone, purpose, PHONE_OTP_MAX_ATTEMPTS]
  );
  const row = spent.rows[0];
  if (!row) {
    const exists = await db.query("SELECT 1 FROM phone_otps WHERE phone = $1 AND purpose = $2", [phone, purpose]);
    return { ok: false, error: exists.rows.length > 0 ? "too_many_attempts" : "invalid_code" };
  }
  // A linking code belongs to the account that asked for it.
  if (purpose === "link" && (row.customer_id === null || num(row.customer_id) !== customerId)) {
    return { ok: false, error: "invalid_code" };
  }
  if (new Date(iso(row.expires_at)).getTime() <= Date.now()) {
    await db.query("DELETE FROM phone_otps WHERE phone = $1 AND purpose = $2 AND code_hash = $3", [phone, purpose, row.code_hash]);
    return { ok: false, error: "expired" };
  }
  if (!safeEqual(hashCode(row.code_salt, phone, purpose, code), row.code_hash)) {
    return { ok: false, error: num(row.attempts) >= PHONE_OTP_MAX_ATTEMPTS ? "too_many_attempts" : "invalid_code" };
  }
  const used = await db.query(
    "DELETE FROM phone_otps WHERE phone = $1 AND purpose = $2 AND code_hash = $3 AND expires_at > now() RETURNING phone",
    [phone, purpose, row.code_hash]
  );
  if (used.rows.length === 0) return { ok: false, error: "invalid_code" };
  return { ok: true, customerId: row.customer_id === null ? null : num(row.customer_id) };
}

// ---- accounts ------------------------------------------------------------------

export async function findCustomerIdByVerifiedPhone(phone: string): Promise<number | undefined> {
  const db = await getDb();
  const res = await db.query<{ id: number }>("SELECT id FROM customers WHERE phone = $1 AND phone_verified = true", [phone]);
  return res.rows[0] ? num(res.rows[0].id) : undefined;
}

/** After a correct code for a number with no account: a ticket to finish sign-up. */
export async function createSignupTicket(phone: string): Promise<string> {
  const db = await getDb();
  const token = randomBytes(32).toString("base64url");
  await db.query("DELETE FROM phone_signup_tickets WHERE phone = $1", [phone]);
  await db.query("INSERT INTO phone_signup_tickets (token_hash, phone, expires_at) VALUES ($1,$2,$3)", [
    sha256(token),
    phone,
    new Date(Date.now() + SIGNUP_TICKET_TTL_MS).toISOString(),
  ]);
  return token;
}

export async function phoneForSignupTicket(token: string): Promise<string | undefined> {
  const db = await getDb();
  const res = await db.query<{ phone: string }>(
    "SELECT phone FROM phone_signup_tickets WHERE token_hash = $1 AND expires_at > now()",
    [sha256(token)]
  );
  return res.rows[0]?.phone;
}

export type PhoneSignupResult =
  | { ok: true; customer: CustomerAccount; sessionToken: string; created: boolean }
  | { ok: false; error: "invalid_or_expired_token" | "email_taken" };

/**
 * Creates the account for a verified number. The email is recorded but NOT
 * verified (no code was sent to it); a confirmation link is emailed separately.
 * The password is random — the customer signs in by SMS code, or sets one with
 * "Forgot password".
 */
export async function completePhoneSignup(input: { token: string; name: string; email: string }): Promise<PhoneSignupResult> {
  const db = await getDb();
  const email = normaliseEmail(input.email);
  const passwordHash = await hashPassword(randomBytes(24).toString("base64url"));

  const outcome = await db.transaction(async (tx) => {
    const ticket = await tx.query<{ phone: string }>(
      "SELECT phone FROM phone_signup_tickets WHERE token_hash = $1 AND expires_at > now() FOR UPDATE",
      [sha256(input.token)]
    );
    const phone = ticket.rows[0]?.phone;
    if (!phone) return { error: "invalid_or_expired_token" as const };

    // Someone finished sign-up for this number in the meantime: just sign in to it.
    const existing = await tx.query<{ id: number }>("SELECT id FROM customers WHERE phone = $1 AND phone_verified = true", [phone]);
    if (existing.rows[0]) {
      await tx.query("DELETE FROM phone_signup_tickets WHERE token_hash = $1", [sha256(input.token)]);
      return { id: num(existing.rows[0].id), created: false };
    }

    const taken = await tx.query("SELECT 1 FROM customers WHERE email = $1", [email]);
    if (taken.rows.length > 0) return { error: "email_taken" as const };

    try {
      const ins = await tx.query<{ id: number }>(
        `INSERT INTO customers (email, name, password_hash, email_verified, phone, phone_verified)
         VALUES ($1,$2,$3,false,$4,true) RETURNING id`,
        [email, input.name, passwordHash, phone]
      );
      await tx.query("DELETE FROM phone_signup_tickets WHERE token_hash = $1", [sha256(input.token)]);
      return { id: num(ins.rows[0].id), created: true };
    } catch (error) {
      if (isUniqueViolation(error)) return { error: "email_taken" as const };
      throw error;
    }
  });

  if ("error" in outcome && outcome.error) return { ok: false, error: outcome.error };
  if (!("id" in outcome) || outcome.id === undefined) return { ok: false, error: "invalid_or_expired_token" };
  const customer = await getCustomerById(outcome.id);
  if (!customer) return { ok: false, error: "invalid_or_expired_token" };
  return { ok: true, customer, sessionToken: await createSession(outcome.id), created: outcome.created };
}

/** Marks `phone` as this customer's verified number. */
export async function linkVerifiedPhone(customerId: number, phone: string): Promise<"ok" | "phone_taken"> {
  const db = await getDb();
  try {
    const res = await db.query("UPDATE customers SET phone = $2, phone_verified = true WHERE id = $1 RETURNING id", [customerId, phone]);
    return res.rows.length > 0 ? "ok" : "phone_taken";
  } catch (error) {
    if (isUniqueViolation(error)) return "phone_taken";
    throw error;
  }
}

/** Stops the number being used for sign-in (the number itself stays on the profile). */
export async function unlinkPhone(customerId: number): Promise<void> {
  const db = await getDb();
  await db.query("UPDATE customers SET phone_verified = false WHERE id = $1", [customerId]);
}
