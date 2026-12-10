import { siteConfig } from "@/lib/config/site";

/**
 * Mobile-OTP settings. Everything is read at call time, so changes made in
 * Admin → Settings apply straight away.
 */
export const SMS_PROVIDERS = ["msg91", "fast2sms", "2factor", "twilio", "webhook", "console"] as const;
export type SmsProvider = (typeof SMS_PROVIDERS)[number];

const env = (name: string) => process.env[name]?.trim() ?? "";

function intSetting(name: string, fallback: number, min: number, max: number): number {
  const n = Number(env(name));
  return env(name) && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

export function smsProvider(): SmsProvider | null {
  const value = env("SMS_PROVIDER").toLowerCase();
  return (SMS_PROVIDERS as readonly string[]).includes(value) ? (value as SmsProvider) : null;
}

export const defaultCountryCode = () => env("SMS_DEFAULT_COUNTRY_CODE").replace(/\D/g, "") || "91";
export const smsOtpTtlMinutes = () => intSetting("SMS_OTP_TTL_MINUTES", 5, 2, 15);
export const smsDailyLimit = () => intSetting("SMS_DAILY_LIMIT", 500, 1, 100_000);
export const smsBrandName = () => env("SMS_BRAND_NAME") || siteConfig.name;

const DEFAULT_MESSAGE = "{code} is your {brand} verification code. It expires in {minutes} minutes. Do not share it with anyone.";

export function smsOtpMessage(code: string): string {
  const template = env("SMS_OTP_MESSAGE") || DEFAULT_MESSAGE;
  return template
    .replaceAll("{code}", code)
    .replaceAll("{brand}", smsBrandName())
    .replaceAll("{minutes}", String(smsOtpTtlMinutes()));
}

/** Which settings each provider needs before it can send. */
export function missingProviderSettings(provider: SmsProvider): string[] {
  const required: Record<SmsProvider, string[]> = {
    msg91: ["MSG91_AUTH_KEY", "MSG91_OTP_TEMPLATE_ID"],
    fast2sms: env("FAST2SMS_ROUTE") === "dlt" ? ["FAST2SMS_API_KEY", "FAST2SMS_SENDER_ID", "FAST2SMS_TEMPLATE_ID"] : ["FAST2SMS_API_KEY"],
    "2factor": ["TWOFACTOR_API_KEY"],
    twilio: ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM"],
    webhook: ["SMS_WEBHOOK_URL"],
    console: [],
  };
  return required[provider].filter((name) => !env(name));
}

/**
 * Test mode prints codes to the server log, so it is refused on a live
 * (production) server unless SMS_ALLOW_CONSOLE_IN_PRODUCTION=true.
 */
const consoleAllowed = () => process.env.NODE_ENV !== "production" || env("SMS_ALLOW_CONSOLE_IN_PRODUCTION") === "true";

/** A provider is chosen and all of its credentials are filled in. */
export function isSmsConfigured(): boolean {
  const provider = smsProvider();
  if (!provider) return false;
  if (provider === "console" && !consoleAllowed()) return false;
  return missingProviderSettings(provider).length === 0;
}

/** Mobile sign-in is switched on AND can actually send. */
export function isSmsOtpEnabled(): boolean {
  return env("SMS_OTP_ENABLED") === "true" && isSmsConfigured();
}
