import { publicBaseUrl } from "@/lib/config/emailLinks";
import { siteConfig } from "@/lib/config/site";
import { getDb } from "@/lib/db";
import { maskMobile } from "@/lib/auth/mobile";
import { awsSmsConfig, awsSmsHint, sendAwsSms } from "@/lib/aws/sms";

/**
 * SMS delivery for one-time codes, with every attempt written to `sms_log`
 * (status, provider message id, error — never the text, which holds the code).
 *
 * Providers (SMS_PROVIDER picks one; otherwise the first that is configured):
 *  - aws:    AWS End User Messaging SMS — see lib/aws/sms.ts for its settings.
 *  - msg91:  MSG91_AUTH_KEY + MSG91_OTP_TEMPLATE_ID (DLT flow template whose code
 *            variable is MSG91_OTP_VAR, default "OTP"); optional MSG91_SENDER_ID.
 *  - twilio: TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN + TWILIO_FROM (or TWILIO_MESSAGING_SERVICE_SID).
 *
 * With none configured nothing is sent. Only under `npm run dev` (NODE_ENV
 * "development") is the code printed to the terminal instead, so sign-up can
 * be tried locally; that never happens in production or tests.
 */

export type SmsProvider = "aws" | "msg91" | "twilio";

const env = (name: string) => process.env[name]?.trim() ?? "";

export function smsProvider(): SmsProvider | null {
  const chosen = env("SMS_PROVIDER").toLowerCase();
  const awsReady = awsSmsConfig() !== null;
  const msg91Ready = Boolean(env("MSG91_AUTH_KEY") && env("MSG91_OTP_TEMPLATE_ID"));
  const twilioReady = Boolean(
    env("TWILIO_ACCOUNT_SID") && env("TWILIO_AUTH_TOKEN") && (env("TWILIO_FROM") || env("TWILIO_MESSAGING_SERVICE_SID"))
  );
  if (chosen === "aws") return awsReady ? "aws" : null;
  if (chosen === "msg91") return msg91Ready ? "msg91" : null;
  if (chosen === "twilio") return twilioReady ? "twilio" : null;
  if (awsReady) return "aws";
  if (msg91Ready) return "msg91";
  if (twilioReady) return "twilio";
  return null;
}

export const isSmsConfigured = () => smsProvider() !== null;

/** True when codes can reach a phone: a provider is set up, or this is local development. */
export const smsOtpAvailable = () => isSmsConfigured() || process.env.NODE_ENV === "development";

const TIMEOUT_MS = 10_000;

/**
 * The default OTP text. To send it in India, register exactly this wording as
 * your DLT content template, with {#var#} in place of {code} and {minutes}:
 *   {#var#} is your ShilpiKala verification code. It expires in {#var#} minutes. Never share it with anyone.
 * A different approved wording can be set in SMS_OTP_TEMPLATE using {code} and {minutes}.
 */
export const DEFAULT_OTP_TEMPLATE = `{code} is your ${siteConfig.name} verification code. It expires in {minutes} minutes. Never share it with anyone.`;

/** The DLT-registered OTP text with the code filled in (used for AWS). */
export function otpTemplateText(code: string, ttlMinutes: number): string {
  const template = env("SMS_OTP_TEMPLATE") || DEFAULT_OTP_TEMPLATE;
  return template.replaceAll("{code}", code).replaceAll("{minutes}", String(ttlMinutes));
}

/**
 * The text Twilio sends. The last line is the WebOTP / Android SMS Retriever
 * format, so phones can offer to fill the code in automatically.
 */
export function otpSmsText(code: string, ttlMinutes: number): string {
  let host = "";
  try {
    host = new URL(publicBaseUrl()).hostname;
  } catch {
    /* no usable site URL: skip the autofill line */
  }
  const autofill = host && host !== "localhost" ? `\n\n@${host} #${code}` : "";
  return `${otpTemplateText(code, ttlMinutes)}${autofill}`;
}

type Outcome = { ok: boolean; status: "ACCEPTED" | "FAILED" | "DRY_RUN" | "DEV_CONSOLE"; messageId?: string | null; errorCode?: string; errorMessage?: string };

async function sendViaMsg91(mobile: string, code: string): Promise<Outcome> {
  const templateId = env("MSG91_OTP_TEMPLATE_ID");
  const recipient: Record<string, string> = {
    mobiles: mobile.replace(/^\+/, ""), // MSG91 wants 919876543210
    [env("MSG91_OTP_VAR") || "OTP"]: code,
  };
  const res = await fetch("https://control.msg91.com/api/v5/flow/", {
    method: "POST",
    headers: { "Content-Type": "application/json", accept: "application/json", authkey: env("MSG91_AUTH_KEY") },
    body: JSON.stringify({
      // Newer accounts call it template_id, older docs flow_id; both carry the same id.
      template_id: templateId,
      flow_id: templateId,
      ...(env("MSG91_SENDER_ID") ? { sender: env("MSG91_SENDER_ID") } : {}),
      short_url: "0",
      recipients: [recipient],
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = (await res.json().catch(() => ({}))) as { type?: string; message?: string };
  if (!res.ok || data.type !== "success") {
    return { ok: false, status: "FAILED", errorCode: `HTTP_${res.status}`, errorMessage: data.message ?? "no details" };
  }
  return { ok: true, status: "ACCEPTED", messageId: data.message ?? null };
}

async function sendViaTwilio(mobile: string, text: string): Promise<Outcome> {
  const sid = env("TWILIO_ACCOUNT_SID");
  const form = new URLSearchParams({ To: mobile, Body: text });
  if (env("TWILIO_MESSAGING_SERVICE_SID")) form.set("MessagingServiceSid", env("TWILIO_MESSAGING_SERVICE_SID"));
  else form.set("From", env("TWILIO_FROM"));
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${sid}:${env("TWILIO_AUTH_TOKEN")}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = (await res.json().catch(() => ({}))) as { sid?: string; code?: number; message?: string };
  if (!res.ok) return { ok: false, status: "FAILED", errorCode: `HTTP_${res.status}:${data.code ?? "?"}`, errorMessage: data.message ?? "no details" };
  return { ok: true, status: "ACCEPTED", messageId: data.sid ?? null };
}

async function logSms(purpose: string, mobile: string, provider: string, outcome: Outcome): Promise<void> {
  try {
    const db = await getDb();
    await db.query(
      `INSERT INTO sms_log (purpose, mobile_masked, provider, status, provider_message_id, error_code, error_message)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [purpose, maskMobile(mobile), provider, outcome.status, outcome.messageId ?? null, outcome.errorCode ?? null, outcome.errorMessage?.slice(0, 500) ?? null]
    );
  } catch (error) {
    console.warn("[sms] could not write sms_log:", (error as Error).message);
  }
}

/**
 * Sends a one-time code by SMS and logs the attempt. Returns false if it could
 * not be sent. The code itself is never logged (except the development-only
 * terminal fallback described above).
 */
export async function sendOtpSms(mobile: string, code: string, ttlMinutes: number, purpose = "REGISTRATION"): Promise<boolean> {
  const provider = smsProvider();
  if (!provider) {
    if (process.env.NODE_ENV === "development") {
      console.info(`[otp] SMS is not configured — development code for ${mobile}: ${code}`);
      await logSms(purpose, mobile, "dev-console", { ok: true, status: "DEV_CONSOLE" });
      return true;
    }
    console.error("[sms] No SMS provider is configured (AWS_SMS_*, MSG91_* or TWILIO_* variables).");
    await logSms(purpose, mobile, "none", { ok: false, status: "FAILED", errorCode: "NotConfigured" });
    return false;
  }

  let outcome: Outcome;
  try {
    if (provider === "aws") {
      const r = await sendAwsSms({ to: mobile, body: otpTemplateText(code, ttlMinutes), ttlSeconds: ttlMinutes * 60, purpose });
      outcome = r.ok
        ? { ok: true, status: r.dryRun ? "DRY_RUN" : "ACCEPTED", messageId: r.messageId }
        : { ok: false, status: "FAILED", errorCode: r.errorCode, errorMessage: r.errorMessage };
      if (!r.ok) {
        const hint = awsSmsHint(r.errorCode, r.errorMessage);
        console.error(`[sms] AWS End User Messaging rejected the message: ${r.errorCode}: ${r.errorMessage}${hint ? `\n  Hint: ${hint}` : ""}`);
      } else if (r.dryRun) {
        console.info("[sms] AWS_SMS_DRY_RUN is on: AWS validated the message but did not deliver it.");
      }
    } else if (provider === "msg91") {
      outcome = await sendViaMsg91(mobile, code);
      if (!outcome.ok) console.error(`[sms] MSG91 rejected the message (${outcome.errorCode}): ${outcome.errorMessage}`);
    } else {
      outcome = await sendViaTwilio(mobile, otpSmsText(code, ttlMinutes));
      if (!outcome.ok) console.error(`[sms] Twilio rejected the message (${outcome.errorCode}): ${outcome.errorMessage}`);
    }
  } catch (error) {
    outcome = { ok: false, status: "FAILED", errorCode: (error as Error).name || "Error", errorMessage: (error as Error).message };
    console.error(`[sms] Could not reach ${provider}:`, (error as Error).message);
  }
  await logSms(purpose, mobile, provider, outcome);
  return outcome.ok;
}
