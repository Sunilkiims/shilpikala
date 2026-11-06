import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { getDb } from "@/lib/db";
import type { Db } from "@/lib/db/client";
import { iso, num } from "@/lib/db/rows";
import { keyedHash, sha256 } from "@/lib/auth/secret";

/**
 * One-time codes sent by SMS to a mobile number.
 *
 * Purposes: REGISTRATION (verify the number before the account exists),
 * PASSWORD_RESET, and ADD_MOBILE (an email account adding a number).
 *
 * - Codes are 6 digits from crypto.randomInt, live 5 minutes, and only an HMAC
 *   keyed with AUTH_SECRET is stored (never the code).
 * - One row per (purpose, mobile): a new code replaces — and so invalidates —
 *   the previous one, and resets the attempt counter.
 * - At most 5 guesses per code; a 60-second resend cooldown; 5 codes an hour.
 * - A correct code is accepted exactly once (an atomic UPDATE that only one
 *   concurrent request can win). It yields a ticket — a random token, stored
 *   only as SHA-256, valid 10 minutes — which the next step (create account /
 *   set new password) consumes once, inside that step's transaction.
 * All limits are enforced with single SQL statements, so they hold across
 * processes and concurrent requests.
 */

export type OtpPurpose = "REGISTRATION" | "PASSWORD_RESET" | "ADD_MOBILE";
export const OTP_PURPOSES: readonly OtpPurpose[] = ["REGISTRATION", "PASSWORD_RESET", "ADD_MOBILE"];

export const OTP_TTL_MS = 5 * 60 * 1000;
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_MAX_SENDS_PER_HOUR = 5;
export const TICKET_TTL_MS = 10 * 60 * 1000;
const SEND_WINDOW_MS = 60 * 60 * 1000;

export const generateCode = (): string => String(randomInt(0, 1_000_000)).padStart(6, "0");

const hashCode = (purpose: OtpPurpose, mobile: string, salt: string, code: string) =>
  keyedHash("otp-v1", purpose, mobile, salt, code);

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const seconds = (ms: number) => Math.max(1, Math.ceil(ms / 1000));
const isoAt = (ms: number) => new Date(ms).toISOString();

type Row = {
  id: number; purpose: OtpPurpose; mobile: string; customer_id: number | null;
  code_salt: string; code_hash: string; expires_at: Date | string; attempts: number;
  last_sent_at: Date | string; send_window_started_at: Date | string; sends_in_window: number;
};

export type IssueResult =
  | { status: "issued"; code: string }
  | { status: "cooldown"; retryAfterSeconds: number }
  | { status: "limit"; retryAfterSeconds: number };

async function cleanup(db: Db, now: number): Promise<void> {
  try {
    await db.query(
      `DELETE FROM otp_verifications
        WHERE send_window_started_at < $1 AND expires_at < $1
          AND (ticket_expires_at IS NULL OR ticket_expires_at < $2)`,
      [isoAt(now - SEND_WINDOW_MS), isoAt(now)]
    );
  } catch (error) {
    console.warn("[otp] cleanup failed:", (error as Error).message);
  }
}

/**
 * Creates (or replaces) the code for this purpose and number — unless one was
 * sent less than a minute ago, or five were sent this hour. Check and write
 * are one statement.
 */
export async function issueOtp(input: { purpose: OtpPurpose; mobile: string; customerId?: number | null }): Promise<IssueResult> {
  const db = await getDb();
  const now = Date.now();
  await cleanup(db, now);

  const code = generateCode();
  const salt = randomBytes(16).toString("hex");
  const hash = hashCode(input.purpose, input.mobile, salt, code);
  const windowEdge = isoAt(now - SEND_WINDOW_MS);
  const cooldownEdge = isoAt(now - OTP_RESEND_COOLDOWN_MS);

  const res = await db.query(
    `INSERT INTO otp_verifications (purpose, mobile, customer_id, code_salt, code_hash, expires_at, attempts,
                                    last_sent_at, send_window_started_at, sends_in_window)
     VALUES ($1,$2,$3,$4,$5,$6,0,$7,$7,1)
     ON CONFLICT (purpose, mobile) DO UPDATE SET
       customer_id = EXCLUDED.customer_id, code_salt = EXCLUDED.code_salt, code_hash = EXCLUDED.code_hash,
       expires_at = EXCLUDED.expires_at, attempts = 0, last_sent_at = EXCLUDED.last_sent_at,
       verified_at = NULL, ticket_hash = NULL, ticket_expires_at = NULL, consumed_at = NULL,
       updated_at = EXCLUDED.last_sent_at,
       send_window_started_at = CASE WHEN otp_verifications.send_window_started_at < $8 THEN EXCLUDED.last_sent_at
                                     ELSE otp_verifications.send_window_started_at END,
       sends_in_window = CASE WHEN otp_verifications.send_window_started_at < $8 THEN 1
                              ELSE otp_verifications.sends_in_window + 1 END
     WHERE otp_verifications.last_sent_at <= $9
       AND (otp_verifications.send_window_started_at < $8 OR otp_verifications.sends_in_window < $10)
     RETURNING id`,
    [input.purpose, input.mobile, input.customerId ?? null, salt, hash, isoAt(now + OTP_TTL_MS), isoAt(now),
     windowEdge, cooldownEdge, OTP_MAX_SENDS_PER_HOUR]
  );
  if (res.rows.length > 0) return { status: "issued", code };

  const cur = await db.query<Pick<Row, "last_sent_at" | "send_window_started_at">>(
    "SELECT last_sent_at, send_window_started_at FROM otp_verifications WHERE purpose = $1 AND mobile = $2",
    [input.purpose, input.mobile]
  );
  const row = cur.rows[0];
  if (!row) return { status: "cooldown", retryAfterSeconds: 1 }; // vanished mid-request; retry
  const sinceLast = now - new Date(iso(row.last_sent_at)).getTime();
  if (sinceLast < OTP_RESEND_COOLDOWN_MS) {
    return { status: "cooldown", retryAfterSeconds: seconds(OTP_RESEND_COOLDOWN_MS - sinceLast) };
  }
  const windowEnds = new Date(iso(row.send_window_started_at)).getTime() + SEND_WINDOW_MS;
  return { status: "limit", retryAfterSeconds: seconds(windowEnds - now) };
}

/** The SMS could not be sent: allow an immediate retry (it still counts toward the hourly cap). */
export async function releaseOtpCooldown(purpose: OtpPurpose, mobile: string): Promise<void> {
  const db = await getDb();
  await db.query("UPDATE otp_verifications SET last_sent_at = $3 WHERE purpose = $1 AND mobile = $2", [
    purpose, mobile, isoAt(Date.now() - OTP_RESEND_COOLDOWN_MS - 1000),
  ]);
}

export type VerifyOtpResult =
  | { ok: true; ticket: string; customerId: number | null }
  | { ok: false; error: "invalid_code" | "expired" | "too_many_attempts" };

/**
 * Checks a submitted code. Each call atomically spends one attempt (at most
 * five per code), then compares in constant time. A correct code is marked
 * verified by an UPDATE that only one request can win, and a ticket for the
 * next step is returned.
 */
export async function verifyOtp(input: { purpose: OtpPurpose; mobile: string; code: string }): Promise<VerifyOtpResult> {
  const db = await getDb();
  const now = Date.now();
  const spent = await db.query<Row>(
    `UPDATE otp_verifications SET attempts = attempts + 1, updated_at = $4
      WHERE purpose = $1 AND mobile = $2 AND attempts < $3 AND verified_at IS NULL AND consumed_at IS NULL
      RETURNING *`,
    [input.purpose, input.mobile, OTP_MAX_ATTEMPTS, isoAt(now)]
  );
  const row = spent.rows[0];
  if (!row) {
    const locked = await db.query(
      "SELECT 1 FROM otp_verifications WHERE purpose = $1 AND mobile = $2 AND verified_at IS NULL AND consumed_at IS NULL",
      [input.purpose, input.mobile]
    );
    return { ok: false, error: locked.rows.length > 0 ? "too_many_attempts" : "invalid_code" };
  }
  if (new Date(iso(row.expires_at)).getTime() <= now) return { ok: false, error: "expired" };
  if (!safeEqual(hashCode(input.purpose, input.mobile, row.code_salt, input.code), row.code_hash)) {
    return { ok: false, error: num(row.attempts) >= OTP_MAX_ATTEMPTS ? "too_many_attempts" : "invalid_code" };
  }

  const ticket = randomBytes(32).toString("base64url");
  const won = await db.query(
    `UPDATE otp_verifications SET verified_at = $2, ticket_hash = $3, ticket_expires_at = $4, updated_at = $2
      WHERE id = $1 AND code_hash = $5 AND verified_at IS NULL AND consumed_at IS NULL AND expires_at > $2
      RETURNING id`,
    [row.id, isoAt(now), sha256(ticket), isoAt(now + TICKET_TTL_MS), row.code_hash]
  );
  if (won.rows.length === 0) return { ok: false, error: "invalid_code" }; // another request used it first
  return { ok: true, ticket, customerId: row.customer_id === null ? null : num(row.customer_id) };
}

export type Ticket = { mobile: string; customerId: number | null };

/**
 * Uses up a ticket — once. Call inside the transaction that acts on it, so the
 * ticket is only spent if that work is committed.
 */
export async function consumeTicket(tx: Db, ticket: string | undefined, purpose: OtpPurpose): Promise<Ticket | null> {
  if (!ticket) return null;
  const now = isoAt(Date.now());
  const res = await tx.query<{ mobile: string; customer_id: number | null }>(
    `UPDATE otp_verifications SET consumed_at = $3, updated_at = $3
      WHERE ticket_hash = $1 AND purpose = $2 AND consumed_at IS NULL AND ticket_expires_at > $3
      RETURNING mobile, customer_id`,
    [sha256(ticket), purpose, now]
  );
  const row = res.rows[0];
  return row ? { mobile: row.mobile, customerId: row.customer_id === null ? null : num(row.customer_id) } : null;
}

/** Reads a ticket without using it (pages check it before showing the form). */
export async function peekTicket(ticket: string | undefined, purpose: OtpPurpose): Promise<Ticket | null> {
  if (!ticket) return null;
  const db = await getDb();
  const res = await db.query<{ mobile: string; customer_id: number | null }>(
    `SELECT mobile, customer_id FROM otp_verifications
      WHERE ticket_hash = $1 AND purpose = $2 AND consumed_at IS NULL AND ticket_expires_at > $3`,
    [sha256(ticket), purpose, isoAt(Date.now())]
  );
  const row = res.rows[0];
  return row ? { mobile: row.mobile, customerId: row.customer_id === null ? null : num(row.customer_id) } : null;
}
