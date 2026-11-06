import { createHash, createHmac } from "node:crypto";

/**
 * The server-side key for one-time codes (AUTH_SECRET). Codes are stored as an
 * HMAC under this key, so someone who obtains a copy of the database alone
 * cannot try all one million codes against a stored hash.
 *
 * Production refuses to issue or check codes without a proper key (32+ chars);
 * development and tests fall back to a fixed, clearly-insecure one.
 */
const DEV_KEY = "development-only-insecure-auth-secret-do-not-use";

export function authSecretProblem(): string | null {
  const secret = process.env.AUTH_SECRET?.trim() ?? "";
  if (process.env.NODE_ENV !== "production") return null;
  if (!secret) return "AUTH_SECRET is not set";
  if (secret.length < 32) return "AUTH_SECRET must be at least 32 characters";
  return null;
}

function key(): Buffer {
  const problem = authSecretProblem();
  if (problem) throw new Error(problem);
  const secret = process.env.AUTH_SECRET?.trim() || DEV_KEY;
  // Domain-separated so this key is never used directly for anything else.
  return createHash("sha256").update(`shilpikala-otp:${secret}`).digest();
}

/** HMAC-SHA256 of the parts, hex. */
export function keyedHash(...parts: string[]): string {
  return createHmac("sha256", key()).update(parts.join("\u0000")).digest("hex");
}

/** For high-entropy random tokens (tickets, sessions) a plain SHA-256 is enough. */
export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
