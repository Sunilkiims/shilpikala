import { getDb } from "@/lib/db";
import { num } from "@/lib/db/rows";
import {
  defaultCountryCode,
  isSmsConfigured,
  missingProviderSettings,
  smsDailyLimit,
  smsOtpMessage,
  smsOtpTtlMinutes,
  smsProvider,
  type SmsProvider,
} from "@/lib/sms/config";
import { maskPhone, phoneParts } from "@/lib/sms/phone";

/**
 * Sends a one-time code by SMS through the provider chosen in Admin → Settings.
 * The code is never written to the log; only the masked number and the outcome.
 */

export type SmsResult = { ok: true } | { ok: false; error: "not_configured" | "daily_limit" | "provider_error"; detail?: string };

const env = (name: string) => process.env[name]?.trim() ?? "";
const TIMEOUT_MS = 10_000;

async function call(url: string, init: RequestInit): Promise<{ status: number; text: string }> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  const text = await res.text().catch(() => "");
  return { status: res.status, text: text.slice(0, 500) };
}

const jsonOf = (text: string): Record<string, unknown> => {
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

class ProviderError extends Error {}
const fail = (provider: string, status: number, text: string): never => {
  throw new ProviderError(`${provider} answered ${status}: ${text || "(empty)"}`);
};

/** One function per provider. Each throws ProviderError when the provider refuses. */
const PROVIDERS: Record<SmsProvider, (to: string, code: string) => Promise<void>> = {
  // https://control.msg91.com/api/v5/otp — sends our code with the chosen OTP template.
  async msg91(to, code) {
    const { digits } = phoneParts(to, defaultCountryCode());
    const params = new URLSearchParams({
      template_id: env("MSG91_OTP_TEMPLATE_ID"),
      mobile: digits,
      otp: code,
      otp_length: String(code.length),
      otp_expiry: String(smsOtpTtlMinutes()),
    });
    const { status, text } = await call(`https://control.msg91.com/api/v5/otp?${params}`, {
      method: "POST",
      headers: { authkey: env("MSG91_AUTH_KEY"), "Content-Type": "application/json", Accept: "application/json" },
      body: "{}",
    });
    if (status >= 300 || jsonOf(text).type === "error") fail("MSG91", status, text);
  },

  // https://www.fast2sms.com/dev/bulkV2 — "otp" route (ready-made template) or "dlt" route (your template).
  async fast2sms(to, code) {
    const { local } = phoneParts(to, "91");
    if (!to.startsWith("+91")) throw new ProviderError("Fast2SMS only delivers to Indian (+91) numbers.");
    const dlt = env("FAST2SMS_ROUTE") === "dlt";
    const body = dlt
      ? { route: "dlt", sender_id: env("FAST2SMS_SENDER_ID"), message: env("FAST2SMS_TEMPLATE_ID"), variables_values: code, numbers: local, flash: "0" }
      : { route: "otp", variables_values: code, numbers: local, flash: "0" };
    const { status, text } = await call("https://www.fast2sms.com/dev/bulkV2", {
      method: "POST",
      headers: { authorization: env("FAST2SMS_API_KEY"), "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    if (status >= 300 || jsonOf(text).return !== true) fail("Fast2SMS", status, text);
  },

  // https://2factor.in/API/V1/{key}/SMS/{phone}/{otp}/{template}
  async "2factor"(to, code) {
    const { digits } = phoneParts(to, defaultCountryCode());
    const template = env("TWOFACTOR_TEMPLATE_NAME");
    const url =
      `https://2factor.in/API/V1/${encodeURIComponent(env("TWOFACTOR_API_KEY"))}/SMS/${encodeURIComponent(digits)}/${encodeURIComponent(code)}` +
      (template ? `/${encodeURIComponent(template)}` : "");
    const { status, text } = await call(url, { method: "GET", headers: { Accept: "application/json" } });
    if (status >= 300 || jsonOf(text).Status !== "Success") fail("2Factor", status, text);
  },

  // https://api.twilio.com/2010-04-01/Accounts/{SID}/Messages.json
  async twilio(to, code) {
    const sid = env("TWILIO_ACCOUNT_SID");
    const from = env("TWILIO_FROM");
    const form = new URLSearchParams({ To: to, Body: smsOtpMessage(code) });
    form.set(from.startsWith("MG") ? "MessagingServiceSid" : "From", from);
    const { status, text } = await call(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${sid}:${env("TWILIO_AUTH_TOKEN")}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
    });
    if (status >= 300) fail("Twilio", status, text);
  },

  // Any provider with an HTTP API: URL / headers / body templates with placeholders.
  async webhook(to, code) {
    const parts = phoneParts(to, defaultCountryCode());
    const values: Record<string, string> = {
      phone: parts.e164,
      phone_digits: parts.digits,
      phone_local: parts.local,
      code,
      message: smsOtpMessage(code),
    };
    const fill = (template: string, encode: (v: string) => string) =>
      template.replace(/\{(phone|phone_digits|phone_local|code|message)\}/g, (_, name: string) => encode(values[name]));

    const method = env("SMS_WEBHOOK_METHOD").toUpperCase() === "GET" ? "GET" : "POST";
    const url = fill(env("SMS_WEBHOOK_URL"), encodeURIComponent);
    let headers: Record<string, string> = {};
    const rawHeaders = env("SMS_WEBHOOK_HEADERS");
    if (rawHeaders) {
      try {
        headers = Object.fromEntries(Object.entries(JSON.parse(rawHeaders) as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
      } catch {
        throw new ProviderError("SMS_WEBHOOK_HEADERS is not valid JSON.");
      }
    }
    let body: string | undefined;
    const rawBody = env("SMS_WEBHOOK_BODY");
    if (method === "POST" && rawBody) {
      let isJson = true;
      try {
        JSON.parse(rawBody);
      } catch {
        isJson = false;
      }
      if (isJson) {
        // Escape values for a JSON string context.
        body = fill(rawBody, (v) => JSON.stringify(v).slice(1, -1));
        headers = { "Content-Type": "application/json", ...headers };
      } else {
        body = fill(rawBody, encodeURIComponent);
        headers = { "Content-Type": "application/x-www-form-urlencoded", ...headers };
      }
    }
    const { status, text } = await call(url, { method, headers, body });
    if (status >= 300) fail("SMS provider", status, text);
  },

  async console(to, code) {
    console.info(`[sms] TEST MODE — code for ${to}: ${code}`);
  },
};

async function log(to: string, provider: string, purpose: string, status: string, error?: string): Promise<void> {
  try {
    const db = await getDb();
    await db.query("INSERT INTO sms_log (to_phone, provider, purpose, status, error) VALUES ($1,$2,$3,$4,$5)", [
      maskPhone(to),
      provider,
      purpose,
      status,
      error?.slice(0, 500) ?? null,
    ]);
  } catch (e) {
    console.warn("[sms] could not write the log:", (e as Error).message);
  }
}

/** SMS attempts in the last 24 hours (sent or failed — both cost money or signal abuse). */
async function sentInLastDay(): Promise<number> {
  const db = await getDb();
  const res = await db.query<{ n: number | string }>(
    "SELECT count(*) AS n FROM sms_log WHERE created_at > $1 AND status IN ('sent','failed')",
    [new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()]
  );
  return num(res.rows[0]?.n ?? 0);
}

export async function sendOtpSms(to: string, code: string, purpose: "login" | "link" | "test"): Promise<SmsResult> {
  const provider = smsProvider();
  if (!provider || !isSmsConfigured()) {
    return { ok: false, error: "not_configured", detail: provider ? `Missing: ${missingProviderSettings(provider).join(", ")}` : "No SMS provider chosen." };
  }
  if ((await sentInLastDay()) >= smsDailyLimit()) {
    await log(to, provider, purpose, "blocked", "daily limit reached");
    console.warn("[sms] Daily SMS limit reached — raise SMS_DAILY_LIMIT in Admin → Settings if this is real traffic.");
    return { ok: false, error: "daily_limit" };
  }
  try {
    await PROVIDERS[provider](to, code);
    await log(to, provider, purpose, "sent");
    return { ok: true };
  } catch (error) {
    const detail = error instanceof ProviderError ? error.message : `Could not reach the provider: ${(error as Error).message}`;
    console.error("[sms]", detail);
    await log(to, provider, purpose, "failed", detail);
    return { ok: false, error: "provider_error", detail };
  }
}

export type SmsLogEntry = { id: number; to: string; provider: string; purpose: string; status: string; error?: string; createdAt: string };

export async function listSmsLog(limit = 50): Promise<SmsLogEntry[]> {
  const db = await getDb();
  const res = await db.query<{ id: number; to_phone: string; provider: string; purpose: string; status: string; error: string | null; created_at: Date | string }>(
    "SELECT * FROM sms_log ORDER BY id DESC LIMIT $1",
    [limit]
  );
  return res.rows.map((r) => ({
    id: num(r.id),
    to: r.to_phone,
    provider: r.provider,
    purpose: r.purpose,
    status: r.status,
    ...(r.error ? { error: r.error } : {}),
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  }));
}
