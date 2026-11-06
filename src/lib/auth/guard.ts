import { NextResponse } from "next/server";
import { getClientIp } from "@/lib/security/getClientIp";
import { isRateLimited, recordAttempt, secondsUntilReset } from "@/lib/security/rateLimiter";
import { hitLimit, peekLimit } from "@/lib/security/rateLimitStore";
import { publicBaseUrl } from "@/lib/config/emailLinks";
import { audit, type AuthEvent } from "@/lib/auth/audit";

/** Counts the attempt and returns a 429 response if the bucket is full (in-memory, per process). */
export function limitAttempts(
  request: Request,
  bucket: string,
  limit: number,
  windowMs: number
): NextResponse | null {
  const key = `${bucket}:${getClientIp(request)}`;
  if (isRateLimited(key, limit, windowMs)) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(secondsUntilReset(key, windowMs)) } }
    );
  }
  recordAttempt(key, windowMs);
  return null;
}

const tooMany = (retryAfterSeconds: number) =>
  NextResponse.json(
    { error: "rate_limited", retryAfterSeconds },
    { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } }
  );

export type Limit = { limit: number; windowMs: number };

/**
 * Database-backed limits (shared by every server process): one counter per
 * IP and, when `subject` is given (a mobile number / email), one per subject,
 * so neither many numbers from one IP nor one number from many IPs gets
 * through. Returns a 429 response, or null to carry on.
 */
export async function limitByIpAndSubject(
  request: Request,
  bucket: string,
  perIp: Limit,
  subject?: { value: string; limit: Limit } | null
): Promise<NextResponse | null> {
  const ip = await hitLimit(`${bucket}:ip:${getClientIp(request)}`, perIp.limit, perIp.windowMs);
  if (ip.limited) {
    await audit(request, "rate_limited", "blocked", { detail: { bucket, by: "ip" } });
    return tooMany(ip.retryAfterSeconds);
  }
  if (subject) {
    const s = await hitLimit(`${bucket}:subject:${subject.value}`, subject.limit.limit, subject.limit.windowMs);
    if (s.limited) {
      await audit(request, "rate_limited", "blocked", { subject: subject.value, detail: { bucket, by: "subject" } });
      return tooMany(s.retryAfterSeconds);
    }
  }
  return null;
}

/** "Failures only" limits: check before acting, count with `recordFailure` only when it fails. */
export async function failureLimitReached(key: string, limit: Limit): Promise<number | null> {
  const r = await peekLimit(key, limit.limit, limit.windowMs);
  return r.limited ? r.retryAfterSeconds : null;
}

export async function recordFailure(key: string, limit: Limit): Promise<void> {
  await hitLimit(key, limit.limit, limit.windowMs);
}

export { tooMany };

/**
 * CSRF defence for the JSON auth endpoints (on top of SameSite cookies):
 *  - the body must be JSON (an HTML form on another site can't send that
 *    without a CORS preflight, which we never grant);
 *  - a browser's Origin, when present, must be this site;
 *  - Sec-Fetch-Site, when present, must not be "cross-site".
 */
export async function rejectCrossSite(
  request: Request,
  options: { requireJson?: boolean; event?: AuthEvent } = {}
): Promise<NextResponse | null> {
  const event = options.event ?? "csrf_blocked";
  const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if ((options.requireJson ?? true) && type !== "application/json") {
    return NextResponse.json({ error: "unsupported_media_type" }, { status: 415 });
  }
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  let allowed = true;
  if (origin) {
    let host = "";
    try {
      host = new URL(origin).host;
    } catch {
      allowed = false;
    }
    if (allowed) {
      const own = new Set<string>();
      const forwarded = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
      const hostHeader = request.headers.get("host");
      if (forwarded) own.add(forwarded);
      if (hostHeader) own.add(hostHeader);
      try {
        own.add(new URL(publicBaseUrl()).host);
      } catch {
        /* no configured URL */
      }
      try {
        own.add(new URL(request.url).host);
      } catch {
        /* relative URL in tests */
      }
      allowed = own.has(host);
    }
  } else if (fetchSite === "cross-site") {
    allowed = false;
  }
  if (allowed) return null;
  await audit(request, event, "blocked", { detail: { origin: origin ?? "", fetchSite: fetchSite ?? "" } });
  return NextResponse.json({ error: "forbidden" }, { status: 403 });
}

export async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    return body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
