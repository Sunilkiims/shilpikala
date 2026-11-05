import { validatePassword } from "@/lib/auth/password";
import { normaliseEmail } from "@/lib/auth/customers";
import { cleanMobile } from "@/lib/auth/mobile";

export { cleanMobile };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function cleanEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = normaliseEmail(value);
  return email.length <= 254 && EMAIL_RE.test(email) ? email : null;
}

export function cleanName(value: unknown, max = 100): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim().replace(/\s+/g, " ");
  return name.length >= 1 && name.length <= max ? name : null;
}

export { validatePassword };

/** How a person signs up / signs in: an email address or an Indian mobile number. */
export type Identifier = { channel: "email"; value: string } | { channel: "mobile"; value: string };

/** One string that is either an email or a mobile number ("@" decides which). */
export function cleanIdentifier(value: unknown): Identifier | null {
  if (typeof value !== "string") return null;
  if (value.includes("@")) {
    const email = cleanEmail(value);
    return email ? { channel: "email", value: email } : null;
  }
  const mobile = cleanMobile(value);
  return mobile ? { channel: "mobile", value: mobile } : null;
}

/**
 * Reads the identifier from a request body. `identifier` is what the forms
 * send; `email` and `mobile` are also accepted so existing clients keep working.
 */
export function identifierFromBody(body: Record<string, unknown> | null): Identifier | null {
  if (!body) return null;
  if (body.identifier !== undefined) return cleanIdentifier(body.identifier);
  if (body.mobile !== undefined) {
    const mobile = cleanMobile(body.mobile);
    return mobile ? { channel: "mobile", value: mobile } : null;
  }
  if (body.email !== undefined) {
    const email = cleanEmail(body.email);
    return email ? { channel: "email", value: email } : null;
  }
  return null;
}

/** The error code for a missing or malformed identifier, matching what was attempted. */
export function identifierError(body: Record<string, unknown> | null): "invalid_email" | "invalid_mobile" | "invalid_identifier" {
  if (body?.identifier === undefined) {
    // Older clients name the field: the error matches what they sent.
    if (body?.mobile !== undefined) return "invalid_mobile";
    return "invalid_email";
  }
  const raw = body.identifier;
  if (typeof raw !== "string" || raw.trim() === "") return "invalid_identifier";
  return raw.includes("@") ? "invalid_email" : /\d/.test(raw) ? "invalid_mobile" : "invalid_identifier";
}
