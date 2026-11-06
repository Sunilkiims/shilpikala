import { createHash, randomBytes } from "node:crypto";
import type { Address } from "@/types/catalog";
import { getDb } from "@/lib/db";
import { iso, isUniqueViolation, num } from "@/lib/db/rows";
import type { Db } from "@/lib/db/client";
import { hashPassword, needsRehash, verifyPassword } from "@/lib/auth/password";

export type CustomerAccount = {
  id: number;
  /** Null for an account created with a mobile number only. */
  email: string | null;
  name: string;
  emailVerified: boolean;
  /** The sign-in mobile in E.164 form (+919876543210), when the account has one. */
  mobile?: string;
  mobileVerified: boolean;
  phone?: string;
  address?: Address;
  createdAt: string;
};

export type CustomerRow = {
  id: number; email: string | null; name: string; password_hash: string;
  email_verified: boolean; mobile: string | null; mobile_verified: boolean;
  phone: string | null; address: Address | null;
  created_at: Date | string;
};

export const toAccount = (r: CustomerRow): CustomerAccount => ({
  id: num(r.id),
  email: r.email ?? null,
  name: r.name,
  emailVerified: r.email_verified,
  ...(r.mobile ? { mobile: r.mobile } : {}),
  mobileVerified: Boolean(r.mobile_verified),
  ...(r.phone ? { phone: r.phone } : {}),
  ...(r.address ? { address: r.address } : {}),
  createdAt: iso(r.created_at),
});

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Without "remember me": the cookie ends with the browser session, the server session after a day. */
export const SHORT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
export const VERIFY_TOKEN_TTL_MS = 3 * 24 * 60 * 60 * 1000;
export const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;

/** An account may sign in once it has verified the email or the mobile it signed up with. */
export const isAccountVerified = (c: Pick<CustomerAccount, "emailVerified" | "mobileVerified">) =>
  c.emailVerified || c.mobileVerified;

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
export const normaliseEmail = (email: string) => email.trim().toLowerCase();

// A real hash to compare against when the email is unknown, so "no such
// account" and "wrong password" take about the same time.
let dummyHash: Promise<string> | undefined;

export async function createCustomer(input: {
  email: string; name: string; password: string;
}): Promise<CustomerAccount | "email_taken"> {
  const db = await getDb();
  const hash = await hashPassword(input.password);
  try {
    const res = await db.query<CustomerRow>(
      "INSERT INTO customers (email, name, password_hash) VALUES ($1,$2,$3) RETURNING *",
      [normaliseEmail(input.email), input.name, hash]
    );
    return toAccount(res.rows[0]);
  } catch (error) {
    if (isUniqueViolation(error)) return "email_taken";
    throw error;
  }
}

/** Signs in with an email or a mobile number (already cleaned, see validation.ts) and password. */
export async function authenticate(
  identifier: string | { channel: "email" | "mobile"; value: string },
  password: string
): Promise<CustomerAccount | undefined> {
  const db = await getDb();
  const id = typeof identifier === "string" ? { channel: "email" as const, value: identifier } : identifier;
  const res = id.channel === "mobile"
    ? await db.query<CustomerRow>("SELECT * FROM customers WHERE mobile = $1", [id.value])
    : await db.query<CustomerRow>("SELECT * FROM customers WHERE email = $1", [normaliseEmail(id.value)]);
  const row = res.rows[0];
  if (!row) {
    dummyHash ??= hashPassword("not-a-real-password");
    await verifyPassword(password, await dummyHash);
    return undefined;
  }
  if (!(await verifyPassword(password, row.password_hash))) return undefined;
  // Older scrypt hashes (and Argon2 with outdated settings) are upgraded now that the password is known.
  if (needsRehash(row.password_hash)) {
    try {
      await db.query("UPDATE customers SET password_hash = $2, updated_at = now() WHERE id = $1 AND password_hash = $3", [
        row.id, await hashPassword(password), row.password_hash,
      ]);
    } catch (error) {
      console.warn("[auth] password rehash failed:", (error as Error).message);
    }
  }
  return toAccount(row);
}

export async function getCustomerByEmail(email: string): Promise<CustomerAccount | undefined> {
  const db = await getDb();
  const res = await db.query<CustomerRow>("SELECT * FROM customers WHERE email = $1", [normaliseEmail(email)]);
  return res.rows[0] ? toAccount(res.rows[0]) : undefined;
}

export async function getCustomerByMobile(mobile: string): Promise<CustomerAccount | undefined> {
  const db = await getDb();
  const res = await db.query<CustomerRow>("SELECT * FROM customers WHERE mobile = $1", [mobile]);
  return res.rows[0] ? toAccount(res.rows[0]) : undefined;
}

/**
 * Creates a mobile account whose number was just verified (call inside the
 * transaction that consumed the OTP ticket). The mobile is unique, so a second
 * registration of the same number can't happen, even concurrently.
 */
export async function createVerifiedMobileCustomer(
  tx: Db,
  input: { mobile: string; name: string; passwordHash: string }
): Promise<CustomerAccount | "mobile_taken"> {
  const res = await tx.query<CustomerRow>(
    `INSERT INTO customers (mobile, name, password_hash, mobile_verified) VALUES ($1,$2,$3,true)
     ON CONFLICT (mobile) DO NOTHING RETURNING *`,
    [input.mobile, input.name, input.passwordHash]
  );
  return res.rows[0] ? toAccount(res.rows[0]) : "mobile_taken";
}

/** Sets a new password hash and signs out every session (inside the caller's transaction). */
export async function replacePasswordHash(tx: Db, customerId: number, passwordHash: string): Promise<void> {
  await tx.query("UPDATE customers SET password_hash = $2, updated_at = now() WHERE id = $1", [customerId, passwordHash]);
  await tx.query("DELETE FROM sessions WHERE customer_id = $1", [customerId]);
}

/** Adds a verified mobile to an account that has none. */
export async function addVerifiedMobile(tx: Db, customerId: number, mobile: string): Promise<"ok" | "mobile_taken" | "has_mobile"> {
  try {
    const res = await tx.query(
      "UPDATE customers SET mobile = $2, mobile_verified = true, updated_at = now() WHERE id = $1 AND mobile IS NULL RETURNING id",
      [customerId, mobile]
    );
    return res.rows.length > 0 ? "ok" : "has_mobile";
  } catch (error) {
    if (isUniqueViolation(error)) return "mobile_taken";
    throw error;
  }
}

export async function getCustomerById(id: number): Promise<CustomerAccount | undefined> {
  const db = await getDb();
  const res = await db.query<CustomerRow>("SELECT * FROM customers WHERE id = $1", [id]);
  return res.rows[0] ? toAccount(res.rows[0]) : undefined;
}

// ---- sessions -------------------------------------------------------

/**
 * Returns the raw token (goes in the cookie); only its hash is stored.
 * Pass `replaces` (the token from the request's cookie, if any) to rotate:
 * the old session is deleted so a token planted before sign-in is useless after it.
 */
export async function createSession(
  customerId: number,
  options: { persistent?: boolean; request?: Request; replaces?: string } = {}
): Promise<string> {
  const db = await getDb();
  const token = newToken();
  const persistent = options.persistent ?? true;
  await db.query("DELETE FROM sessions WHERE expires_at < now()");
  if (options.replaces) await db.query("DELETE FROM sessions WHERE token_hash = $1", [sha256(options.replaces)]);
  await db.query(
    "INSERT INTO sessions (token_hash, customer_id, expires_at, persistent, ip, user_agent) VALUES ($1,$2,$3,$4,$5,$6)",
    [
      sha256(token),
      customerId,
      new Date(Date.now() + (persistent ? SESSION_TTL_MS : SHORT_SESSION_TTL_MS)).toISOString(),
      persistent,
      options.request?.headers.get("x-forwarded-for")?.split(",")[0]?.trim().slice(0, 64) ?? null,
      options.request?.headers.get("user-agent")?.slice(0, 300) ?? null,
    ]
  );
  return token;
}

export async function getCustomerBySession(token: string | undefined): Promise<CustomerAccount | undefined> {
  if (!token) return undefined;
  const db = await getDb();
  const res = await db.query<CustomerRow>(
    `SELECT c.* FROM sessions s JOIN customers c ON c.id = s.customer_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND (c.email_verified OR c.mobile_verified)`,
    [sha256(token)]
  );
  return res.rows[0] ? toAccount(res.rows[0]) : undefined;
}

export async function deleteSession(token: string): Promise<void> {
  const db = await getDb();
  await db.query("DELETE FROM sessions WHERE token_hash = $1", [sha256(token)]);
}

// ---- one-time tokens (email verification, password reset) -----------

export type TokenPurpose = "verify-email" | "reset-password";

export async function createAuthToken(customerId: number, purpose: TokenPurpose): Promise<string> {
  const db = await getDb();
  const token = newToken();
  const ttl = purpose === "reset-password" ? RESET_TOKEN_TTL_MS : VERIFY_TOKEN_TTL_MS;
  await db.query("DELETE FROM auth_tokens WHERE expires_at < now()");
  // A fresh token supersedes older ones of the same kind.
  await db.query("DELETE FROM auth_tokens WHERE customer_id = $1 AND purpose = $2", [customerId, purpose]);
  await db.query(
    "INSERT INTO auth_tokens (token_hash, customer_id, purpose, expires_at) VALUES ($1,$2,$3,$4)",
    [sha256(token), customerId, purpose, new Date(Date.now() + ttl).toISOString()]
  );
  return token;
}

/** Single-use: a valid token is consumed atomically. */
export async function consumeAuthToken(token: string, purpose: TokenPurpose): Promise<number | undefined> {
  const db = await getDb();
  const res = await db.query<{ customer_id: number }>(
    `DELETE FROM auth_tokens WHERE token_hash = $1 AND purpose = $2 AND expires_at > now()
     RETURNING customer_id`,
    [sha256(token), purpose]
  );
  return res.rows[0] ? num(res.rows[0].customer_id) : undefined;
}

export async function markEmailVerified(customerId: number): Promise<void> {
  const db = await getDb();
  await db.query("UPDATE customers SET email_verified = true WHERE id = $1", [customerId]);
}

/** Setting a new password signs out every existing session. */
export async function setPassword(customerId: number, password: string): Promise<void> {
  const db = await getDb();
  const hash = await hashPassword(password);
  await db.transaction((tx) => replacePasswordHash(tx, customerId, hash));
}

/** Name and phone only: delivery addresses live in customer_addresses (see lib/account/addressStore). */
export async function updateProfile(
  customerId: number,
  patch: { name: string; phone?: string }
): Promise<CustomerAccount | undefined> {
  const db = await getDb();
  const res = await db.query<CustomerRow>(
    `UPDATE customers SET name = $2, phone = $3 WHERE id = $1 RETURNING *`,
    [customerId, patch.name, patch.phone || null]
  );
  return res.rows[0] ? toAccount(res.rows[0]) : undefined;
}

/** Signs out every device except the one holding `keepToken`. */
export async function deleteOtherSessions(customerId: number, keepToken: string | undefined): Promise<void> {
  const db = await getDb();
  await db.query("DELETE FROM sessions WHERE customer_id = $1 AND token_hash <> $2", [
    customerId,
    keepToken ? sha256(keepToken) : "",
  ]);
}

/** Verifies the current password, then sets the new one and signs out all other devices. */
export async function changePassword(
  customerId: number,
  current: string,
  next: string
): Promise<"ok" | "wrong_password"> {
  const db = await getDb();
  const res = await db.query<CustomerRow>("SELECT * FROM customers WHERE id = $1", [customerId]);
  const row = res.rows[0];
  if (!row || !(await verifyPassword(current, row.password_hash))) return "wrong_password";
  await setPassword(customerId, next);
  return "ok";
}
