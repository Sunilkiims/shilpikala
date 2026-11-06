import { getDb } from "@/lib/db";
import { getClientIp } from "@/lib/security/getClientIp";
import { maskMobile } from "@/lib/auth/mobile";

/**
 * Security audit trail. Records who did what, from where, and whether it
 * worked — never a password, code, token or full mobile number. Writing it is
 * best effort: a logging failure never changes the outcome of a request.
 */

export type AuthEvent =
  | "otp_sent" | "otp_send_failed" | "otp_skipped" | "otp_verified" | "otp_failed"
  | "register" | "login" | "logout" | "password_reset" | "mobile_added" | "rate_limited" | "csrf_blocked";

export type Outcome = "success" | "failure" | "blocked";

/** "+919876543210" → "+91 ••••• •3210"; "jane@example.com" → "j•••@example.com". */
export function maskSubject(subject: string | null | undefined): string | null {
  if (!subject) return null;
  if (subject.startsWith("+")) return maskMobile(subject);
  const at = subject.indexOf("@");
  if (at > 0) return `${subject[0]}•••${subject.slice(at)}`;
  return "•••";
}

export async function audit(
  request: Request | null,
  event: AuthEvent,
  outcome: Outcome,
  info: { customerId?: number | null; subject?: string | null; detail?: Record<string, string | number | boolean> } = {}
): Promise<void> {
  try {
    const db = await getDb();
    await db.query(
      `INSERT INTO auth_audit_log (event, outcome, customer_id, subject, ip, user_agent, detail)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        event,
        outcome,
        info.customerId ?? null,
        maskSubject(info.subject),
        request ? getClientIp(request) : null,
        request?.headers.get("user-agent")?.slice(0, 300) ?? null,
        info.detail ? JSON.stringify(info.detail) : null,
      ]
    );
  } catch (error) {
    console.warn("[audit] could not record", event, (error as Error).message);
  }
}
