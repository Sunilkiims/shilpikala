import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { isolateStorageDir } from "@/test-support/tempStorageDir";
import { jsonRequest } from "@/test-support/request";
import { cleanMobile, formatMobile } from "@/lib/auth/mobile";
import { cleanIdentifier } from "@/lib/auth/validation";

const sendEmail = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock("@/lib/email/send", () => ({ sendEmail }));

// AWS End User Messaging SDK: record each SendTextMessage instead of calling AWS.
const aws = vi.hoisted(() => ({
  sends: [] as Array<{ input: Record<string, unknown>; region: string }>,
  fail: null as null | { name: string; message: string },
}));
vi.mock("@aws-sdk/client-pinpoint-sms-voice-v2", () => ({
  PinpointSMSVoiceV2Client: class {
    region: string;
    constructor(config: { region: string }) { this.region = config.region; }
    async send(command: { input: Record<string, unknown> }) {
      if (aws.fail) throw Object.assign(new Error(aws.fail.message), { name: aws.fail.name });
      aws.sends.push({ input: command.input, region: this.region });
      return { MessageId: "msg-1" };
    }
  },
  SendTextMessageCommand: class {
    input: Record<string, unknown>;
    constructor(input: Record<string, unknown>) { this.input = input; }
  },
}));

type Handler = (r: Request) => Promise<Response>;
let register: Handler, resend: Handler, verifyCode: Handler, login: Handler;
let me: (r: Request) => Promise<Response>;
let customers: typeof import("@/lib/auth/customers");
let session: typeof import("@/lib/auth/session");
let cleanup: () => void;
let ipCounter = 0;
const ip = () => `198.51.100.${++ipCounter % 250}`;

const MOBILE = "+919876543210";
const PASSWORD = "a-good-password";

type SmsCall = { url: string; init: RequestInit };
let smsCalls: SmsCall[];
let smsResponse: () => Response;
const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
  smsCalls.push({ url: String(url), init: init ?? {} });
  return smsResponse();
});

const msg91Ok = () => new Response(JSON.stringify({ type: "success", message: "req-id" }), { status: 200 });

beforeEach(async () => {
  cleanup = isolateStorageDir();
  sendEmail.mockReset();
  sendEmail.mockResolvedValue(true);
  smsCalls = [];
  smsResponse = msg91Ok;
  aws.sends = [];
  aws.fail = null;
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("ACCOUNT_EMAIL_FROM", "account@shilpikala.com");
  vi.stubEnv("SITE_URL", "https://shop.example.com");
  vi.stubEnv("MSG91_AUTH_KEY", "msg91-key");
  vi.stubEnv("MSG91_OTP_TEMPLATE_ID", "tmpl-1");
  ({ POST: register } = await import("@/app/api/auth/register/route"));
  ({ POST: resend } = await import("@/app/api/auth/register/resend/route"));
  ({ POST: verifyCode } = await import("@/app/api/auth/register/verify/route"));
  ({ POST: login } = await import("@/app/api/auth/login/route"));
  ({ GET: me } = await import("@/app/api/auth/me/route"));
  customers = await import("@/lib/auth/customers");
  session = await import("@/lib/auth/session");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  cleanup();
});

const post = (h: Handler, body: unknown, address = ip()) => h(jsonRequest("http://x", { ip: address, body }));
const start = (over: Record<string, unknown> = {}, address = ip()) =>
  post(register, { identifier: "98765 43210", name: "Ravi", password: PASSWORD, ...over }, address);
const verifyWith = (code: string, identifier = MOBILE) => post(verifyCode, { identifier, code });

const msg91Bodies = () =>
  smsCalls.filter((c) => c.url.includes("msg91")).map((c) => JSON.parse(String(c.init.body)) as {
    template_id: string; recipients: Array<Record<string, string>>;
  });
const lastSmsCode = () => msg91Bodies().at(-1)!.recipients[0].OTP;
const wrongCode = () => (lastSmsCode() === "000000" ? "111111" : "000000");

async function db() {
  return (await import("@/lib/db")).getDb();
}
const pendingRows = async () => (await (await db()).query("SELECT * FROM mobile_otps")).rows;

describe("mobile numbers", () => {
  it("accepts the ways people type an Indian mobile and stores one form", () => {
    for (const typed of ["9876543210", "98765 43210", "098765-43210", "+91 98765 43210", "919876543210", "(+91) 98765.43210"]) {
      expect(cleanMobile(typed)).toBe(MOBILE);
    }
    expect(formatMobile(MOBILE)).toBe("+91 98765 43210");
  });

  it("rejects numbers that are not Indian mobiles", () => {
    for (const bad of ["12345", "5876543210", "+1 415 555 0123", "98765432101", "98765abc10", "", "+44 7700 900123"]) {
      expect(cleanMobile(bad)).toBeNull();
    }
  });

  it("tells email and mobile apart by the @", () => {
    expect(cleanIdentifier("Jane@Example.com")).toEqual({ channel: "email", value: "jane@example.com" });
    expect(cleanIdentifier("98765 43210")).toEqual({ channel: "mobile", value: MOBILE });
    expect(cleanIdentifier("jane")).toBeNull();
  });
});

describe("sign-up with a mobile number", () => {
  it("sends the code by SMS, creates nothing until it is entered, then a verified, signed-in mobile account", async () => {
    const res = await start();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "otp_sent", channel: "mobile", mobile: MOBILE, expiresInSeconds: 300, resendInSeconds: 60 });

    expect(smsCalls).toHaveLength(1);
    expect(smsCalls[0].url).toBe("https://control.msg91.com/api/v5/flow/");
    expect((smsCalls[0].init.headers as Record<string, string>).authkey).toBe("msg91-key");
    const body = msg91Bodies()[0];
    expect(body.template_id).toBe("tmpl-1");
    expect(body.recipients[0].mobiles).toBe("919876543210");
    expect(lastSmsCode()).toMatch(/^\d{6}$/);
    expect(sendEmail).not.toHaveBeenCalled();

    expect(await customers.getCustomerByMobile(MOBILE)).toBeUndefined();
    const rows = await pendingRows();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(lastSmsCode());

    const wrong = await verifyWith(wrongCode());
    expect(wrong.status).toBe(400);
    expect(await customers.getCustomerByMobile(MOBILE)).toBeUndefined();

    const ok = await verifyWith(lastSmsCode());
    expect(ok.status).toBe(201);
    const { customer } = await ok.json();
    expect(customer).toMatchObject({ email: null, mobile: MOBILE, mobileVerified: true, emailVerified: false, name: "Ravi" });
    expect(JSON.stringify(customer)).not.toMatch(/password/i);
    const cookie = (ok.headers.get("set-cookie") ?? "").split(";")[0];
    expect((await session.getCustomerFromRequest(new Request("http://x", { headers: { cookie } })))?.mobile).toBe(MOBILE);
    expect(await pendingRows()).toHaveLength(0);
    // No email address, so no welcome email.
    expect(sendEmail).not.toHaveBeenCalled();

    const who = await me(new Request("http://x", { headers: { cookie } }));
    expect((await who.json()).customer).toEqual({ name: "Ravi", email: null, mobile: "+91 98765 43210" });
  });

  it("signs in with the mobile number typed any usual way", async () => {
    await start();
    await verifyWith(lastSmsCode());
    for (const typed of ["9876543210", "+91 98765-43210"]) {
      const res = await post(login, { identifier: typed, password: PASSWORD });
      expect(res.status).toBe(200);
      expect((await res.json()).customer.mobile).toBe(MOBILE);
    }
    const wrong = await post(login, { identifier: "9876543210", password: "not-the-password" });
    expect(wrong.status).toBe(401);
    expect((await wrong.json()).error).toBe("invalid_credentials");
  });

  it("a number that already has an account gets the same answer and no SMS", async () => {
    await start();
    await verifyWith(lastSmsCode());
    smsCalls = [];
    const again = await start({ name: "Someone else" });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ status: "otp_sent", mobile: MOBILE });
    expect(smsCalls).toHaveLength(0);
    expect(await pendingRows()).toHaveLength(0);
  });

  it("resending is held to the same 60-second cooldown, then replaces the code", async () => {
    await start();
    const first = lastSmsCode();
    const blocked = await post(resend, { identifier: MOBILE });
    expect(blocked.status).toBe(429);
    expect((await blocked.json()).error).toBe("cooldown");
    expect(smsCalls).toHaveLength(1);

    await (await db()).exec("UPDATE mobile_otps SET last_sent_at = now() - interval '2 minutes'");
    const ok = await post(resend, { identifier: "98765 43210" });
    expect(ok.status).toBe(200);
    expect(smsCalls).toHaveLength(2);
    const second = lastSmsCode();
    if (second !== first) expect((await verifyWith(first)).status).toBe(400);
    expect((await verifyWith(second)).status).toBe(201);
  });

  it("an expired code is rejected", async () => {
    await start();
    const code = lastSmsCode();
    await (await db()).exec("UPDATE mobile_otps SET expires_at = now() - interval '1 second'");
    const res = await verifyWith(code);
    expect((await res.json()).error).toBe("expired");
    expect(await customers.getCustomerByMobile(MOBILE)).toBeUndefined();
  });

  it("five wrong codes lock the code", async () => {
    await start();
    const code = lastSmsCode();
    for (let i = 0; i < 5; i++) await verifyWith(wrongCode());
    const res = await verifyWith(code);
    expect(res.status).toBe(429);
    expect((await res.json()).error).toBe("too_many_attempts");
  });

  it("an email code can't verify a mobile sign-up, and the two are kept apart", async () => {
    await start();
    const smsCode = lastSmsCode();
    await post(register, { identifier: "ravi@example.com", name: "Ravi", password: PASSWORD });
    expect((await verifyWith(smsCode, "ravi@example.com")).status).toBe(400);
    expect((await verifyWith(smsCode)).status).toBe(201);
  });

  it("an SMS that fails to send returns sms_failed and allows an immediate retry", async () => {
    smsResponse = () => new Response(JSON.stringify({ type: "error", message: "template not approved" }), { status: 200 });
    const failed = await start();
    expect(failed.status).toBe(502);
    expect((await failed.json()).error).toBe("sms_failed");

    smsResponse = msg91Ok;
    const retry = await start();
    expect(retry.status).toBe(200);
    expect(smsCalls).toHaveLength(2);
  });

  it("without an SMS provider (outside development) mobile sign-up is unavailable, email still works", async () => {
    vi.stubEnv("MSG91_AUTH_KEY", "");
    const res = await start();
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe("sms_failed");
    expect((await post(register, { identifier: "ravi@example.com", name: "Ravi", password: PASSWORD })).status).toBe(200);
  });

  it("can send through Twilio instead", async () => {
    vi.stubEnv("MSG91_AUTH_KEY", "");
    vi.stubEnv("TWILIO_ACCOUNT_SID", "AC123");
    vi.stubEnv("TWILIO_AUTH_TOKEN", "secret");
    vi.stubEnv("TWILIO_FROM", "+15005550006");
    smsResponse = () => new Response(JSON.stringify({ sid: "SM1" }), { status: 201 });
    expect((await start()).status).toBe(200);
    expect(smsCalls[0].url).toBe("https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json");
    const form = new URLSearchParams(String(smsCalls[0].init.body));
    expect(form.get("To")).toBe(MOBILE);
    expect(form.get("From")).toBe("+15005550006");
    const code = /^(\d{6}) is your ShilpiKala verification code/.exec(form.get("Body") ?? "")![1];
    // The last line lets phones autofill the code (WebOTP).
    expect(form.get("Body")).toContain(`@shop.example.com #${code}`);
    expect((await verifyWith(code)).status).toBe(201);
  });

  it("rejects malformed numbers with a mobile-specific error", async () => {
    for (const identifier of ["12345", "+1 415 555 0123"]) {
      const res = await start({ identifier });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("invalid_mobile");
    }
    expect((await (await start({ identifier: "ravi" })).json()).error).toBe("invalid_identifier");
    expect(smsCalls).toHaveLength(0);
  });
});

describe("mobile-only accounts elsewhere", () => {
  it("can list orders and returns without an email", async () => {
    await start();
    const { customer } = await (await verifyWith(lastSmsCode())).json();
    const { getOrdersForAccount } = await import("@/lib/orders/store");
    const { listReturnsForCustomer } = await import("@/lib/returns/store");
    expect(await getOrdersForAccount(customer)).toEqual([]);
    expect(await listReturnsForCustomer(customer)).toEqual([]);
  });
});

describe("AWS End User Messaging", () => {
  const useAws = () => {
    vi.stubEnv("SMS_PROVIDER", "aws");
    vi.stubEnv("AWS_SMS_ORIGINATION_IDENTITY", "SHLPKL");
    vi.stubEnv("AWS_SMS_IN_ENTITY_ID", "1101111111111111111");
    vi.stubEnv("AWS_SMS_IN_TEMPLATE_ID", "1107222222222222222");
    vi.stubEnv("AWS_REGION", "");
    vi.stubEnv("AWS_SMS_REGION", "");
  };

  it("sends the DLT-registered text with the India entity and template IDs, and the code verifies", async () => {
    useAws();
    expect((await start()).status).toBe(200);
    expect(smsCalls).toHaveLength(0); // MSG91 not used even though its keys are set
    expect(aws.sends).toHaveLength(1);
    const { input, region } = aws.sends[0];
    expect(region).toBe("ap-south-1");
    expect(input).toMatchObject({
      DestinationPhoneNumber: MOBILE,
      OriginationIdentity: "SHLPKL",
      MessageType: "TRANSACTIONAL",
      TimeToLive: 300,
      DestinationCountryParameters: { IN_ENTITY_ID: "1101111111111111111", IN_TEMPLATE_ID: "1107222222222222222" },
    });
    const body = String(input.MessageBody);
    expect(body).toMatch(/^\d{6} is your ShilpiKala verification code\. It expires in 5 minutes\. Never share it with anyone\.$/);
    expect((await verifyWith(body.slice(0, 6))).status).toBe(201);
  });

  it("uses a custom approved wording and region when set", async () => {
    useAws();
    vi.stubEnv("AWS_SMS_REGION", "us-east-1");
    vi.stubEnv("AWS_SMS_CONFIGURATION_SET", "otp-events");
    vi.stubEnv("SMS_OTP_TEMPLATE", "Your ShilpiKala OTP is {code}. Valid for {minutes} min.");
    await start();
    const { input, region } = aws.sends[0];
    expect(region).toBe("us-east-1");
    expect(input.ConfigurationSetName).toBe("otp-events");
    expect(String(input.MessageBody)).toMatch(/^Your ShilpiKala OTP is \d{6}\. Valid for 5 min\.$/);
  });

  it("an AWS error (e.g. still in the SMS sandbox) returns sms_failed and allows an immediate retry", async () => {
    useAws();
    aws.fail = { name: "ValidationException", message: "Destination phone number not verified in sandbox" };
    const failed = await start();
    expect(failed.status).toBe(502);
    expect((await failed.json()).error).toBe("sms_failed");
    aws.fail = null;
    expect((await start()).status).toBe(200);
    expect(aws.sends).toHaveLength(1);
  });

  it("is not used until the sender ID and both DLT IDs are set", async () => {
    useAws();
    vi.stubEnv("AWS_SMS_IN_TEMPLATE_ID", "");
    const res = await start();
    expect(res.status).toBe(503);
    expect(aws.sends).toHaveLength(0);
  });
});
