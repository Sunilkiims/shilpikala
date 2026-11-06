import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { isolateStorageDir } from "@/test-support/tempStorageDir";
import { jsonRequest } from "@/test-support/request";

/**
 * Emailed confirmation codes for OLDER email accounts that never confirmed
 * their address (new sign-ups use a mobile number: see mobile-auth.test.ts).
 * Signing in to such an account emails a code instead of giving a session.
 */

const sendEmail = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock("@/lib/email/send", () => ({ sendEmail }));

type Handler = (r: Request) => Promise<Response>;
let resend: Handler, verifyCode: Handler, login: Handler, profile: Handler;
let customers: typeof import("@/lib/auth/customers");
let cleanup: () => void;
let ipCounter = 0;
const ip = () => `203.0.113.${++ipCounter % 250}`;

const EMAIL = "jane@example.com";
const PASSWORD = "a-good-password";

beforeEach(async () => {
  cleanup = isolateStorageDir();
  sendEmail.mockReset();
  sendEmail.mockResolvedValue(true);
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("ACCOUNT_EMAIL_FROM", "account@shilpikala.com");
  vi.stubEnv("SITE_URL", "https://shop.example.com");
  ({ POST: resend } = await import("@/app/api/auth/register/resend/route"));
  ({ POST: verifyCode } = await import("@/app/api/auth/register/verify/route"));
  ({ POST: login } = await import("@/app/api/auth/login/route"));
  ({ PATCH: profile } = await import("@/app/api/account/profile/route"));
  customers = await import("@/lib/auth/customers");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  cleanup();
});

const post = (h: Handler, body: unknown, address = ip()) => h(jsonRequest("http://x", { ip: address, body }));
const verifyWith = (code: string, email = EMAIL) => post(verifyCode, { email, code });

const otpMails = () => sendEmail.mock.calls.map((c) => c[0]).filter((m) => m.subject.startsWith("Verify your email address"));
const lastCode = () => /code is: (\d{6})/.exec(otpMails().at(-1)!.text)![1];
const wrongCode = () => (lastCode() === "000000" ? "111111" : "000000");

async function db() {
  return (await import("@/lib/db")).getDb();
}
const pendingRows = async () => (await (await db()).query("SELECT * FROM email_otps")).rows;
const ageCooldown = async () => (await db()).exec("UPDATE email_otps SET last_sent_at = now() - interval '2 minutes'");

async function legacyAccount(email = EMAIL) {
  const created = await customers.createCustomer({ email, name: "Jane", password: PASSWORD });
  if (created === "email_taken") throw new Error("taken");
  return created;
}
/** Signing in to the unconfirmed account sends the code. */
async function start(email = EMAIL) {
  const res = await post(login, { email, password: PASSWORD });
  expect(res.status).toBe(403);
  return res;
}

describe("signing in to an unconfirmed email account", () => {
  it("emails a code from account@ instead of a session; the code completes sign-in", async () => {
    await legacyAccount();
    const res = await start();
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(await res.json()).toMatchObject({ error: "email_not_verified", email: EMAIL, resendInSeconds: 60 });
    expect(otpMails()).toHaveLength(1);
    expect(otpMails()[0]).toMatchObject({ to: EMAIL, from: "ShilpiKala Account <account@shilpikala.com>" });

    const ok = await verifyWith(lastCode());
    expect(ok.status).toBe(201);
    expect(ok.headers.get("set-cookie")).toMatch(/sk_session=.*HttpOnly/);
    expect((await customers.getCustomerByEmail(EMAIL))?.emailVerified).toBe(true);
    expect(await customers.authenticate(EMAIL, PASSWORD)).toBeDefined();
    expect(await pendingRows()).toHaveLength(0);
  });

  it("sends no code to someone who doesn't know the password", async () => {
    await legacyAccount();
    const wrongPw = await post(login, { email: EMAIL, password: "not-the-password" });
    expect(wrongPw.status).toBe(401);
    expect(otpMails()).toHaveLength(0);
  });

  it("never stores the code itself", async () => {
    await legacyAccount();
    await start();
    expect(JSON.stringify(await pendingRows())).not.toContain(lastCode());
  });

  it("a never-confirmed session is not honoured (profile gives 401, /me says signed out)", async () => {
    const legacy = await legacyAccount();
    const token = await customers.createSession(legacy.id);
    const cookie = `sk_session=${token}`;
    expect(await customers.getCustomerBySession(token)).toBeUndefined();
    const res = await profile(jsonRequest("http://x", { method: "PATCH", headers: { cookie }, body: { name: "X" } }));
    expect(res.status).toBe(401);
    const me = await (await import("@/app/api/auth/me/route")).GET(new Request("http://x", { headers: { cookie } }));
    expect((await me.json()).customer).toBeNull();
  });

  it("a confirmed account signs in normally", async () => {
    const created = await legacyAccount();
    await customers.markEmailVerified(created.id);
    const res = await post(login, { email: EMAIL, password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/sk_session=/);
  });
});

describe("email codes: wrong, expired, reused, locked", () => {
  beforeEach(async () => {
    await legacyAccount();
    await start();
  });

  it("a wrong code is rejected and gives no session", async () => {
    const res = await verifyWith(wrongCode());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("invalid_code");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("malformed codes are rejected without spending an attempt", async () => {
    for (const code of ["12345", "1234567", "abcdef", ""]) expect((await verifyWith(code)).status).toBe(400);
    expect(((await pendingRows())[0] as { attempts: number }).attempts).toBe(0);
  });

  it("an expired code is rejected even when correct", async () => {
    const code = lastCode();
    await (await db()).exec("UPDATE email_otps SET expires_at = now() - interval '1 second'");
    const res = await verifyWith(code);
    expect((await res.json()).error).toBe("expired");
  });

  it("works once; simultaneous submissions give exactly one session", async () => {
    const code = lastCode();
    const results = await Promise.all([verifyWith(code), verifyWith(code), verifyWith(code)]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect((await verifyWith(code)).status).toBe(400);
  });

  it("five wrong tries lock the code until a new one is sent", async () => {
    const code = lastCode();
    for (let i = 0; i < 5; i++) await verifyWith(wrongCode());
    const locked = await verifyWith(code);
    expect(locked.status).toBe(429);
    expect((await locked.json()).error).toBe("too_many_attempts");
  });

  it("resend: blocked for 60 seconds, then a new code replaces the old one", async () => {
    const old = lastCode();
    const early = await post(resend, { email: EMAIL });
    expect(early.status).toBe(429);
    expect((await early.json()).error).toBe("cooldown");
    await ageCooldown();
    expect((await post(resend, { email: EMAIL })).status).toBe(200);
    expect(otpMails()).toHaveLength(2);
    const fresh = lastCode();
    if (fresh !== old) expect((await verifyWith(old)).status).toBe(400);
    expect((await verifyWith(fresh)).status).toBe(201);
  });

  it("these endpoints only take email addresses", async () => {
    expect((await post(verifyCode, { mobile: "9876543210", code: "123456" })).status).toBe(400);
    expect((await post(resend, { identifier: "9876543210" })).status).toBe(400);
  });
});

describe("delivery failure", () => {
  it("reports email_failed, gives no session, and allows an immediate retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await legacyAccount();
    sendEmail.mockResolvedValue(false);
    const failed = await post(login, { email: EMAIL, password: PASSWORD });
    expect(failed.status).toBe(502);
    expect((await failed.json()).error).toBe("email_failed");
    sendEmail.mockResolvedValue(true);
    await start();
    expect(otpMails().length).toBeGreaterThanOrEqual(2);
  });
});

describe("housekeeping", () => {
  it("removes codes that expired long ago", async () => {
    await legacyAccount("stale@example.com");
    await legacyAccount("fresh@example.com");
    await start("stale@example.com");
    await (await db()).exec("UPDATE email_otps SET expires_at = now() - interval '3 hours'");
    await start("fresh@example.com");
    expect((await pendingRows()).map((r) => (r as { email: string }).email)).toEqual(["fresh@example.com"]);
  });
});
