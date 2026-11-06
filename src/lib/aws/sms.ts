/**
 * AWS End User Messaging SMS (the successor to Amazon Pinpoint SMS).
 * Server-side only: credentials come from the standard AWS chain
 * (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY, or an instance role) and are
 * never sent to the browser.
 *
 * Settings:
 *   AWS_REGION                 default ap-south-1 (Mumbai); AWS_SMS_REGION overrides it
 *   AWS_SMS_SENDER_ID          DLT-registered sender ID (or its ARN, or a pool ID)
 *   AWS_SMS_ENTITY_ID          DLT principal entity ID
 *   AWS_SMS_TEMPLATE_ID        DLT content template ID
 *   AWS_SMS_CONFIGURATION_SET  optional, for delivery events (CloudWatch / SNS / Firehose)
 *   AWS_SMS_DRY_RUN=true       validate with AWS without delivering or being charged
 *
 * India's DLT rules are never bypassed: without the sender ID, entity ID and
 * template ID nothing is sent.
 */

type Client = import("@aws-sdk/client-pinpoint-sms-voice-v2").PinpointSMSVoiceV2Client;

const env = (name: string) => process.env[name]?.trim() ?? "";
const first = (...names: string[]) => names.map(env).find(Boolean) ?? "";

export type AwsSmsConfig = {
  region: string;
  senderId: string;
  entityId: string;
  templateId: string;
  configurationSet: string;
  dryRun: boolean;
};

/** The AWS settings, or null when anything DLT needs is missing. */
export function awsSmsConfig(): AwsSmsConfig | null {
  const config = {
    region: first("AWS_SMS_REGION", "AWS_REGION") || "ap-south-1",
    // Earlier names (AWS_SMS_ORIGINATION_IDENTITY, AWS_SMS_IN_*) keep working.
    senderId: first("AWS_SMS_SENDER_ID", "AWS_SMS_ORIGINATION_IDENTITY"),
    entityId: first("AWS_SMS_ENTITY_ID", "AWS_SMS_IN_ENTITY_ID"),
    templateId: first("AWS_SMS_TEMPLATE_ID", "AWS_SMS_IN_TEMPLATE_ID"),
    configurationSet: env("AWS_SMS_CONFIGURATION_SET"),
    dryRun: /^(1|true|yes)$/i.test(env("AWS_SMS_DRY_RUN")),
  };
  return config.senderId && config.entityId && config.templateId ? config : null;
}

export type AwsSmsResult =
  | { ok: true; messageId: string | null; dryRun: boolean }
  | { ok: false; errorCode: string; errorMessage: string };

const TIMEOUT_MS = 10_000;
let cached: { region: string; client: Client } | undefined;

async function client(region: string): Promise<Client> {
  if (cached?.region === region) return cached.client;
  // Loaded on first use, so setups that use another provider don't load the SDK.
  const { PinpointSMSVoiceV2Client } = await import("@aws-sdk/client-pinpoint-sms-voice-v2");
  cached = { region, client: new PinpointSMSVoiceV2Client({ region, maxAttempts: 2 }) };
  return cached.client;
}

/**
 * Sends one transactional SMS. `ttlSeconds` stops AWS delivering it late
 * (an OTP that arrives after it expired is useless).
 */
export async function sendAwsSms(input: { to: string; body: string; ttlSeconds: number; purpose: string }): Promise<AwsSmsResult> {
  const config = awsSmsConfig();
  if (!config) return { ok: false, errorCode: "NotConfigured", errorMessage: "AWS SMS sender ID / DLT entity ID / DLT template ID missing" };
  const { SendTextMessageCommand } = await import("@aws-sdk/client-pinpoint-sms-voice-v2");
  try {
    const out = await (await client(config.region)).send(
      new SendTextMessageCommand({
        DestinationPhoneNumber: input.to,
        OriginationIdentity: config.senderId,
        MessageBody: input.body,
        MessageType: "TRANSACTIONAL",
        TimeToLive: Math.max(5, Math.floor(input.ttlSeconds)),
        DestinationCountryParameters: { IN_ENTITY_ID: config.entityId, IN_TEMPLATE_ID: config.templateId },
        ...(config.configurationSet ? { ConfigurationSetName: config.configurationSet } : {}),
        ...(config.dryRun ? { DryRun: true } : {}),
        Context: { purpose: input.purpose },
      }),
      { abortSignal: AbortSignal.timeout(TIMEOUT_MS) }
    );
    return { ok: true, messageId: out.MessageId ?? null, dryRun: config.dryRun };
  } catch (error) {
    // AWS error names / reasons explain the problem (sandbox, permissions, spend
    // limit, template mismatch) and never contain the message text.
    const e = error as { name?: string; message?: string; Reason?: string };
    const errorCode = [e.name ?? "Error", e.Reason].filter(Boolean).join(":");
    return { ok: false, errorCode, errorMessage: (e.message ?? "").slice(0, 500) };
  }
}

/** A short explanation for the server log, for the errors people hit while setting up. */
export function awsSmsHint(errorCode: string, errorMessage: string): string | null {
  const text = `${errorCode} ${errorMessage}`;
  if (/sandbox|not verified|DESTINATION_PHONE_NUMBER_NOT_VERIFIED/i.test(text)) {
    return "The AWS account is in the SMS sandbox: verify this number under 'Verified destination numbers', or request production access.";
  }
  if (/AccessDenied/i.test(text)) return "The IAM user/role needs sms-voice:SendTextMessage.";
  if (/ServiceQuotaExceeded|spend|MONTHLY_SPEND_LIMIT/i.test(text)) return "The monthly SMS spend limit is reached: raise it in AWS End User Messaging SMS.";
  if (/ResourceNotFound/i.test(text)) return "AWS_SMS_SENDER_ID (or the configuration set) doesn't exist in this region.";
  if (/CredentialsProviderError|Could not load credentials/i.test(text)) return "No AWS credentials: set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY.";
  return null;
}
