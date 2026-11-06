import { cookies } from "next/headers";
import { getCustomerBySession, SESSION_TTL_MS, type CustomerAccount } from "@/lib/auth/customers";
import type { OtpPurpose } from "@/lib/auth/otp";

export const SESSION_COOKIE = "sk_session";
/** Which number / purpose an OTP step is for (not secret: it's the person's own number). */
export const OTP_FLOW_COOKIE = "sk_otp_flow";
/** Proof the code was verified; spent by "create account" / "set new password". */
export const OTP_TICKET_COOKIE = "sk_otp_ticket";

const FLOW_MAX_AGE_S = 15 * 60;
const TICKET_MAX_AGE_S = 10 * 60;

function readCookie(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
}

/** For route handlers (works with a plain Request, so it's easy to test). */
export async function getCustomerFromRequest(request: Request): Promise<CustomerAccount | undefined> {
  return getCustomerBySession(readCookie(request.headers.get("cookie"), SESSION_COOKIE));
}

export function sessionTokenFromRequest(request: Request): string | undefined {
  return readCookie(request.headers.get("cookie"), SESSION_COOKIE);
}

/** For Server Components / server actions. */
export async function getCurrentCustomer(): Promise<CustomerAccount | undefined> {
  const store = await cookies();
  return getCustomerBySession(store.get(SESSION_COOKIE)?.value);
}

function secureFlag(): string {
  return process.env.NODE_ENV === "production" ? "; Secure" : "";
}

/**
 * The sign-in cookie. "Remember me" (persistent) keeps it for 30 days;
 * otherwise it is a browser-session cookie (and the server-side session
 * expires after a day regardless).
 */
export function sessionCookieHeader(token: string, options: { persistent?: boolean } = {}): string {
  const persistent = options.persistent ?? true;
  const maxAge = persistent ? `; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}` : "";
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax${maxAge}${secureFlag()}`;
}

export function clearSessionCookieHeader(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag()}`;
}

// ---- OTP step cookies --------------------------------------------------

export type OtpFlow = { mobile: string; purpose: OtpPurpose; expiresAt: number; resendAt: number };

export function otpFlowCookieHeader(flow: OtpFlow): string {
  const value = Buffer.from(JSON.stringify({ m: flow.mobile, p: flow.purpose, e: flow.expiresAt, r: flow.resendAt })).toString("base64url");
  return `${OTP_FLOW_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${FLOW_MAX_AGE_S}${secureFlag()}`;
}

export function parseOtpFlow(value: string | undefined): OtpFlow | null {
  if (!value) return null;
  try {
    const raw = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Record<string, unknown>;
    const purpose = raw.p;
    if (typeof raw.m !== "string" || !/^\+91[6-9]\d{9}$/.test(raw.m)) return null;
    if (purpose !== "REGISTRATION" && purpose !== "PASSWORD_RESET" && purpose !== "ADD_MOBILE") return null;
    return { mobile: raw.m, purpose, expiresAt: Number(raw.e) || 0, resendAt: Number(raw.r) || 0 };
  } catch {
    return null;
  }
}

export const otpFlowFromRequest = (request: Request) => parseOtpFlow(readCookie(request.headers.get("cookie"), OTP_FLOW_COOKIE));
export const otpTicketFromRequest = (request: Request) => readCookie(request.headers.get("cookie"), OTP_TICKET_COOKIE);

export function otpTicketCookieHeader(ticket: string): string {
  return `${OTP_TICKET_COOKIE}=${ticket}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${TICKET_MAX_AGE_S}${secureFlag()}`;
}

/** Both OTP cookies, cleared — once the step they were for is finished. */
export function clearOtpCookieHeaders(): string[] {
  return [
    `${OTP_FLOW_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureFlag()}`,
    `${OTP_TICKET_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureFlag()}`,
  ];
}

/** For the OTP pages (Server Components). */
export async function currentOtpFlow(): Promise<OtpFlow | null> {
  return parseOtpFlow((await cookies()).get(OTP_FLOW_COOKIE)?.value);
}

export async function currentOtpTicket(): Promise<string | undefined> {
  return (await cookies()).get(OTP_TICKET_COOKIE)?.value;
}
