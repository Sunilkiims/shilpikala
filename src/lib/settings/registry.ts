/**
 * Every environment variable the owner may change from Admin → Settings.
 *
 * A value saved in the admin panel overrides the one in the server's .env
 * file; clearing it ("Use .env value") falls back to the file again.
 *
 * Deliberately NOT here (they stay in the server's .env file only):
 *  - the database connection (DATABASE_URL, DATABASE_SSL, …): settings are
 *    stored in that database, so it can't configure itself;
 *  - the admin login (ADMIN_USERNAME / ADMIN_PASSWORD): a typo would lock you out;
 *  - encryption keys (RETURNS_ENCRYPTION_KEY, SETTINGS_ENCRYPTION_KEY): changing
 *    them makes data that is already encrypted unreadable;
 *  - NEXT_PUBLIC_SITE_URL: Next.js bakes it into the build. SITE_URL (below) is
 *    read at runtime and is what emails and links use.
 */

export type SettingType = "text" | "email" | "url" | "number" | "boolean" | "select" | "textarea";

export type SettingDef = {
  key: string;
  label: string;
  group: SettingGroupId;
  type: SettingType;
  help?: string;
  placeholder?: string;
  /** Stored encrypted, never sent back to the browser (only "set" / "not set" and the last 4 characters). */
  secret?: boolean;
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  /** Only show this field when another setting has one of these values (UI only). */
  showWhen?: { key: string; values: string[] };
};

export type SettingGroupId =
  | "site"
  | "payments"
  | "email"
  | "sms"
  | "business"
  | "returns"
  | "android"
  | "advanced";

export const SETTING_GROUPS: { id: SettingGroupId; title: string; description: string }[] = [
  { id: "site", title: "Store", description: "Public address of the store, used in emails and links." },
  { id: "payments", title: "Payments (Razorpay)", description: "Razorpay Dashboard → Settings → API Keys, and Webhooks." },
  { id: "email", title: "Email (Resend)", description: "Every sender address must be on a domain verified in Resend." },
  {
    id: "sms",
    title: "Mobile OTP (SMS)",
    description:
      "Let customers sign in or sign up with a one-time code sent to their mobile number. Pick an SMS provider and paste its credentials.",
  },
  { id: "business", title: "Business & invoices", description: "Printed on invoices. GST is only shown when a valid GSTIN is set." },
  { id: "returns", title: "Returns", description: "Return window and upload limits." },
  { id: "android", title: "Android app", description: "Digital Asset Links for the Android app." },
  { id: "advanced", title: "Advanced", description: "Scheduled jobs." },
];

const sms = (values: string[]) => ({ key: "SMS_PROVIDER", values });

export const SETTINGS: SettingDef[] = [
  // Store
  {
    key: "SITE_URL", label: "Store URL", group: "site", type: "url", placeholder: "https://www.example.com",
    help: "Your real public address. Used for links in emails.",
  },

  // Payments
  { key: "NEXT_PUBLIC_RAZORPAY_KEY_ID", label: "Razorpay Key ID", group: "payments", type: "text", placeholder: "rzp_live_…" },
  { key: "RAZORPAY_KEY_SECRET", label: "Razorpay Key Secret", group: "payments", type: "text", secret: true },
  { key: "RAZORPAY_WEBHOOK_SECRET", label: "Razorpay Webhook Secret", group: "payments", type: "text", secret: true },

  // Email
  { key: "RESEND_API_KEY", label: "Resend API key", group: "email", type: "text", secret: true, placeholder: "re_…" },
  { key: "ORDER_EMAIL_FROM", label: "Order emails from", group: "email", type: "email", placeholder: "orders@example.com" },
  { key: "INVOICE_EMAIL_FROM", label: "Invoice emails from", group: "email", type: "email", placeholder: "invoice@example.com" },
  { key: "ACCOUNT_EMAIL_FROM", label: "Account emails from", group: "email", type: "email", placeholder: "account@example.com" },
  { key: "EMAIL_GENERAL_FROM", label: "General emails from", group: "email", type: "email", placeholder: "hello@example.com" },
  { key: "ADMIN_EMAIL", label: "Owner notification email", group: "email", type: "email", help: "New orders, returns and enquiries are sent here." },
  { key: "EMAIL_LOGO_URL", label: "Logo URL for emails", group: "email", type: "url", placeholder: "https://…/logo.png" },

  // SMS / mobile OTP
  {
    key: "SMS_OTP_ENABLED", label: "Enable mobile number sign-in", group: "sms", type: "boolean",
    help: "Shows “Continue with mobile number” on the sign-in page and lets customers verify their number in Account settings.",
  },
  {
    key: "SMS_PROVIDER", label: "SMS provider", group: "sms", type: "select",
    options: [
      { value: "msg91", label: "MSG91 (India)" },
      { value: "fast2sms", label: "Fast2SMS (India)" },
      { value: "2factor", label: "2Factor.in (India)" },
      { value: "twilio", label: "Twilio (worldwide)" },
      { value: "webhook", label: "Any other provider (custom HTTP API)" },
      { value: "console", label: "Test mode — print codes in the server log (not for live use)" },
    ],
  },
  {
    key: "SMS_DEFAULT_COUNTRY_CODE", label: "Default country code", group: "sms", type: "text", placeholder: "91",
    help: "Added to numbers typed without one. 91 = India.",
  },
  { key: "SMS_OTP_TTL_MINUTES", label: "Code valid for (minutes)", group: "sms", type: "number", min: 2, max: 15, placeholder: "5" },
  {
    key: "SMS_DAILY_LIMIT", label: "Maximum SMS per day (whole store)", group: "sms", type: "number", min: 1, max: 100000, placeholder: "500",
    help: "A safety cap against SMS-pumping fraud. Codes stop sending once it is reached, until 24 hours have passed.",
  },
  {
    key: "SMS_OTP_MESSAGE", label: "Message text", group: "sms", type: "textarea",
    placeholder: "{code} is your {brand} verification code. It expires in {minutes} minutes. Do not share it.",
    help: "Used by Twilio and the custom provider. Placeholders: {code}, {brand}, {minutes}. In India the text must match a DLT-approved template.",
    showWhen: sms(["twilio", "webhook"]),
  },
  { key: "SMS_BRAND_NAME", label: "Brand name in messages", group: "sms", type: "text", placeholder: "ShilpiKala", showWhen: sms(["twilio", "webhook"]) },

  // MSG91
  { key: "MSG91_AUTH_KEY", label: "MSG91 Auth key", group: "sms", type: "text", secret: true, showWhen: sms(["msg91"]) },
  {
    key: "MSG91_OTP_TEMPLATE_ID", label: "MSG91 OTP template ID", group: "sms", type: "text", showWhen: sms(["msg91"]),
    help: "From MSG91 → OTP → Templates (linked to your DLT template).",
  },

  // Fast2SMS
  { key: "FAST2SMS_API_KEY", label: "Fast2SMS API key", group: "sms", type: "text", secret: true, showWhen: sms(["fast2sms"]) },
  {
    key: "FAST2SMS_ROUTE", label: "Fast2SMS route", group: "sms", type: "select", showWhen: sms(["fast2sms"]),
    options: [
      { value: "otp", label: "OTP route (Fast2SMS's ready-made template)" },
      { value: "dlt", label: "DLT route (your own approved template)" },
    ],
  },
  { key: "FAST2SMS_SENDER_ID", label: "DLT sender ID", group: "sms", type: "text", placeholder: "SHLPKL", showWhen: sms(["fast2sms"]) },
  {
    key: "FAST2SMS_TEMPLATE_ID", label: "DLT message ID", group: "sms", type: "text", showWhen: sms(["fast2sms"]),
    help: "DLT route only. The template should have one variable, which receives the code.",
  },

  // 2Factor
  { key: "TWOFACTOR_API_KEY", label: "2Factor API key", group: "sms", type: "text", secret: true, showWhen: sms(["2factor"]) },
  { key: "TWOFACTOR_TEMPLATE_NAME", label: "2Factor template name (optional)", group: "sms", type: "text", showWhen: sms(["2factor"]) },

  // Twilio
  { key: "TWILIO_ACCOUNT_SID", label: "Twilio Account SID", group: "sms", type: "text", placeholder: "AC…", showWhen: sms(["twilio"]) },
  { key: "TWILIO_AUTH_TOKEN", label: "Twilio Auth token", group: "sms", type: "text", secret: true, showWhen: sms(["twilio"]) },
  {
    key: "TWILIO_FROM", label: "Twilio sender", group: "sms", type: "text", placeholder: "+15551234567 or MG…", showWhen: sms(["twilio"]),
    help: "A Twilio phone number, or a Messaging Service SID (starts with MG).",
  },

  // Custom HTTP provider
  {
    key: "SMS_WEBHOOK_URL", label: "API URL", group: "sms", type: "url", showWhen: sms(["webhook"]),
    placeholder: "https://api.provider.com/send?to={phone}&otp={code}",
    help: "Placeholders: {phone} (+919876543210), {phone_digits} (919876543210), {phone_local} (9876543210), {code}, {message}. Values are URL-encoded in the URL.",
  },
  {
    key: "SMS_WEBHOOK_METHOD", label: "HTTP method", group: "sms", type: "select", showWhen: sms(["webhook"]),
    options: [{ value: "POST", label: "POST" }, { value: "GET", label: "GET" }],
  },
  {
    key: "SMS_WEBHOOK_HEADERS", label: "Headers (JSON)", group: "sms", type: "textarea", secret: true, showWhen: sms(["webhook"]),
    placeholder: '{"Authorization": "Bearer YOUR_KEY"}',
  },
  {
    key: "SMS_WEBHOOK_BODY", label: "Request body (POST)", group: "sms", type: "textarea", showWhen: sms(["webhook"]),
    placeholder: '{"to": "{phone}", "otp": "{code}"}',
    help: "Sent as JSON when it parses as JSON, otherwise as form data. Same placeholders as the URL.",
  },

  // Business
  { key: "BUSINESS_LEGAL_NAME", label: "Legal name", group: "business", type: "text" },
  { key: "BUSINESS_ADDRESS", label: "Address", group: "business", type: "textarea" },
  { key: "BUSINESS_PHONE", label: "Phone", group: "business", type: "text" },
  { key: "BUSINESS_EMAIL", label: "Email", group: "business", type: "email" },
  { key: "BUSINESS_GSTIN", label: "GSTIN", group: "business", type: "text", placeholder: "22AAAAA0000A1Z5" },
  { key: "BUSINESS_STATE", label: "State", group: "business", type: "text", placeholder: "Rajasthan" },
  { key: "GST_RATE_PERCENT", label: "GST rate (%)", group: "business", type: "number", min: 0, max: 40 },
  { key: "INVOICE_PREFIX", label: "Invoice number prefix", group: "business", type: "text", placeholder: "SK" },

  // Returns
  { key: "RETURN_WINDOW_DAYS", label: "Return window (days after delivery)", group: "returns", type: "number", min: 1, max: 60, placeholder: "7" },
  { key: "RETURN_VIDEO_MAX_MB", label: "Unboxing video size limit (MB)", group: "returns", type: "number", min: 1, max: 100, placeholder: "4" },

  // Android
  { key: "ANDROID_PACKAGE_NAME", label: "Package name", group: "android", type: "text", placeholder: "com.shilpikala.app" },
  {
    key: "ANDROID_SHA256_CERT_FINGERPRINTS", label: "SHA-256 signing fingerprints", group: "android", type: "textarea",
    help: "Comma-separated. From Play Console → App integrity.",
  },

  // Advanced
  { key: "CRON_SECRET", label: "Cron secret", group: "advanced", type: "text", secret: true, help: "Bearer token for /api/cron/retry-emails." },
];

/** Shown on the settings page so the owner knows where these live. */
export const ENV_ONLY_KEYS = [
  "DATABASE_URL",
  "DATABASE_SSL",
  "DATABASE_POOL_MAX",
  "ADMIN_USERNAME",
  "ADMIN_PASSWORD",
  "RETURNS_ENCRYPTION_KEY",
  "SETTINGS_ENCRYPTION_KEY",
  "NEXT_PUBLIC_SITE_URL",
];

const BY_KEY = new Map(SETTINGS.map((s) => [s.key, s]));
export const settingDef = (key: string): SettingDef | undefined => BY_KEY.get(key);
export const isEditableSetting = (key: string): boolean => BY_KEY.has(key);

/** Checks one value from the admin form. Returns the cleaned value or an error message. */
export function validateSetting(def: SettingDef, raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const value = def.type === "textarea" ? raw.replace(/\r\n/g, "\n").trim() : raw.trim();
  if (value.length > 4000) return { ok: false, error: "Too long." };
  if (value === "") return { ok: true, value };
  switch (def.type) {
    case "boolean":
      return value === "true" || value === "false" ? { ok: true, value } : { ok: false, error: "Must be on or off." };
    case "number": {
      const n = Number(value);
      if (!Number.isFinite(n)) return { ok: false, error: "Must be a number." };
      if (def.min !== undefined && n < def.min) return { ok: false, error: `Must be at least ${def.min}.` };
      if (def.max !== undefined && n > def.max) return { ok: false, error: `Must be at most ${def.max}.` };
      return { ok: true, value: String(n) };
    }
    case "email": {
      // Allows "Name <address>" as well as a bare address.
      const address = /<([^>]+)>\s*$/.exec(value)?.[1] ?? value;
      return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address) ? { ok: true, value } : { ok: false, error: "Not a valid email address." };
    }
    case "url":
      // Placeholders like {phone} are fine inside the URL.
      try {
        const u = new URL(value.replace(/\{[a-z_]+\}/g, "x"));
        return u.protocol === "https:" || u.protocol === "http:" ? { ok: true, value } : { ok: false, error: "Must start with https://" };
      } catch {
        return { ok: false, error: "Not a valid URL." };
      }
    case "select":
      return def.options?.some((o) => o.value === value) ? { ok: true, value } : { ok: false, error: "Pick one of the options." };
    default:
      if (def.key === "SMS_WEBHOOK_HEADERS") {
        try {
          const parsed: unknown = JSON.parse(value);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
        } catch {
          return { ok: false, error: 'Must be a JSON object, e.g. {"Authorization": "Bearer …"}' };
        }
      }
      return { ok: true, value };
  }
}
