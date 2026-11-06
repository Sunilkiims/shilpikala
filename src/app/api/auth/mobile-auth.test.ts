import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { isolateStorageDir } from "@/test-support/tempStorageDir";

/**
 * Mobile OTP + password authentication, end to end through the route
 * handlers, with AWS End User Messaging mocked.
 */

const sendEmail = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock("@/lib/email/send", () => ({ sendEmail }));

const aws = vi.hoisted(() => ({
  sends: [] as Array<{ input: Record<string, unknown>; region: string }>,
  fail: null as null | { name: string; message: string; Reason?: string },
}));
vi.mock("@aws-sdk/client-pinpoint-sms-voice-v2", () => ({
  PinpointSMSVoiceV2Client: class {
    region: string;
    constructor(config: { region: string }) { this.region = config.region; }
    async send(command: { input: Record<string, unknown> }) {
      if (aws.fail) throw Object.assign(new Error(aws.fail.message), { name: aws.fail.name, Reason: aws.fail.Reason });
      aws.sends.push({ input: command.input, region: this.region });
      return { MessageId: `msg-${aws.sends.length}` };
    }
  },
  SendTextMessageCommand: class {
    input: Record<string, unknown>;
    constructor(input: Record<string, unknown>) { this.input = input; }
  },
}));

type Handler = (r: Request) => Promise<Response>;
const h = {} as Record<"sendOtp" | "verifyOtp" | "register" | "login" | "logout" | "forgot" | "reset", Handler> & { me: Handler };
let customers: typeof import("@/lib/auth/customers");
let cleanup: () => void;
let ipCounter = 0;
const nextIp = () => `192.0.2.${(++ipCounter % 250) + 1}`;

const MOBILE = "+919876543210";
const TYPED = "98765 43210";
const PASSWORD = "terracotta mandala 42";

beforeEach(async () => {
  cleanup = isolateStorageDir();
  aws.sends = [];
  aws.fail = null;
  sendEmail.mockReset();
  sendEmail.mockResolvedValue(true);
  vi.stubEnv("SITE_URL", "https://shop.example.com");
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("ACCOUNT_EMAIL_FROM", "account@shilpikala.com");
  vi.stubEnv("SMS_PROVIDER", "aws");
  vi.stubEnv("AWS_REGION", "ap-south-1");
  vi.stubEnv("AWS_SMS_SENDER_ID", "SHLPKL");
  vi.stubEnv("AWS_SMS_ENTITY_ID", "1101111111111111111");
  vi.stubEnv("AWS_SMS_TEMPLATE_ID", "1107222222222222222");
  vi.stubEnv("AWS_SMS_DRY_RUN", "");
  ({ POST: h.sendOtp } = await import("@/app/api/auth/send-otp/route"));
  ({ POST: h.verifyOtp } = await import("@/app/api/auth/verify-otp/route"));
  ({ POST: h.register } = await import("@/app/api/auth/register/route"));
  ({ POST: h.login } = await import("@/app/api/auth/login/route"));
  ({ POST: h.logout } = await import("@/app/api/auth/logout/route"));
  ({ POST: h.forgot } = await import("@/app/api/auth/forgot-password/route"));
  ({ POST: h.reset } = await import("@/app/api/auth/reset-password/route"));
  ({ GET: h.me } = await import("@/app/api/auth/me/route"));
  customers = await import("@/lib/auth/customers");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  cleanup();
});

// ---- a tiny browser: cookie jar + JSON requests ---------------------------

class Browser {
  jar = new Map<string, string>();
  ip = nextIp();
  headers: Record<string, string> = {};

  cookieHeader() {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  absorb(res: Response) {
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const [name, ...rest] = pair.split("=");
      if (/Max-Age=0/i.test(line)) this.jar.delete(name);
      else this.jar.set(name, rest.join("="));
    }
    return res;
  }
  async post(handler: Handler, body: unknown, extra: Record<string, string> = {}) {
    const req = new Request("http://shop.example.com/api/auth/x", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": this.ip, host: "shop.example.com", cookie: this.cookieHeader(), ...this.headers, ...extra },
      body: JSON.stringify(body),
    });
    return this.absorb(await handler(req));
  }
  async get(handler: Handler) {
    return handler(new Request("http://shop.example.com/api/auth/me", { headers: { cookie: this.cookieHeader() } }));
  }
}

const lastSmsCode = () => /^(\d{6}) is your/.exec(String(aws.sends.at(-1)!.input.MessageBody))![1];
const wrong = (code: string) => (code === "000000" ? "111111" : "000000");
async function db() {
  return (await import("@/lib/db")).getDb();
}
const rows = async (sql: string, params: unknown[] = []) => (await (await db()).query(sql, params)).rows as Array<Record<string, unknown>>;
const ageCooldown = async () => (await db()).exec("UPDATE otp_verifications SET last_sent_at = now() - interval '2 minutes'");

/** Full sign-up in one browser; returns it signed in. */
async function signUp(b = new Browser(), mobile = TYPED, name = "Ravi Kumar") {
  expect((await b.post(h.sendOtp, { mobile, purpose: "REGISTRATION" })).status).toBe(200);
  expect((await b.post(h.verifyOtp, { code: lastSmsCode(), purpose: "REGISTRATION" })).status).toBe(200);
  const res = await b.post(h.register, { name, password: PASSWORD, confirmPassword: PASSWORD });
  expect(res.status).toBe(201);
  return { b, res, customer: (await res.json()).customer };
}

// ---- Registration -----------------------------------------------------------

describe("successful registration", () => {
  it("verifies the number by SMS first, then creates the account and signs in", async () => {
    const b = new Browser();
    const sent = await b.post(h.sendOtp, { mobile: TYPED, purpose: "REGISTRATION" });
    expect(sent.status).toBe(200);
    expect(await sent.json()).toEqual({
      status: "otp_sent", purpose: "REGISTRATION", mobile: "+91 ••••• •3210", expiresInSeconds: 300, resendInSeconds: 60,
    });
    expect(sent.headers.getSetCookie().join()).toMatch(/sk_otp_flow=.*HttpOnly; SameSite=Strict/);

    // Sent through AWS End User Messaging, transactional, with the India DLT IDs.
    expect(aws.sends).toHaveLength(1);
    expect(aws.sends[0].region).toBe("ap-south-1");
    expect(aws.sends[0].input).toMatchObject({
      DestinationPhoneNumber: MOBILE,
      OriginationIdentity: "SHLPKL",
      MessageType: "TRANSACTIONAL",
      TimeToLive: 300,
      DestinationCountryParameters: { IN_ENTITY_ID: "1101111111111111111", IN_TEMPLATE_ID: "1107222222222222222" },
    });
    expect(aws.sends[0].input.MessageBody).toMatch(/^\d{6} is your ShilpiKala verification code\. It expires in 5 minutes\. Never share it with anyone\.$/);
    expect(aws.sends[0].input).not.toHaveProperty("DryRun");

    // Nothing exists until the code is verified.
    expect(await customers.getCustomerByMobile(MOBILE)).toBeUndefined();
    const verified = await b.post(h.verifyOtp, { code: lastSmsCode(), purpose: "REGISTRATION" });
    expect(verified.status).toBe(200);
    expect(await verified.json()).toEqual({ verified: true, next: "/create-account" });
    expect(b.jar.has("sk_otp_ticket")).toBe(true);
    expect(await customers.getCustomerByMobile(MOBILE)).toBeUndefined();

    const created = await b.post(h.register, { name: "  Ravi   Kumar ", password: PASSWORD, confirmPassword: PASSWORD });
    expect(created.status).toBe(201);
    const { customer } = await created.json();
    expect(customer).toMatchObject({ name: "Ravi Kumar", mobile: MOBILE, mobileVerified: true, email: null });
    expect(JSON.stringify(customer)).not.toMatch(/password|hash/i);
    const cookie = created.headers.getSetCookie().find((c) => c.startsWith("sk_session="))!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Max-Age=2592000/);
    // The OTP cookies are cleared, and the OTP row is marked consumed.
    expect(b.jar.has("sk_otp_ticket")).toBe(false);
    expect(b.jar.has("sk_otp_flow")).toBe(false);
    expect((await rows("SELECT consumed_at FROM otp_verifications"))[0].consumed_at).not.toBeNull();

    // Signed in, with an Argon2id password hash.
    expect((await (await b.get(h.me)).json()).customer).toEqual({ name: "Ravi Kumar", email: null, mobile: "+91 98765 43210" });
    expect(String((await rows("SELECT password_hash FROM customers"))[0].password_hash)).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
  });

  it("stores only a keyed hash of the code (AUTH_SECRET), and logs no code or password anywhere", async () => {
    const { b } = await signUp();
    void b;
    const code = /^(\d{6})/.exec(String(aws.sends[0].input.MessageBody))![1];
    const otpRows = JSON.stringify(await rows("SELECT * FROM otp_verifications"));
    const logs = JSON.stringify([await rows("SELECT * FROM sms_log"), await rows("SELECT * FROM auth_audit_log"), await rows("SELECT * FROM sessions")]);
    for (const text of [otpRows, logs]) {
      expect(text).not.toContain(code);
      expect(text).not.toContain(PASSWORD);
    }
    expect(logs).not.toContain("9876543210"); // logs keep only a masked number
    expect(await rows("SELECT provider, status, mobile_masked, provider_message_id FROM sms_log")).toEqual([
      { provider: "aws", status: "ACCEPTED", mobile_masked: "+91 ••••• •3210", provider_message_id: "msg-1" },
    ]);
    const events = (await rows("SELECT event, outcome FROM auth_audit_log ORDER BY id")).map((r) => `${r.event}:${r.outcome}`);
    expect(events).toEqual(["otp_sent:success", "otp_verified:success", "register:success"]);
  });

  it("the stored hash is keyed: with a different AUTH_SECRET the right code no longer matches", async () => {
    const b = new Browser();
    await b.post(h.sendOtp, { mobile: TYPED, purpose: "REGISTRATION" });
    vi.stubEnv("AUTH_SECRET", "a-completely-different-secret-value-xyz");
    const res = await b.post(h.verifyOtp, { code: lastSmsCode(), purpose: "REGISTRATION" });
    expect(res.status).toBe(400);
  });

  it("refuses to issue codes in production without a proper AUTH_SECRET", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_SECRET", "too-short");
    const b = new Browser();
    const res = await b.post(h.sendOtp, { mobile: TYPED, purpose: "REGISTRATION" });
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe("service_unavailable");
    expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/AUTH_SECRET must be at least 32 characters/));
    expect(aws.sends).toHaveLength(0);
  });
});

describe("invalid, expired and reused codes", () => {
  it("a wrong code is rejected, counts as an attempt, and gives no ticket", async () => {
    const b = new Browser();
    await b.post(h.sendOtp, { mobile: TYPED, purpose: "REGISTRATION" });
    const res = await b.post(h.verifyOtp, { code: wrong(lastSmsCode()), purpose: "REGISTRATION" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("invalid_code");
    expect(b.jar.has("sk_otp_ticket")).toBe(false);
    expect((await rows("SELECT attempts FROM otp_verifications"))[0].attempts).toBe(1);
  });

  it("malformed codes are rejected by validation without spending an attempt", async () => {
    const b = new Browser();
    await b.post(h.sendOtp, { mobile: TYPED, purpose: "REGISTRATION" });
    for (const code of ["12345", "1234567", "abcdef", 123456, ""]) {
      expect((await b.post(h.verifyOtp, { code, purpose: "REGISTRATION" })).status).toBe(400);
    }
    expect((await rows("SELECT attempts FROM otp_verifications"))[0].attempts).toBe(0);
  });

  it("an expired code (over 5 minutes) is rejected even when correct", async () => {
    const b = new Browser();
    await b.post(h.sendOtp, { mobile: TYPED, purpose: "REGISTRATION" });
    await (await db()).exec("UPDATE otp_verifications SET expires_at = now() - interval '1 second'");
    const res = await b.post(h.verifyOtp, { code: lastSmsCode(), purpose: "REGISTRATION" });
    expect((await res.json()).error).toBe("expired");
  });

  it("a code works once, and its ticket creates exactly one account", async () => {
    const b = new Browser();
    await b.post(h.sendOtp, { mobile: TYPED, purpose: "REGISTRATION" });
    const code = lastSmsCode();
    expect((await b.post(h.verifyOtp, { code, purpose: "REGISTRATION" })).status).toBe(200);
    expect((await b.post(h.verifyOtp, { code, purpose: "REGISTRATION" })).status).toBe(400); // replay
    const ticket = b.jar.get("sk_otp_ticket")!;
    expect((await b.post(h.register, { name: "Ravi", password: PASSWORD, confirmPassword: PASSWORD })).status).toBe(201);
    // Replaying the ticket (e.g. a copied cookie) does nothing.
    const replay = await b.post(h.register, { name: "Ravi", password: PASSWORD, confirmPassword: PASSWORD }, { cookie: `sk_otp_ticket=${ticket}` });
    expect(replay.status).toBe(400);
    expect((await replay.json()).error).toBe("verification_required");
    expect(await rows("SELECT id FROM customers")).toHaveLength(1);
  });

  it("concurrent verification of the right code: exactly one wins", async () => {
    const b = new Browser();
    await b.post(h.sendOtp, { mobile: TYPED, purpose: "REGISTRATION" });
    const code = lastSmsCode();
    const results = await Promise.all([1, 2, 3, 4].map(() => b.post(h.verifyOtp, { code, purpose: "REGISTRATION" })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
  });

  it("concurrent account creation with one ticket: exactly one account", async () => {
    const b = new Browser();
    await b.post(h.sendOtp, { mobile: TYPED, purpose: "REGISTRATION" });
    await b.post(h.verifyOtp, { code: lastSmsCode(), purpose: "REGISTRATION" });
    const body = { name: "Ravi", password: PASSWORD, confirmPassword: PASSWORD };
    const results = await Promise.all([b.post(h.register, body), b.post(h.register, body), b.post(h.register, body)]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await rows("SELECT id FROM customers")).toHaveLength(1);
  });

  it("five wrong codes lock it — even the right code is then refused — until a new one is sent", async () => {
    const b = new Browser();
    await b.post(h.sendOtp, { mobile: TYPED, purpose: "REGISTRATION" });
    const code = lastSmsCode();
    for (let i = 0; i < 5; i++) await b.post(h.verifyOtp, { code: wrong(code), purpose: "REGISTRATION" });
    const locked = await b.post(h.verifyOtp, { code, purpose: "REGISTRATION" });
    expect(locked.status).toBe(429);
    expect((await locked.json()).error).toBe("too_many_attempts");
    await ageCooldown();
    await b.post(h.sendOtp, { purpose: "REGISTRATION" });
    expect((await b.post(h.verifyOtp, { code: lastSmsCode(), purpose: "REGISTRATION" })).status).toBe(200);
  });

  it("the account form needs a verified number, matching passwords, and a non-trivial password", async () => {
    const fresh = new Browser();
    const none = await fresh.post(h.register, { name: "X", password: PASSWORD, confirmPassword: PASSWORD });
    expect((await none.json()).error).toBe("verification_required");

    const b = new Browser();
    await b.post(h.sendOtp, { mobile: TYPED, purpose: "REGISTRATION" });
    await b.post(h.verifyOtp, { code: lastSmsCode(), purpose: "REGISTRATION" });
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ name: "Ravi", password: PASSWORD, confirmPassword: "different one" }, "passwords_do_not_match"],
      [{ name: "Ravi", password: "short", confirmPassword: "short" }, "password_too_short"],
      [{ name: "Ravi", password: "password123", confirmPassword: "password123" }, "password_too_common"],
      [{ name: "Ravi", password: "9876543210", confirmPassword: "9876543210" }, "password_too_common"],
      [{ name: "   ", password: PASSWORD, confirmPassword: PASSWORD }, "invalid_name"],
      [{ name: "Ravi", password: 12345678, confirmPassword: 12345678 }, "invalid_password"],
    ];
    for (const [body, error] of cases) {
      const res = await b.post(h.register, body);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe(error);
    }
    // None of those used up the ticket.
    expect((await b.post(h.register, { name: "Ravi", password: PASSWORD, confirmPassword: PASSWORD })).status).toBe(201);
  });

  it("a code for one purpose can't be used for another", async () => {
    await signUp();
    const b = new Browser();
    await b.post(h.forgot, { mobile: TYPED });
    const resetCode = lastSmsCode();
    const asRegistration = await b.post(h.verifyOtp, { mobile: TYPED, code: resetCode, purpose: "REGISTRATION" });
    expect(asRegistration.status).toBe(400);
  });
});

describe("duplicate mobile numbers", () => {
  it("a registered number is refused at the first step, with no SMS", async () => {
    await signUp();
    aws.sends = [];
    const b = new Browser();
    const res = await b.post(h.sendOtp, { mobile: "+91 98765-43210", purpose: "REGISTRATION" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("mobile_taken");
    expect(aws.sends).toHaveLength(0);
  });

  it("the database refuses a second account for the same number, even if both got past the first step", async () => {
    const tx = await db();
    const first = await customers.createVerifiedMobileCustomer(tx, { mobile: MOBILE, name: "A", passwordHash: "x" });
    const second = await customers.createVerifiedMobileCustomer(tx, { mobile: MOBILE, name: "B", passwordHash: "y" });
    expect(first).not.toBe("mobile_taken");
    expect(second).toBe("mobile_taken");
  });
});

// ---- Login ------------------------------------------------------------------

describe("login", () => {
  it("signs in with the number typed any usual way; 'remember me' decides the cookie lifetime", async () => {
    await signUp();
    for (const typed of ["9876543210", "+91 98765 43210", "098765-43210"]) {
      const b = new Browser();
      const res = await b.post(h.login, { mobile: typed, password: PASSWORD });
      expect(res.status).toBe(200);
      expect((await res.json()).customer.mobile).toBe(MOBILE);
      const cookie = res.headers.getSetCookie().find((c) => c.startsWith("sk_session="))!;
      expect(cookie).toMatch(/HttpOnly; SameSite=Lax/);
      expect(cookie).not.toMatch(/Max-Age/); // browser-session cookie
    }
    const remembered = await new Browser().post(h.login, { identifier: TYPED, password: PASSWORD, remember: true });
    expect(remembered.headers.getSetCookie().find((c) => c.startsWith("sk_session="))).toMatch(/Max-Age=2592000/);
    const sessions = await rows("SELECT persistent, expires_at FROM sessions ORDER BY created_at");
    const short = sessions.find((s) => s.persistent === false)!;
    expect(new Date(String(short.expires_at)).getTime() - Date.now()).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
  });

  it("an incorrect password and an unknown number get the same answer", async () => {
    await signUp();
    const wrongPw = await new Browser().post(h.login, { identifier: TYPED, password: "not the password" });
    const unknown = await new Browser().post(h.login, { identifier: "9123456789", password: PASSWORD });
    expect(wrongPw.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(await wrongPw.json()).toEqual(await unknown.json());
    expect(wrongPw.headers.getSetCookie()).toEqual([]);
  });

  it("rotates the session: a token the browser already had stops working", async () => {
    const { b } = await signUp();
    const before = b.jar.get("sk_session")!;
    expect((await b.post(h.login, { identifier: TYPED, password: PASSWORD })).status).toBe(200);
    expect(b.jar.get("sk_session")).not.toBe(before);
    expect(await customers.getCustomerBySession(before)).toBeUndefined();
    expect((await (await b.get(h.me)).json()).customer).not.toBeNull();
  });

  it("logout ends the session server-side", async () => {
    const { b } = await signUp();
    const token = b.jar.get("sk_session")!;
    expect((await b.post(h.logout, {})).status).toBe(200);
    expect(await customers.getCustomerBySession(token)).toBeUndefined();
    expect((await (await b.get(h.me)).json()).customer).toBeNull();
  });

  it("older scrypt password hashes still work and are upgraded to Argon2id on sign-in", async () => {
    const { scryptSync, randomBytes } = await import("node:crypto");
    await signUp();
    const salt = randomBytes(16);
    const legacy = ["scrypt", 16384, 8, 1, salt.toString("base64url"), scryptSync(PASSWORD, salt, 64, { N: 16384, r: 8, p: 1 }).toString("base64url")].join("$");
    await (await db()).query("UPDATE customers SET password_hash = $1", [legacy]);
    expect((await new Browser().post(h.login, { identifier: TYPED, password: PASSWORD })).status).toBe(200);
    expect(String((await rows("SELECT password_hash FROM customers"))[0].password_hash)).toMatch(/^\$argon2id\$/);
    expect((await new Browser().post(h.login, { identifier: TYPED, password: PASSWORD })).status).toBe(200);
  });
});

// ---- Password reset -----------------------------------------------------------

describe("password reset", () => {
  it("answers identically for registered and unregistered numbers, and only texts real accounts", async () => {
    await signUp();
    aws.sends = [];
    const known = await new Browser().post(h.forgot, { mobile: TYPED });
    const knownSms = aws.sends.length;
    const unknown = await new Browser().post(h.forgot, { mobile: "9123456789" });
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    const strip = (v: Record<string, unknown>) => ({ ...v, mobile: "masked" });
    expect(strip(await known.json())).toEqual(strip(await unknown.json()));
    expect(known.headers.getSetCookie().map((c) => c.split("=")[0])).toEqual(unknown.headers.getSetCookie().map((c) => c.split("=")[0]));
    expect(knownSms).toBe(1);
    expect(aws.sends).toHaveLength(1);
    // A guessed code for an unregistered number never works.
    const b = new Browser();
    await b.post(h.forgot, { mobile: "9123456780" });
    expect((await b.post(h.verifyOtp, { code: "123456", purpose: "PASSWORD_RESET" })).status).toBe(400);
  });

  it("verifies the code, sets the new password, signs out every session, and can't be replayed", async () => {
    const { b: phone } = await signUp();
    const laptop = new Browser();
    await laptop.post(h.login, { identifier: TYPED, password: PASSWORD, remember: true });
    const oldTokens = [phone.jar.get("sk_session")!, laptop.jar.get("sk_session")!];

    const b = new Browser();
    expect((await b.post(h.forgot, { identifier: "9876543210" })).status).toBe(200);
    const verified = await b.post(h.verifyOtp, { code: lastSmsCode(), purpose: "PASSWORD_RESET" });
    expect(await verified.json()).toEqual({ verified: true, next: "/reset-password" });
    const ticket = b.jar.get("sk_otp_ticket")!;

    const NEW = "a brand new passphrase";
    const done = await b.post(h.reset, { password: NEW, confirmPassword: NEW });
    expect(done.status).toBe(200);
    expect(await done.json()).toEqual({ ok: true, redirect: "/login?reset=1" });

    for (const token of oldTokens) expect(await customers.getCustomerBySession(token)).toBeUndefined();
    expect(await rows("SELECT 1 FROM sessions")).toHaveLength(0);
    expect((await new Browser().post(h.login, { identifier: TYPED, password: PASSWORD })).status).toBe(401);
    expect((await new Browser().post(h.login, { identifier: TYPED, password: NEW })).status).toBe(200);

    const replay = await b.post(h.reset, { password: "yet another phrase", confirmPassword: "yet another phrase" }, { cookie: `sk_otp_ticket=${ticket}` });
    expect((await replay.json()).error).toBe("verification_required");
    const events = (await rows("SELECT event FROM auth_audit_log WHERE event = 'password_reset'")).length;
    expect(events).toBe(1);
  });

  it("a reset without a verified code, or with mismatched passwords, changes nothing", async () => {
    await signUp();
    expect((await (await new Browser().post(h.reset, { password: "whatever phrase", confirmPassword: "whatever phrase" })).json()).error).toBe("verification_required");
    const b = new Browser();
    await b.post(h.forgot, { mobile: TYPED });
    await b.post(h.verifyOtp, { code: lastSmsCode(), purpose: "PASSWORD_RESET" });
    expect((await (await b.post(h.reset, { password: "one long phrase", confirmPassword: "two long phrase" })).json()).error).toBe("passwords_do_not_match");
    expect((await new Browser().post(h.login, { identifier: TYPED, password: PASSWORD })).status).toBe(200);
  });
});

// ---- Resend limits -------------------------------------------------------------

describe("resend limits", () => {
  it("60-second cooldown, then a new code that replaces the old one; at most 5 codes an hour", async () => {
    const b = new Browser();
    await b.post(h.sendOtp, { mobile: TYPED, purpose: "REGISTRATION" });
    const first = lastSmsCode();
    const early = await b.post(h.sendOtp, { purpose: "REGISTRATION" }); // resend uses the step cookie
    expect(early.status).toBe(429);
    const body = await early.json();
    expect(body.error).toBe("cooldown");
    expect(body.retryAfterSeconds).toBeGreaterThan(0);
    expect(body.retryAfterSeconds).toBeLessThanOrEqual(60);
    expect(aws.sends).toHaveLength(1);

    await ageCooldown();
    expect((await b.post(h.sendOtp, { purpose: "REGISTRATION" })).status).toBe(200);
    const second = lastSmsCode();
    if (second !== first) expect((await b.post(h.verifyOtp, { code: first, purpose: "REGISTRATION" })).status).toBe(400);

    for (let i = 0; i < 3; i++) {
      await ageCooldown();
      expect((await b.post(h.sendOtp, { purpose: "REGISTRATION" })).status).toBe(200);
    }
    await ageCooldown();
    const sixth = await b.post(h.sendOtp, { purpose: "REGISTRATION" });
    expect(sixth.status).toBe(429);
    expect((await sixth.json()).error).toBe("otp_limit");
    expect(aws.sends).toHaveLength(5);
  });
});

// ---- AWS failures ------------------------------------------------------------------

describe("AWS SMS failures", () => {
  it("a rejected SMS returns sms_failed, is logged with the AWS error, and can be retried at once", async () => {
    aws.fail = { name: "ValidationException", message: "Destination phone number not verified in the SMS sandbox", Reason: "DESTINATION_PHONE_NUMBER_NOT_VERIFIED" };
    const b = new Browser();
    const res = await b.post(h.sendOtp, { mobile: TYPED, purpose: "REGISTRATION" });
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe("sms_failed");
    expect(await rows("SELECT status, error_code FROM sms_log")).toEqual([
      { status: "FAILED", error_code: "ValidationException:DESTINATION_PHONE_NUMBER_NOT_VERIFIED" },
    ]);
    expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/sandbox/));

    aws.fail = null;
    expect((await b.post(h.sendOtp, { mobile: TYPED, purpose: "REGISTRATION" })).status).toBe(200);
  });

  it("a failed SMS during password reset still gives the generic answer", async () => {
    await signUp();
    aws.fail = { name: "ThrottlingException", message: "Rate exceeded" };
    const res = await new Browser().post(h.forgot, { mobile: TYPED });
    expect(res.status).toBe(200);
    expect((await rows("SELECT status FROM sms_log ORDER BY id DESC LIMIT 1"))[0].status).toBe("FAILED");
  });

  it("sandbox testing: AWS_SMS_DRY_RUN validates with AWS without delivering", async () => {
    vi.stubEnv("AWS_SMS_DRY_RUN", "true");
    expect((await new Browser().post(h.sendOtp, { mobile: TYPED, purpose: "REGISTRATION" })).status).toBe(200);
    expect(aws.sends[0].input.DryRun).toBe(true);
    expect((await rows("SELECT status FROM sms_log"))[0].status).toBe("DRY_RUN");
  });

  it("never sends without the DLT entity and template IDs", async () => {
    vi.stubEnv("AWS_SMS_TEMPLATE_ID", "");
    const res = await new Browser().post(h.sendOtp, { mobile: TYPED, purpose: "REGISTRATION" });
    expect(res.status).toBe(503);
    expect(aws.sends).toHaveLength(0);
  });

  it("still accepts the earlier variable names", async () => {
    vi.stubEnv("AWS_SMS_SENDER_ID", "");
    vi.stubEnv("AWS_SMS_ORIGINATION_IDENTITY", "OLDSID");
    expect((await new Browser().post(h.sendOtp, { mobile: TYPED, purpose: "REGISTRATION" })).status).toBe(200);
    expect(aws.sends[0].input.OriginationIdentity).toBe("OLDSID");
  });
});

// ---- Rate limiting -------------------------------------------------------------------

describe("rate limiting (stored in PostgreSQL)", () => {
  it("limits code requests per IP across different numbers", async () => {
    const b = new Browser();
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await b.post(h.sendOtp, { mobile: `98000000${String(i).padStart(2, "0")}`, purpose: "REGISTRATION" })).status;
    expect(last).toBe(429);
    expect((await rows("SELECT key FROM rate_limits WHERE key LIKE 'send-otp:ip:%'")).length).toBe(1);
  });

  it("limits code requests per number across different IPs", async () => {
    let last = 0;
    for (let i = 0; i < 9; i++) {
      await ageCooldown();
      last = (await new Browser().post(h.sendOtp, { mobile: TYPED, purpose: "REGISTRATION" })).status;
    }
    expect(last).toBe(429);
  });

  it("limits code guesses per IP and per number", async () => {
    const b = new Browser();
    await b.post(h.sendOtp, { mobile: TYPED, purpose: "REGISTRATION" });
    // Per number (from many IPs): the 11th guess in 15 minutes is refused by the limiter itself.
    let res: Response | undefined;
    for (let i = 0; i < 11; i++) res = await new Browser().post(h.verifyOtp, { mobile: TYPED, code: "000000", purpose: "REGISTRATION" });
    expect(res!.status).toBe(429);
    expect((await res!.json()).error).toBe("rate_limited");
    // Per IP (across numbers): the 31st guess is refused.
    let ipRes: Response | undefined;
    for (let i = 0; i < 31; i++) ipRes = await b.post(h.verifyOtp, { mobile: `97000000${String(i).padStart(2, "0")}`, code: "000000", purpose: "REGISTRATION" });
    expect((await ipRes!.json()).error).toBe("rate_limited");
  });

  it("pauses an account after 10 wrong passwords, even from many IPs, without locking it forever", async () => {
    await signUp();
    for (let i = 0; i < 10; i++) await new Browser().post(h.login, { identifier: TYPED, password: `wrong ${i}` });
    const blocked = await new Browser().post(h.login, { identifier: TYPED, password: PASSWORD });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    await (await db()).exec("UPDATE rate_limits SET window_start = now() - interval '16 minutes'");
    expect((await new Browser().post(h.login, { identifier: TYPED, password: PASSWORD })).status).toBe(200);
  });

  it("limits sign-in attempts per IP", async () => {
    const b = new Browser();
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await b.post(h.login, { identifier: `98${String(i).padStart(8, "1")}`, password: "x" })).status;
    expect(last).toBe(429);
  });
});

// ---- CSRF ----------------------------------------------------------------------------

describe("cross-site requests", () => {
  it("rejects another site's Origin, cross-site fetches and non-JSON bodies", async () => {
    const b = new Browser();
    const evil = await b.post(h.sendOtp, { mobile: TYPED, purpose: "REGISTRATION" }, { origin: "https://evil.example" });
    expect(evil.status).toBe(403);
    const crossSite = await b.post(h.login, { identifier: TYPED, password: PASSWORD }, { "sec-fetch-site": "cross-site" });
    expect(crossSite.status).toBe(403);
    const form = await b.post(h.login, {}, { "content-type": "application/x-www-form-urlencoded" });
    expect(form.status).toBe(415);
    const own = await b.post(h.sendOtp, { mobile: TYPED, purpose: "REGISTRATION" }, { origin: "https://shop.example.com" });
    expect(own.status).toBe(200);
    expect(aws.sends).toHaveLength(1);
    expect((await rows("SELECT event FROM auth_audit_log WHERE event = 'csrf_blocked'")).length).toBe(2);
  });

  it("logout can't be triggered from another site", async () => {
    const { b } = await signUp();
    const res = await b.post(h.logout, {}, { origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect((await (await b.get(h.me)).json()).customer).not.toBeNull();
  });
});

// ---- Email accounts adding a mobile ------------------------------------------------------

describe("existing email accounts", () => {
  async function emailAccount() {
    const created = await customers.createCustomer({ email: "asha@example.com", name: "Asha", password: PASSWORD });
    if (created === "email_taken") throw new Error("taken");
    await customers.markEmailVerified(created.id);
    const b = new Browser();
    expect((await b.post(h.login, { identifier: "asha@example.com", password: PASSWORD })).status).toBe(200);
    return b;
  }

  it("still sign in with their email, and can verify and add a mobile number to sign in with", async () => {
    const b = await emailAccount();
    expect((await b.post(h.sendOtp, { mobile: "9988776655", purpose: "ADD_MOBILE" })).status).toBe(200);
    const added = await b.post(h.verifyOtp, { code: lastSmsCode(), purpose: "ADD_MOBILE" });
    expect(added.status).toBe(200);
    expect(await added.json()).toEqual({ verified: true, mobile: "+91 99887 76655" });
    expect((await new Browser().post(h.login, { identifier: "99887 76655", password: PASSWORD })).status).toBe(200);
    expect((await new Browser().post(h.login, { identifier: "asha@example.com", password: PASSWORD })).status).toBe(200);
  });

  it("can't add a number that belongs to another account, or add one while signed out", async () => {
    await signUp();
    const b = await emailAccount();
    expect((await b.post(h.sendOtp, { mobile: TYPED, purpose: "ADD_MOBILE" })).status).toBe(409);
    expect((await new Browser().post(h.sendOtp, { mobile: "9988776655", purpose: "ADD_MOBILE" })).status).toBe(401);
  });
});
