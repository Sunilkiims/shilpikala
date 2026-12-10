import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { isolateStorageDir } from "@/test-support/tempStorageDir";
import { jsonRequest } from "@/test-support/request";

const sendEmail = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock("@/lib/email/send", () => ({ sendEmail }));

type Handler = (r: Request) => Promise<Response>;
let send: Handler, verify: Handler, complete: Handler, linkSend: Handler, linkVerify: Handler, unlink: Handler, profile: Handler;
let customers: typeof import("@/lib/auth/customers");
let session: typeof import("@/lib/auth/session");
let cleanup: () => void;
let ipCounter = 0;
const ip = () => `198.51.100.${++ipCounter % 250}`;
let infoSpy: ReturnType<typeof vi.spyOn>;

const PHONE = "+919876543210";

beforeEach(async () => {
  cleanup = isolateStorageDir();
  sendEmail.mockReset();
  sendEmail.mockResolvedValue(true);
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("ACCOUNT_EMAIL_FROM", "account@shilpikala.com");
  vi.stubEnv("SITE_URL", "https://shop.example.com");
  vi.stubEnv("SMS_OTP_ENABLED", "true");
  vi.stubEnv("SMS_PROVIDER", "console");
  infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
  ({ POST: send } = await import("@/app/api/auth/phone/send/route"));
  ({ POST: verify } = await import("@/app/api/auth/phone/verify/route"));
  ({ POST: complete } = await import("@/app/api/auth/phone/complete/route"));
  ({ POST: linkSend } = await import("@/app/api/account/phone/send/route"));
  ({ POST: linkVerify } = await import("@/app/api/account/phone/verify/route"));
  ({ DELETE: unlink } = await import("@/app/api/account/phone/route"));
  ({ PATCH: profile } = await import("@/app/api/account/profile/route"));
  customers = await import("@/lib/auth/customers");
  session = await import("@/lib/auth/session");
});
afterEach(() => {
  infoSpy.mockRestore();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  cleanup();
});

const post = (h: Handler, body: unknown, headers: Record<string, string> = {}) => h(jsonRequest("http://x", { ip: ip(), body, headers }));
const lastCode = () => {
  const line = infoSpy.mock.calls.map((c: unknown[]) => String(c[0])).filter((l: string) => l.includes("[sms]")).at(-1)!;
  return /: (\d{6})$/.exec(line)![1];
};
const db = async () => (await import("@/lib/db")).getDb();
const ageCooldown = async () => (await db()).exec("UPDATE phone_otps SET last_sent_at = now() - interval '2 minutes'");
const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0];
const whoIs = (cookie: string) => session.getCustomerFromRequest(new Request("http://x", { headers: { cookie } }));

async function signUpByPhone(phone = "98765 43210", email = "ravi@example.com") {
  expect((await post(send, { phone })).status).toBe(200);
  const v = await post(verify, { phone, code: lastCode() });
  const vBody = (await v.json()) as { status: string; signupToken: string };
  expect(vBody.status).toBe("signup_required");
  return post(complete, { signupToken: vBody.signupToken, name: "Ravi", email });
}

async function emailAccount(email = "jane@example.com") {
  const c = await customers.createCustomer({ email, name: "Jane", password: "a-good-password" });
  if (c === "email_taken") throw new Error();
  await customers.markEmailVerified(c.id);
  const token = await customers.createSession(c.id);
  return { id: c.id, cookie: `sk_session=${token}` };
}

describe("switched off", () => {
  it("answers 404 when mobile sign-in is disabled or the provider isn't configured", async () => {
    vi.stubEnv("SMS_OTP_ENABLED", "false");
    expect((await post(send, { phone: PHONE })).status).toBe(404);
    vi.stubEnv("SMS_OTP_ENABLED", "true");
    vi.stubEnv("SMS_PROVIDER", "msg91"); // no auth key
    expect((await post(send, { phone: PHONE })).status).toBe(404);
  });

  it("refuses test mode on a production server", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { isSmsOtpEnabled } = await import("@/lib/sms/config");
    expect(isSmsOtpEnabled()).toBe(false);
  });
});

describe("sign up and sign in with a mobile number", () => {
  it("new number: code → name + email → signed-in account with a verified phone", async () => {
    const res = await signUpByPhone();
    expect(res.status).toBe(201);
    const cookie = cookieOf(res);
    const me = await whoIs(cookie);
    expect(me).toMatchObject({ email: "ravi@example.com", name: "Ravi", phone: PHONE, phoneVerified: true, emailVerified: false });
    // A link to confirm the email is sent.
    expect(sendEmail.mock.calls.some((c) => c[0].to === "ravi@example.com")).toBe(true);
  });

  it("known number: the code signs straight in", async () => {
    await signUpByPhone();
    await ageCooldown();
    expect((await post(send, { phone: "+91 98765 43210" })).status).toBe(200);
    const res = await post(verify, { phone: "9876543210", code: lastCode() });
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe("signed_in");
    expect((await whoIs(cookieOf(res)))?.email).toBe("ravi@example.com");
  });

  it("codes are single-use, limited to 5 tries, and resends wait 60 seconds", async () => {
    await post(send, { phone: PHONE });
    const code = lastCode();
    const wrong = code === "000000" ? "111111" : "000000";
    expect((await post(send, { phone: PHONE })).status).toBe(429); // cooldown

    for (let i = 0; i < 4; i++) expect((await post(verify, { phone: PHONE, code: wrong })).status).toBe(400);
    expect((await post(verify, { phone: PHONE, code: wrong })).status).toBe(429);
    expect((await post(verify, { phone: PHONE, code })).status).toBe(429); // even the right one, once locked

    await ageCooldown();
    await post(send, { phone: PHONE });
    const fresh = lastCode();
    expect((await post(verify, { phone: PHONE, code: fresh })).status).toBe(200);
    expect((await post(verify, { phone: PHONE, code: fresh })).status).toBe(400); // used
  });

  it("an expired code is refused", async () => {
    await post(send, { phone: PHONE });
    await (await db()).exec("UPDATE phone_otps SET expires_at = now() - interval '1 second'");
    const res = await post(verify, { phone: PHONE, code: lastCode() });
    expect((await res.json()).error).toBe("expired");
  });

  it("an email that already has an account can't be taken by mobile sign-up", async () => {
    await emailAccount("jane@example.com");
    const res = await signUpByPhone(PHONE, "Jane@Example.com");
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("email_taken_link_phone");
  });

  it("rejects invalid numbers and stops at the daily SMS cap", async () => {
    expect((await post(send, { phone: "12345" })).status).toBe(400);
    vi.stubEnv("SMS_DAILY_LIMIT", "1");
    expect((await post(send, { phone: PHONE })).status).toBe(200);
    expect((await post(send, { phone: "+919812345678" })).status).toBe(503);
  });
});

describe("verifying a number from account settings", () => {
  it("links a verified number, which can then be used to sign in", async () => {
    const jane = await emailAccount();
    expect((await post(linkSend, { phone: PHONE }, { cookie: jane.cookie })).status).toBe(200);
    const res = await post(linkVerify, { phone: PHONE, code: lastCode() }, { cookie: jane.cookie });
    expect(res.status).toBe(200);
    expect((await res.json()).customer).toMatchObject({ phone: PHONE, phoneVerified: true });

    await post(send, { phone: PHONE });
    const login = await post(verify, { phone: PHONE, code: lastCode() });
    expect((await whoIs(cookieOf(login)))?.id).toBe(jane.id);
  });

  it("a number verified by one account can't be linked by another", async () => {
    await signUpByPhone();
    const jane = await emailAccount();
    const res = await post(linkSend, { phone: PHONE }, { cookie: jane.cookie });
    expect((await res.json()).error).toBe("phone_taken");
  });

  it("a linking code only works for the account that requested it", async () => {
    const jane = await emailAccount("jane@example.com");
    const bob = await emailAccount("bob@example.com");
    await post(linkSend, { phone: PHONE }, { cookie: jane.cookie });
    const res = await post(linkVerify, { phone: PHONE, code: lastCode() }, { cookie: bob.cookie });
    expect(res.status).toBe(400);
  });

  it("changing the number in the profile clears its verification; removing needs a confirmed email", async () => {
    const res = await signUpByPhone();
    const cookie = cookieOf(res);
    expect((await unlink(new Request("http://x", { method: "DELETE", headers: { cookie } }))).status).toBe(409);

    const jane = await emailAccount();
    await post(linkSend, { phone: "+919812345678" }, { cookie: jane.cookie });
    await post(linkVerify, { phone: "+919812345678", code: lastCode() }, { cookie: jane.cookie });
    // Saving the same number keeps it verified…
    await profile(jsonRequest("http://x", { method: "PATCH", headers: { cookie: jane.cookie }, body: { name: "Jane", phone: "+919812345678" } }));
    expect((await whoIs(jane.cookie))?.phoneVerified).toBe(true);
    // …name-only saves leave it alone…
    await profile(jsonRequest("http://x", { method: "PATCH", headers: { cookie: jane.cookie }, body: { name: "Jane D" } }));
    expect((await whoIs(jane.cookie))).toMatchObject({ name: "Jane D", phone: "+919812345678", phoneVerified: true });
    // …a different number is unverified.
    await profile(jsonRequest("http://x", { method: "PATCH", headers: { cookie: jane.cookie }, body: { name: "Jane", phone: "+919800000000" } }));
    expect((await whoIs(jane.cookie))?.phoneVerified).toBe(false);
  });
});

describe("SMS providers", () => {
  it("MSG91: sends our code with the template and auth key", async () => {
    vi.stubEnv("SMS_PROVIDER", "msg91");
    vi.stubEnv("MSG91_AUTH_KEY", "msg-key");
    vi.stubEnv("MSG91_OTP_TEMPLATE_ID", "tmpl-1");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ type: "success" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { sendOtpSms } = await import("@/lib/sms/send");
    expect(await sendOtpSms(PHONE, "123456", "test")).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("https://control.msg91.com/api/v5/otp?");
    expect(url).toContain("template_id=tmpl-1");
    expect(url).toContain("mobile=919876543210");
    expect(url).toContain("otp=123456");
    expect((init.headers as Record<string, string>).authkey).toBe("msg-key");
  });

  it("Fast2SMS: reports a provider refusal as a failure and logs it", async () => {
    vi.stubEnv("SMS_PROVIDER", "fast2sms");
    vi.stubEnv("FAST2SMS_API_KEY", "f2s");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ return: false, message: "Invalid key" }), { status: 401 })));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { sendOtpSms, listSmsLog } = await import("@/lib/sms/send");
    const result = await sendOtpSms(PHONE, "123456", "test");
    expect(result).toMatchObject({ ok: false, error: "provider_error" });
    const log = await listSmsLog();
    expect(log[0]).toMatchObject({ to: "+91 ••••••3210", status: "failed" });
    expect(JSON.stringify(log)).not.toContain("123456");
  });

  it("custom HTTP provider: fills placeholders in the URL, headers and JSON body", async () => {
    vi.stubEnv("SMS_PROVIDER", "webhook");
    vi.stubEnv("SMS_WEBHOOK_URL", "https://sms.example.com/send?to={phone_digits}");
    vi.stubEnv("SMS_WEBHOOK_HEADERS", '{"Authorization":"Bearer k"}');
    vi.stubEnv("SMS_WEBHOOK_BODY", '{"mobile":"{phone_local}","text":"{message}"}');
    vi.stubEnv("SMS_OTP_MESSAGE", 'Code "{code}" for {brand}');
    vi.stubEnv("SMS_BRAND_NAME", "MyShop");
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { sendOtpSms } = await import("@/lib/sms/send");
    expect((await sendOtpSms(PHONE, "654321", "test")).ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://sms.example.com/send?to=919876543210");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer k");
    expect(JSON.parse(String(init.body))).toEqual({ mobile: "9876543210", text: 'Code "654321" for MyShop' });
  });

  it("Twilio: uses a Messaging Service SID when the sender starts with MG", async () => {
    vi.stubEnv("SMS_PROVIDER", "twilio");
    vi.stubEnv("TWILIO_ACCOUNT_SID", "AC1");
    vi.stubEnv("TWILIO_AUTH_TOKEN", "tok");
    vi.stubEnv("TWILIO_FROM", "MG123");
    const fetchMock = vi.fn(async () => new Response("{}", { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    const { sendOtpSms } = await import("@/lib/sms/send");
    expect((await sendOtpSms(PHONE, "111222", "test")).ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json");
    const form = new URLSearchParams(String(init.body));
    expect(form.get("MessagingServiceSid")).toBe("MG123");
    expect(form.get("To")).toBe(PHONE);
    expect(form.get("Body")).toContain("111222");
  });
});
