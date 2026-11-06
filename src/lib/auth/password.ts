import { scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import argon2 from "argon2";

/**
 * Password hashing.
 *
 * New hashes are Argon2id (OWASP-recommended parameters: 64 MiB memory,
 * 3 passes, 4 lanes). Hashes made before the switch use scrypt
 * ("scrypt$N$r$p$salt$hash"); they still verify, and `needsRehash` tells the
 * sign-in code to replace them with Argon2id once the password is known.
 */

const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 4,
} as const;

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 200;

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, ARGON2_OPTIONS);
}

const scrypt = promisify(scryptCb) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number }
) => Promise<Buffer>;

async function verifyLegacyScrypt(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, salt, hash] = parts;
  const expected = Buffer.from(hash, "base64url");
  const actual = await scrypt(password, Buffer.from(salt, "base64url"), expected.length, {
    N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (stored.startsWith("$argon2")) {
    try {
      return await argon2.verify(stored, password);
    } catch {
      return false; // malformed hash
    }
  }
  return verifyLegacyScrypt(password, stored);
}

/** True for hashes that should be replaced with a current Argon2id hash. */
export function needsRehash(stored: string): boolean {
  if (!stored.startsWith("$argon2id$")) return true;
  try {
    return argon2.needsRehash(stored, ARGON2_OPTIONS);
  } catch {
    return true;
  }
}

/**
 * The most commonly used passwords (and patterns) that pass a length check.
 * Length plus a blocklist is the current NIST SP 800-63B guidance; composition
 * rules ("one capital, one symbol…") are not required.
 */
const COMMON = new Set([
  "password", "password1", "password12", "password123", "passw0rd", "p@ssword", "p@ssw0rd",
  "12345678", "123456789", "1234567890", "0123456789", "87654321", "11111111", "00000000",
  "12341234", "11223344", "1q2w3e4r", "1qaz2wsx", "qwertyui", "qwerty123", "qwertyuiop",
  "asdfghjk", "asdfasdf", "zxcvbnm1", "abcd1234", "abc12345", "abcdefgh", "iloveyou",
  "sunshine", "princess", "football", "baseball", "welcome1", "welcome123", "letmein1",
  "admin123", "administrator", "changeme", "trustno1", "superman", "whatever", "starwars",
  "india123", "india@123", "bharat123", "krishna123", "shilpikala", "shilpikala1", "shilpikala123",
]);

export type PasswordError = "password_too_short" | "password_too_long" | "invalid_password" | "password_too_common";

/**
 * Returns an error code, or null if the password is acceptable. `context`
 * (name, mobile, email) may not be the password itself.
 */
export function validatePassword(password: unknown, context: Array<string | null | undefined> = []): PasswordError | null {
  if (typeof password !== "string") return "invalid_password";
  if (password.length < MIN_PASSWORD_LENGTH) return "password_too_short";
  if (password.length > MAX_PASSWORD_LENGTH) return "password_too_long";
  const lower = password.toLowerCase();
  if (COMMON.has(lower) || /^(.)\1+$/.test(password)) return "password_too_common";
  for (const value of context) {
    if (!value) continue;
    const v = value.trim().toLowerCase();
    if (lower === v || lower === v.replace(/^\+?91/, "") || lower === v.split("@")[0]) return "password_too_common";
  }
  return null;
}
