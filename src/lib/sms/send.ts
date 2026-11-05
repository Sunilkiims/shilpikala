import { publicBaseUrl } from "@/lib/config/emailLinks";
import { siteConfig } from "@/lib/config/site";

/**
 * SMS delivery for one-time codes.
 *
 * Providers (picked by SMS_PROVIDER, or by whichever keys are set):
 *  - msg91:  MSG91_AUTH_KEY + MSG91_OTP_TEMPLATE_ID (a DLT-approved flow template
 *            whose code variable is MSG91_OTP_VAR, default "OTP"); optional MSG91_SENDER_ID.
 *            Needed for India: commercial SMS there must use a DLT-registered template.
 *  - twilio: TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN + TWILIO_FROM (or TWILIO_MESSAGING_SERVICE_SID).
 *
 * With neither configured, nothing is sent; in local development the code is
 * printed to the terminal instead, so sign-up can still be tried.
 */

export type SmsProvider = "msg91" | "twilio";

const env = (name: string) => process.env[name]?.trim() ?? "";

export function smsProvider(): SmsProvider | null {
  const chosen = env("SMS_PROVIDER").toLowerCase();
  const msg91Ready = Boolean(env("MSG91_AUTH_KEY") && env("MSG91_OTP_TEMPLATE_ID"));
  const twilioReady = Boolean(
    env("TWILIO_ACCOUNT_SID") && env("TWILIO_AUTH_TOKEN") && (env("TWILIO_FROM") || env("TWILIO_MESSAGING_SERVICE_SID"))
  );
  if (chosen === "msg91") return msg91Ready ? "msg91" : null;
  if (chosen === "twilio") return twilioReady ? "twilio" : null;
  if (msg91Ready) return "msg91";
  if (twilioReady) return "twilio";
  return null;
}

export const isSmsConfigured = () => smsProvider() !== null;

/** True when codes can reach a phone: a provider is set up, or this is local development. */
export const smsOtpAvailable = () => isSmsConfigured() || process.env.NODE_ENV === "development";

const TIMEOUT_MS = 10_000;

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
  return `${code} is your ${siteConfig.name} verification code. It expires in ${ttlMinutes} minutes. Never share it with anyone.${autofill}`;
}

async function sendViaMsg91(mobile: string, code: string): Promise<boolean> {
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
    // MSG91's message is an error description, never the code.
    console.error(`[sms] MSG91 rejected the message (HTTP ${res.status}): ${data.message ?? "no details"}`);
    return false;
  }
  return true;
}

async function sendViaTwilio(mobile: string, text: string): Promise<boolean> {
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
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { code?: number; message?: string };
    console.error(`[sms] Twilio rejected the message (HTTP ${res.status}, code ${data.code ?? "?"}): ${data.message ?? "no details"}`);
    return false;
  }
  return true;
}

/** Sends a one-time code by SMS. Returns false if it could not be sent. The code is never logged in production. */
export async function sendOtpSms(mobile: string, code: string, ttlMinutes: number): Promise<boolean> {
  const provider = smsProvider();
  if (!provider) {
    if (process.env.NODE_ENV === "development") {
      console.info(`[otp] SMS is not configured — development code for ${mobile}: ${code}`);
      return true;
    }
    console.error("[sms] No SMS provider is configured (MSG91_* or TWILIO_* variables).");
    return false;
  }
  try {
    return provider === "msg91" ? await sendViaMsg91(mobile, code) : await sendViaTwilio(mobile, otpSmsText(code, ttlMinutes));
  } catch (error) {
    console.error(`[sms] Could not reach ${provider}:`, (error as Error).message);
    return false;
  }
}
