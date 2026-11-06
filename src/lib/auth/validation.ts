import { z } from "zod";
import { MAX_PASSWORD_LENGTH, validatePassword } from "@/lib/auth/password";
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

// ---- Zod request schemas for the auth API --------------------------------
// Each failure message is the error code the API returns (and the forms translate).


export const mobileField = z.string().max(30, "invalid_mobile").transform((value, ctx) => {
  const mobile = cleanMobile(value);
  if (!mobile) {
    ctx.addIssue({ code: "custom", message: "invalid_mobile" });
    return z.NEVER;
  }
  return mobile;
});

export const otpPurposeField = z.enum(["REGISTRATION", "PASSWORD_RESET", "ADD_MOBILE"], { message: "invalid_purpose" });
const codeField = z.string({ message: "invalid_code" }).trim().regex(/^\d{6}$/, "invalid_code");
const passwordField = z.string({ message: "invalid_password" }).max(MAX_PASSWORD_LENGTH, "password_too_long");
const nameField = z.string({ message: "invalid_name" }).transform((value, ctx) => {
  const name = cleanName(value);
  if (!name) {
    ctx.addIssue({ code: "custom", message: "invalid_name" });
    return z.NEVER;
  }
  return name;
});

/** `mobile` may be left out on resend / verify: the OTP step cookie then supplies it. */
export const sendOtpSchema = z.object({ mobile: mobileField.optional(), purpose: otpPurposeField });
export const verifyOtpSchema = z.object({ mobile: mobileField.optional(), code: codeField, purpose: otpPurposeField });

const matching = <T extends { password: string; confirmPassword: string }>(v: T) => v.password === v.confirmPassword;
const mismatch = { message: "passwords_do_not_match", path: ["confirmPassword"] };

export const registerSchema = z
  .object({ name: nameField, password: passwordField, confirmPassword: z.string({ message: "passwords_do_not_match" }) })
  .refine(matching, mismatch);

export const loginSchema = z.object({
  identifier: z.string({ message: "invalid_body" }).trim().min(1, "invalid_body").max(254, "invalid_body"),
  password: z.string({ message: "invalid_body" }).min(1, "invalid_body").max(MAX_PASSWORD_LENGTH, "invalid_credentials"),
  remember: z.boolean().optional().default(false),
});

export const forgotPasswordSchema = z.object({
  identifier: z.string({ message: "invalid_identifier" }).trim().min(1, "invalid_identifier").max(254, "invalid_identifier"),
});

/** New password after a verified SMS code (ticket cookie), or after an emailed reset link (`token`). */
export const resetPasswordSchema = z.union([
  z.object({ token: z.string().min(1).max(200), password: passwordField, confirmPassword: z.string().optional() })
    .refine((v) => v.confirmPassword === undefined || v.confirmPassword === v.password, mismatch),
  z.object({ password: passwordField, confirmPassword: z.string({ message: "passwords_do_not_match" }) }).refine(matching, mismatch),
]);

/**
 * Older clients send `email` or `mobile` instead of `identifier`; fold them in
 * before validating so both shapes keep working.
 */
export function withIdentifier(body: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!body) return null;
  if (body.identifier !== undefined) return body;
  return { ...body, identifier: body.mobile ?? body.email };
}

export type Parsed<T> = { ok: true; data: T } | { ok: false; error: string };

export function parse<T>(schema: z.ZodType<T>, body: unknown): Parsed<T> {
  const result = schema.safeParse(body ?? {});
  if (result.success) return { ok: true, data: result.data };
  // A union reports its branches' issues together; prefer the most specific code.
  const codes = collectCodes(result.error.issues);
  const preferred = codes.find((c) => c !== "invalid_body" && !c.startsWith("Invalid")) ?? "invalid_body";
  return { ok: false, error: /^[a-z_]+$/.test(preferred) ? preferred : "invalid_body" };
}

function collectCodes(issues: ReadonlyArray<{ message: string; code: string; errors?: unknown }>): string[] {
  const out: string[] = [];
  for (const issue of issues) {
    const nested = (issue as { errors?: Array<Array<{ message: string; code: string }>> }).errors;
    if (issue.code === "invalid_union" && Array.isArray(nested)) {
      for (const branch of nested) out.push(...collectCodes(branch));
    } else {
      out.push(issue.message);
    }
  }
  return out;
}
